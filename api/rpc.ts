/**
 * Passes read calls to BNB Chain so the node key stays on the server. It sees
 * which public data a browser asks for, never keys, notes or proofs. The node
 * is paid for, so only what the app needs passes, and every call is counted.
 */
import { type Hex, encodeEventTopics } from "viem";
import { POOL, PP_USDT } from "../src/core/config.ts";
import { nestAbi } from "../src/core/nest.ts";
import { Limiter } from "./limit.ts";

const PUBLIC_RPC = "https://bsc-dataseed.bnbchain.org";
/** Without a key of our own: the endpoint above refuses log queries, and this one answers only some. */
const PUBLIC_LOGS_RPC = "https://bsc.drpc.org";
const MAX_BODY = 100_000;
const MAX_BATCH = 10;
const MAX_ANSWER = 5_000_000;
const TIMEOUT_MS = 25_000;
/** The SDK reads logs in steps of this many blocks, so a session can still open from the chain alone. */
const MAX_BLOCKS = 10_000n;
const MINUTE = 60_000;
/** A plain call counts 1. */
const perVisitor = new Limiter(1000, MINUTE);
const everybody = new Limiter(6000, MINUTE);
/**
 * More log queries on the pool than this in a minute is somebody reading its whole
 * history. All of those share a limit of their own, so they slow each other down
 * and not the people who only want to see their money.
 */
const usualLogs = new Limiter(100, MINUTE);
const scans = new Limiter(1000, MINUTE);
const MAX_OPEN = 48;
const MAX_OPEN_EACH = 16;
const open = new Map<string, number>();
let openNow = 0;

type Params = unknown[];
const matches = (re: RegExp) => (v: unknown): v is string => typeof v === "string" && re.test(v);
const isAddr = matches(/^0x[0-9a-fA-F]{40}$/);
const isHash = matches(/^0x[0-9a-fA-F]{64}$/);
const isNumber = matches(/^0x[0-9a-fA-F]{1,64}$/);
const isData = matches(/^0x[0-9a-fA-F]*$/);
const isBlock = matches(/^(latest|pending|finalized|safe|earliest|0x[0-9a-fA-F]{1,16})$/);
const TX_FIELDS = ["from", "to", "data", "input", "value", "gas", "gasPrice", "maxFeePerGas", "maxPriorityFeePerGas", "nonce", "type"];

const none = (p: Params) => (p.length === 0 ? [] : null);
const hashOnly = (p: Params) => (p.length === 1 && isHash(p[0]) ? [p[0]] : null);
const atBlock = (p: Params) => (p.length === 2 && isAddr(p[0]) && isBlock(p[1]) ? [p[0], p[1]] : null);
const blockOf = (p: Params) => (p.length === 2 && isBlock(p[0]) && typeof p[1] === "boolean" ? [p[0], p[1]] : null);
function tx(p: Params) {
  const [t, block = "latest"] = p;
  if (p.length < 1 || p.length > 2 || !t || typeof t !== "object" || !isBlock(block)) return null;
  const all = Object.entries(t);
  if (!isAddr((t as { to?: unknown }).to) || !all.every(([k, v]) => TX_FIELDS.includes(k) && isData(v))) return null;
  return [Object.fromEntries(all), block];
}
/** The code of a nest: a fixed proxy, the contract it points to, and the key. */
const NEST_CODE = /^0x363d3d373d3d3d363d73[0-9a-f]{40}5af43d82803e903d91602b57fd5bf3[0-9a-f]{32}0{32}[0-9a-f]{64}$/;
/**
 * A call may bring no state of its own, with one exception: a nest that calls
 * itself may bring its own code, so an order can be tried before it is signed and
 * before the nest is built. That reaches nothing that a call without it could not.
 */
function call(p: Params) {
  if (p.length !== 3) return tx(p);
  const [asked, own] = [tx(p.slice(0, 2)), p[2]];
  if (!asked || !own || typeof own !== "object") return null;
  const { from, to } = asked[0] as { from?: string; to: string };
  const [[address, state] = [], ...more] = Object.entries(own);
  if (more.length || address?.toLowerCase() !== to.toLowerCase() || from?.toLowerCase() !== to.toLowerCase() || !state || typeof state !== "object") return null;
  const { code, ...rest } = state as { code?: unknown };
  if (typeof code !== "string" || !NEST_CODE.test(code) || Object.keys(rest).length) return null;
  return [...asked, { [to]: { code } }];
}

