/**
 * Who got each payment out of the pool, and how much. A browser hands over the
 * pool's whole public list and picks its own payments out of the answer, so the
 * question does not say which of them are its own.
 */
import { type Hex, type Log, parseEventLogs } from "viem";
import { poolAbi } from "../src/core/abi.ts";
import { POOL, PP_USDT } from "../src/core/config.ts";
import { payee } from "../src/core/payout.ts";
import { FREE, counted, isDrained, overspent } from "./budget.ts";
import { capped } from "./capped.ts";
import { Limiter, type Limits, take } from "./limit.ts";

const MINUTE = 60_000;
const perVisitor = new Limiter(30, MINUTE);
/** Each payment is looked up once and then known, so more than this is somebody sending numbers of their own. The first share is there for whoever comes, whatever the others do. */
const lookups: Limits[] = [
  { each: new Limiter(200, MINUTE), all: new Limiter(1200, MINUTE) },
  { each: new Limiter(300, MINUTE), all: new Limiter(800, MINUTE) },
];
/** What the node takes for one of them. */
const UNITS = 20;
const MOST = 2000;
const BATCH = 50;
/** One receipt has about 10,000 characters. */
const MAX_ANSWER = 5_000_000;
const TIMEOUT_MS = 20_000;
/** For a free node as long as another one can still be asked. */
const FREE_MS = 8_000;
const HASH = /^0x[0-9a-f]{64}$/;

/** What the page gets for one payment: the receiver, if it had one, and the amount. */
type Got = [to: string | null, usdt: string];
/** Never changes once it is on the chain, so it is kept as long as the server runs. */
const known = new Map<Hex, Got>();

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** Only what the pool itself calls a payment out of this kind of money. */
function read(hash: Hex | undefined, receipt: { transactionHash?: unknown; status?: unknown; logs?: unknown } | null | undefined): Got | null {
  if (!hash || receipt?.transactionHash !== hash || receipt.status !== "0x1" || !Array.isArray(receipt.logs)) return null;
  const logs = receipt.logs as Log[];
  if (!parseEventLogs({ abi: poolAbi, eventName: "Transacted", logs }).some((l) => same(l.address, POOL.poolVault) && same(l.args.asset, PP_USDT))) return null;
  const { to, usdt } = payee(logs);
  return [to, String(usdt)];
}

async function lookUp(who: string, hashes: Hex[], left: AbortSignal) {
  const signal = AbortSignal.any([left, AbortSignal.timeout(TIMEOUT_MS)]);
  const units = hashes.length * UNITS;
  const paid = overspent(who, units) ? undefined : process.env.BSC_RPC_URL;
  for (const node of paid ? [paid, ...FREE] : FREE) {
    const open = hashes.filter((h) => !known.has(h));
    if (!open.length) return;
    const calls = open.map((hash, id) => ({ jsonrpc: "2.0", id, method: "eth_getTransactionReceipt", params: [hash] }));
    // One that hangs must leave time for the next.
    const limit = node === paid || node === FREE.at(-1) ? signal : AbortSignal.any([signal, AbortSignal.timeout(FREE_MS)]);
    try {
      const coming = fetch(node, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(calls), signal: limit, redirect: "error" });
      const res = await (node === paid ? counted(coming, who, units, left) : coming);
      const text = await capped(res, MAX_ANSWER, limit);
      const all = (res.ok ? JSON.parse(text) : null) as ({ id: number; result?: object } | null)[] | null;
      for (const a of Array.isArray(all) ? all : []) {
        const hash = open[a?.id ?? -1];
        const got = read(hash, a?.result);
        if (got) known.set(hash!, got);
      }
      if (node === paid && !isDrained(res.status, text)) return;
    } catch (e) {
      if (node === paid) throw e;
    }
  }
}

const fail = (status: number, error: string, headers?: HeadersInit) => Response.json({ error }, { status, headers });

export async function POST(req: Request): Promise<Response> {
  const { hashes } = ((await req.json().catch(() => null)) ?? {}) as { hashes?: unknown };
  if (!Array.isArray(hashes) || hashes.length === 0 || hashes.length > MOST || !hashes.every((h) => typeof h === "string" && HASH.test(h))) return fail(400, "Send a list of transactions.");
  const who = req.headers.get("x-client-ip") || "unknown";
  if (!perVisitor.take(who)) return fail(429, "Too many requests. Wait a minute.", { "retry-after": String(perVisitor.wait) });
  // The list begins with the oldest. The newest go first: after a start there is not enough for all at once, and whoever has just paid should not have to wait.
  const fresh = [...new Set(hashes as Hex[])].filter((h) => !known.has(h)).reverse();
  const parts: Hex[][] = [];
  for (let i = 0; i < fresh.length; i += BATCH) {
    const part = fresh.slice(i, i + BATCH);
    if (take(lookups, who, part.length)) parts.push(part);
  }
  // What nobody looks up now, or the node does not answer, stays unknown, and what is known is told all the same. The node's own words can name its address, which holds the key.
  await Promise.all(parts.map((p) => lookUp(who, p, req.signal).catch(() => {})));
  return Response.json({ got: (hashes as Hex[]).map((h) => known.get(h) ?? null) });
}
