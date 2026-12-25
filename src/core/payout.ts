/** Who got a payment out of the pool, and how much. The pool's public list does not say it, the payment's transaction does. */
import { type Address, type Hex, type Log, erc20Abi, isAddress, parseEventLogs } from "viem";
import { POOL, PP_USDT, PP_USDT_ROUTER, PP_USDT_ZAP, USDT } from "./config.ts";

export interface Payee {
  /** Null for a move inside the pool or a swap, which another app must have made. */
  to: Address | null;
  usdt: bigint;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** The money passes through these. */
const WAY = [PP_USDT, PP_USDT_ROUTER, PP_USDT_ZAP, ...Object.values(POOL)];

export const transfers = (logs: Log[]) => parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs }).filter((l) => same(l.address, USDT));
/** Read from everything that a payment out of the pool wrote down. */
export function payee(logs: Log[]): Payee {
  const [most] = transfers(logs).filter((l) => !WAY.some((a) => same(a, l.args.to))).sort((a, b) => (a.args.value < b.args.value ? 1 : -1));
  return { to: most?.args.to ?? null, usdt: most?.args.value ?? 0n };
}

/** Our own server takes no more at once. */
const MOST = 2000;
/**
 * Who got each of these payments. Our own server is always asked about the
 * pool's whole public list and never about a part of it, so it cannot tell which
 * of them are this person's. A long list goes there in pieces, always all of them,
 * the newest first: it looks up only so many in a minute. Null: not known.
 */
export async function payees(hashes: readonly Hex[], at = "/api/payouts"): Promise<(Payee | null)[]> {
  if (hashes.length === 0) return [];
  if (hashes.length > MOST) {
    const newest = await payees(hashes.slice(-MOST), at);
    return [...(await payees(hashes.slice(0, -MOST), at)), ...newest];
  }
  const res = await fetch(at, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ hashes }), signal: AbortSignal.timeout(30_000) });
  const { got } = (await res.json().catch(() => ({}))) as { got?: unknown };
  const odd = new Error("The list of payments could not be read.");
  if (!res.ok || !Array.isArray(got) || got.length !== hashes.length) throw odd;
  return got.map((x) => {
    if (x === null) return null;
    const [to, usdt] = Array.isArray(x) ? x : [];
    if ((to !== null && !isAddress(String(to), { strict: false })) || typeof usdt !== "string" || !/^\d{1,78}$/.test(usdt)) throw odd;
    return { to: to as Address | null, usdt: BigInt(usdt) };
  });
}