const POOL_LOGS = new Set([...Object.values(POOL), PP_USDT].map((a) => a.toLowerCase()));
const NEST_LOGS = new Set<string>((["Executed", "Failed"] as const).map((eventName) => encodeEventTopics({ abi: nestAbi, eventName })[0] as Hex));
/** Logs of the pool's own contracts, or a nest's own two events. */
function logs(p: Params) {
  const f = p[0] as { address?: unknown; topics?: unknown; fromBlock?: unknown; toBlock?: unknown } | undefined;
  if (p.length !== 1 || !f || typeof f !== "object" || !isAddr(f.address) || !isNumber(f.fromBlock) || !isNumber(f.toBlock)) return null;
  const topics = f.topics ?? [];
  if (!Array.isArray(topics) || topics.length > 4 || !topics.every((t) => t === null || isHash(t) || (Array.isArray(t) && t.length <= 10 && t.every(isHash)))) return null;
  const first = [topics[0]].flat();
  const ofNest = first.length > 0 && first.every((t) => NEST_LOGS.has(String(t).toLowerCase()));
  if (!POOL_LOGS.has(f.address.toLowerCase()) && !ofNest) return null;
  const blocks = BigInt(f.toBlock) - BigInt(f.fromBlock) + 1n;
  if (blocks < 1n || blocks > MAX_BLOCKS) return null;
  return [{ address: f.address, topics, fromBlock: f.fromBlock, toBlock: f.toBlock }];
}

/** `each`: what it counts for one visitor. Reading the pool's whole history to get money home takes thousands of log queries, so there it counts less. */
const READS = new Map<string, { weight: number; each?: number; check: (p: Params) => Params | null }>([
  ["eth_chainId", { weight: 1, check: none }],
  ["eth_blockNumber", { weight: 1, check: none }],
  ["eth_gasPrice", { weight: 1, check: none }],
  ["eth_maxPriorityFeePerGas", { weight: 1, check: none }],
  ["eth_call", { weight: 1, check: call }],
  ["eth_estimateGas", { weight: 3, check: tx }],
  ["eth_getBalance", { weight: 1, check: atBlock }],
  ["eth_getCode", { weight: 1, check: atBlock }],
  ["eth_getTransactionCount", { weight: 1, check: atBlock }],
  ["eth_getTransactionByHash", { weight: 1, check: hashOnly }],
  ["eth_getTransactionReceipt", { weight: 1, check: hashOnly }],
  ["eth_getBlockByNumber", { weight: 3, check: blockOf }],
  ["eth_getLogs", { weight: 3, each: 1, check: logs }],
]);

const fail = (status: number, message: string, headers?: HeadersInit) => Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message } }, { status, headers });

/** Hands the answer on as it arrives, and stops when it gets too long. */
async function* capped(body: ReadableStream<Uint8Array>) {
  let size = 0;
  for await (const part of body) {
    size += part.length;
    if (size > MAX_ANSWER) throw new Error("answer too long");
    yield part;
  }
}

