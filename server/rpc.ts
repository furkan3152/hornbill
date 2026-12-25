/**
 * Passes read calls to BNB Chain so the node key stays on the server. It sees
 * which public data a browser asks for, never keys, notes or proofs, and never
 * the refill wallet: the browser asks public nodes about that one. The node is
 * paid for, so only what the app needs passes, and every call is counted. When
 * there is nothing left of it, free nodes are asked.
 */
import { POOL, PP_USDT, PUBLIC_NODES } from "../src/core/config.ts";
import { FREE, OVER, counted, isDrained, isOver, overspent } from "./budget.ts";
import { capped, pieces } from "./capped.ts";
import { Limiter, type Limits, take, waitFor } from "./limit.ts";

/** The other free nodes refuse log queries, which name no wallet. This one knows the last hour, and refuses what is older. */
const PUBLIC_LOGS_RPC = PUBLIC_NODES[0]!;
const MAX_BODY = 100_000;
const MAX_BATCH = 10;
const MAX_ANSWER = 5_000_000;
const TIMEOUT_MS = 25_000;
/** For a free node as long as another one can still be asked. */
const FREE_MS = 8_000;
/** So the pool's whole past fits into a few lists for somebody who has to read it from the chain. See src/core/history.ts. */
const MAX_BLOCKS = 5_000_000n;
const MINUTE = 60_000;
/** A plain call counts 1. A page that is opened asks for about 40, so the first share is there for whoever comes, whatever the others do. */
const often: Limits[] = [
  { each: new Limiter(300, MINUTE), all: new Limiter(3600, MINUTE) },
  { each: new Limiter(700, MINUTE), all: new Limiter(2400, MINUTE) },
];
/** How many questions may be open at one time. The first share is there for whoever comes here too. */
const places: Limits[] = [
  { each: new Limiter(4, Infinity), all: new Limiter(48, Infinity) },
  { each: new Limiter(12, Infinity), all: new Limiter(36, Infinity) },
];
/** Searches for logs take the node longest, and a page has at most two of them open. So some places are always left for the quick questions. */
const logPlaces: Limits[] = [
  { each: new Limiter(2, Infinity), all: new Limiter(24, Infinity) },
  { each: new Limiter(2, Infinity), all: new Limiter(8, Infinity) },
];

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
/** A call may bring no state of its own. */
function tx(p: Params) {
  const [t, block = "latest"] = p;
  if (p.length < 1 || p.length > 2 || !t || typeof t !== "object" || !isBlock(block)) return null;
  const all = Object.entries(t);
  if (!isAddr((t as { to?: unknown }).to) || !all.every(([k, v]) => TX_FIELDS.includes(k) && isData(v))) return null;
  return [Object.fromEntries(all), block];
}
const POOL_LOGS = new Set([...Object.values(POOL), PP_USDT].map((a) => a.toLowerCase()));
/** Logs of the pool's own contracts. */
function logs(p: Params) {
  const f = p[0] as { address?: unknown; topics?: unknown; fromBlock?: unknown; toBlock?: unknown } | undefined;
  if (p.length !== 1 || !f || typeof f !== "object" || !isAddr(f.address) || !isNumber(f.fromBlock) || !isNumber(f.toBlock)) return null;
  const topics = f.topics ?? [];
  if (!Array.isArray(topics) || topics.length > 4 || !topics.every((t) => t === null || isHash(t) || (Array.isArray(t) && t.length <= 10 && t.every(isHash)))) return null;
  if (!POOL_LOGS.has(f.address.toLowerCase())) return null;
  const blocks = BigInt(f.toBlock) - BigInt(f.fromBlock) + 1n;
  if (blocks < 1n || blocks > MAX_BLOCKS) return null;
  return [{ address: f.address, topics, fromBlock: f.fromBlock, toBlock: f.toBlock }];
}

/** What may be asked, and what the node takes for it. */
const READS = new Map<string, { weight: number; units: number; check: (p: Params) => Params | null }>([
  ["eth_chainId", { weight: 1, units: 0, check: none }],
  ["eth_blockNumber", { weight: 1, units: 10, check: none }],
  ["eth_gasPrice", { weight: 1, units: 20, check: none }],
  ["eth_maxPriorityFeePerGas", { weight: 1, units: 10, check: none }],
  ["eth_call", { weight: 1, units: 26, check: tx }],
  ["eth_estimateGas", { weight: 3, units: 20, check: tx }],
  ["eth_getBalance", { weight: 1, units: 20, check: atBlock }],
  ["eth_getCode", { weight: 1, units: 20, check: atBlock }],
  ["eth_getTransactionCount", { weight: 1, units: 20, check: atBlock }],
  ["eth_getTransactionByHash", { weight: 1, units: 20, check: hashOnly }],
  ["eth_getTransactionReceipt", { weight: 1, units: 20, check: hashOnly }],
  ["eth_getBlockByNumber", { weight: 3, units: 20, check: blockOf }],
  ["eth_getLogs", { weight: 3, units: 60, check: logs }],
]);