export async function POST(req: Request): Promise<Response> {
  const text = await req.text();
  if (text.length > MAX_BODY) return fail(413, "Request too large");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return fail(400, "Not JSON");
  }
  const asked = (Array.isArray(json) ? json : [json]) as ({ id?: unknown; method?: unknown; params?: unknown } | null)[];
  if (asked.length === 0 || asked.length > MAX_BATCH) return fail(403, `Send 1 to ${MAX_BATCH} calls at once`);
  const calls: { jsonrpc: string; id: string | number | null; method: string; params: Params | null }[] = [];
  let weight = 0;
  let each = 0;
  let wrong = false;
  for (const c of asked) {
    const method = c?.method;
    const read = typeof method === "string" ? READS.get(method) : undefined;
    if (!c || typeof method !== "string" || !read) return fail(403, "Only read calls pass here");
    const params = Array.isArray(c.params ?? []) ? read.check((c.params ?? []) as Params) : null;
    wrong ||= params === null;
    weight += read.weight;
    each += read.each ?? read.weight;
    // Built from the checked fields only: some nodes read a second "Method" key as the method.
    calls.push({ jsonrpc: "2.0", id: typeof c.id === "number" || (typeof c.id === "string" && c.id.length < 65) ? c.id : null, method, params });
  }
  const answer = (error: { code: number; message: string; data?: string }) => {
    const all = calls.map(({ id }) => ({ jsonrpc: "2.0", id, error }));
    return Response.json(Array.isArray(json) ? all : all[0]);
  };

  const who = req.headers.get("x-client-ip") || "unknown";
  const poolLogs = calls.filter((c) => c.method === "eth_getLogs" && POOL_LOGS.has((c.params?.[0] as { address: string } | undefined)?.address.toLowerCase() ?? "")).length;
  if (poolLogs && !usualLogs.take(who, poolLogs) && !scans.take("all", poolLogs)) return fail(429, "Too many requests. Wait a minute.", { "retry-after": String(scans.wait) });
  for (const [limit, key, n] of [[perVisitor, who, each], [everybody, "all", weight]] as const) if (!limit.take(key, n)) return fail(429, "Too many requests. Wait a minute.", { "retry-after": String(limit.wait) });
  if (wrong) return answer({ code: -32602, message: "These parameters do not pass here" });

  const mine = open.get(who) ?? 0;
  if (openNow >= MAX_OPEN || mine >= MAX_OPEN_EACH) return fail(429, "Too many requests at once.", { "retry-after": "1" });
  open.set(who, mine + 1);
  openNow++;
  let held = true;
  const release = () => {
    if (!held) return;
    held = false;
    openNow--;
    const n = open.get(who)! - 1;
    if (n) open.set(who, n);
    else open.delete(who);
  };

  const upstream = process.env.BSC_RPC_URL || (calls.some((c) => c.method === "eth_getLogs") ? PUBLIC_LOGS_RPC : PUBLIC_RPC);
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(TIMEOUT_MS)]);
  // Covers an answer nobody reads to the end.
  signal.addEventListener("abort", release);
  try {
    const res = await fetch(upstream, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(Array.isArray(json) ? calls : calls[0]), signal, redirect: "error" });
    if (!res.body || Number(res.headers.get("content-length") ?? 0) > MAX_ANSWER) throw new Error("no usable answer");
    if (!res.ok) {
      const error = await refusal(res.body);
      release();
      if (error) return answer(error);
      return res.status === 429 ? fail(429, "BNB Chain is busy. Wait a moment.", { "retry-after": "2" }) : fail(502, "BNB Chain did not answer");
    }
    const parts = capped(res.body as ReadableStream<Uint8Array>);
    const out = new ReadableStream<Uint8Array>({
      async pull(to) {
        try {
          const { value, done } = await parts.next();
          if (!done) return to.enqueue(value);
          release();
          to.close();
        } catch {
          release();
          // The original error can name the upstream URL, which holds the key.
          to.error(new Error("BNB Chain's answer broke off"));
        }
      },
      async cancel() {
        release();
        await parts.return(undefined);
      },
    });
    return new Response(out, { headers: { "content-type": "application/json" } });
  } catch {
    release();
    return fail(502, "BNB Chain did not answer");
  }
}

/** Some nodes refuse with an HTTP error and a JSON-RPC code. The app acts on the code; the node's own words stay here. */
async function refusal(body: ReadableStream<Uint8Array>) {
  const parts: Uint8Array[] = [];
  for await (const part of capped(body)) parts.push(part);
  try {
    const { error } = JSON.parse(Buffer.concat(parts).toString()) as { error?: { code?: unknown; data?: unknown } };
    if (typeof error?.code !== "number" || error.code === 429) return null;
    return { code: error.code, message: "BNB Chain refused this request", ...(isData(error.data) ? { data: error.data } : {}) };
  } catch {
    return null;
  }
}