const fail = (status: number, message: string, headers?: HeadersInit) => Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message } }, { status, headers });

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
  let units = 0;
  let wrong = false;
  for (const c of asked) {
    const method = c?.method;
    const read = typeof method === "string" ? READS.get(method) : undefined;
    if (!c || typeof method !== "string" || !read) return fail(403, "Only read calls pass here");
    const params = Array.isArray(c.params ?? []) ? read.check((c.params ?? []) as Params) : null;
    wrong ||= params === null;
    weight += read.weight;
    units += read.units;
    // Built from the checked fields only: some nodes read a second "Method" key as the method.
    calls.push({ jsonrpc: "2.0", id: typeof c.id === "number" || (typeof c.id === "string" && c.id.length < 65) ? c.id : null, method, params });
  }
  const answer = (error: { code: number; message: string; data?: string }) => {
    const all = calls.map(({ id }) => ({ jsonrpc: "2.0", id, error }));
    return Response.json(Array.isArray(json) ? all : all[0]);
  };

  const who = req.headers.get("x-client-ip") || "unknown";
  const search = calls.some((c) => c.method === "eth_getLogs");
  const needed = search ? [places, logPlaces] : [places];
  if (needed.some((p) => waitFor(p, who))) return fail(429, "Too many requests at once.", { "retry-after": "1" });
  if (!take(often, who, weight)) return fail(429, "Too many requests. Wait a minute.", { "retry-after": String(waitFor(often, who, weight)) });
  if (wrong) return answer({ code: -32602, message: "These parameters do not pass here" });
  const spent = overspent(who, units);
  // Free nodes know enough for everything but the pool's past. A part of the budget is kept for that, for when they have refused.
  let no = spent && search ? overspent(who, units, true) : null;
  const paid = process.env.BSC_RPC_URL;
  const free = search ? [PUBLIC_LOGS_RPC] : FREE;
  const nodes = !paid ? free : !spent ? [paid, ...free] : search && !no ? [...free, paid] : free;
  // Each place goes back to the share that it came from, and only once.
  const held = needed.map((p) => p.find((share) => take([share], who))!);
  const release = () => held.splice(0).forEach((share) => take([share], who, -1));

  const body = JSON.stringify(Array.isArray(json) ? calls : calls[0]);
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(TIMEOUT_MS)]);
  // Covers an answer nobody reads to the end.
  signal.addEventListener("abort", release);
  /** A free node may not know these logs any more, or be busy. Then its no says nothing. */
  const unsure = (node: string) => node !== paid && (search ? !!paid : node !== nodes.at(-1));
  const busy = () => fail(429, "BNB Chain is busy. Wait a moment.", { "retry-after": "2" });
  /** What this node says. Null: that is no answer, so the next one is asked. */
  async function ask(node: string): Promise<Response | null> {
    const coming = fetch(node, { method: "POST", headers: { "content-type": "application/json" }, body, signal: unsure(node) ? AbortSignal.any([signal, AbortSignal.timeout(FREE_MS)]) : signal, redirect: "error" });
    const res = await (node === paid ? counted(coming, who, units, req.signal, !!spent) : coming);
    if (!res.body || Number(res.headers.get("content-length") ?? 0) > MAX_ANSWER) throw new Error("no usable answer");
    const isNone = (text: string) => {
      if (node !== paid) return unsure(node) && (isMute(res.status, text) || (search ? !res.ok || text.includes('"error"') : !res.ok && !refusal(text)));
      // Nobody else knows the pool's past, so a minute more changes nothing.
      if (search && isOver(res.status, text)) no = OVER;
      return isDrained(res.status, text);
    };
    if (!res.ok) {
      const text = await capped(res, MAX_ANSWER, signal);
      if (isNone(text)) return null;
      release();
      const error = refusal(text);
      return error ? answer(error) : res.status === 429 ? busy() : fail(502, "BNB Chain did not answer");
    }
    const parts = pieces(res.body as ReadableStream<Uint8Array>, MAX_ANSWER, signal);
    // Some refuse with status 200. That is short, so the first piece shows it.
    let first: IteratorResult<Uint8Array> | null = await parts.next();
    if (isNone(Buffer.from(first.value ?? []).toString())) {
      await parts.return(undefined);
      return null;
    }
    const out = new ReadableStream<Uint8Array>({
      async pull(to) {
        try {
          const { value, done } = first ?? (await parts.next());
          first = null;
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
  }
  try {
    for (const node of nodes) {
      const said = await ask(node).catch((e) => {
        if (unsure(node) && !signal.aborted) return null;
        throw e;
      });
      if (said) return said;
    }
    release();
    // Without a time to come back at: viem would wait that long, and everything else on the page with it.
    return no ? fail(429, no) : busy();
  } catch {
    release();
    return fail(502, "BNB Chain did not answer");
  }
}

/** A free node that is busy, or a page that stands in its way, has said nothing about the question, whatever the status. */
const isMute = (status: number, text: string) => status === 429 || !/^\s*[[{]/.test(text) || /"code"\s*:\s*(429|-32005|-32016)\b/.test(text);

/** Some nodes refuse with an HTTP error and a JSON-RPC code. The app acts on the code; the node's own words stay here. */
function refusal(text: string) {
  try {
    const { error } = JSON.parse(text) as { error?: { code?: unknown; data?: unknown } };
    if (typeof error?.code !== "number" || error.code === 429) return null;
    return { code: error.code, message: "BNB Chain refused this request", ...(isData(error.data) ? { data: error.data } : {}) };
  } catch {
    return null;
  }
}
