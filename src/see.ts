/**
 * One step back from a wallet, the way anybody takes it in a block explorer: who
 * filled it, and what lies there now. Our own server is asked, about public data.
 */
import { type Address, type Hex, type PublicClient, createPublicClient, erc20Abi, http, isAddress } from "viem";
import { bsc } from "viem/chains";
import { POOL, PP_USDT_ROUTER, USDC, USDT, copyAt } from "./core/config.ts";
import { COMPANY, isPersonal } from "./core/pocket.ts";

export interface Filled {
  from: Address;
  coin: "USDT" | "USDC" | "BNB";
  value: bigint;
  /** Seconds. */
  time: number;
  hash: Hex;
  kind: "wallet" | "company" | "contract" | "pool";
  /** What lies there now: USDT and USDC together, and BNB. */
  dollars: bigint;
  bnb: bigint;
  /** Transactions it has made. */
  made: number;
}
type Reader = Pick<PublicClient, "readContract" | "getBalance" | "getTransactionCount" | "getCode" | "getTransaction">;

const PAYS_OUT = [...Object.values(POOL), PP_USDT_ROUTER].map((a) => a.toLowerCase());
const COINS: unknown[] = ["USDT", "USDC", "BNB"];
/** Our server sends no more than this. */
const MOST = 5;
const unread = () => new Error("The history of this address could not be read. Try again in a minute.");

const nodeAt = (url: string): Reader => createPublicClient({ chain: bsc, transport: http(url), batch: { multicall: true } });
async function askLinks(of: Address, at: string): Promise<{ last?: unknown; complete?: unknown }> {
  const res = await fetch(at, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ of }), signal: AbortSignal.timeout(30_000) });
  // Trying again in a minute does not help when the server lacks the key for this, or has given too much today. It says so itself.
  const said = [429, 501, 503].includes(res.status) && ((await res.json().catch(() => null)) as { error?: string } | null)?.error;
  if (said) throw new Error(said);
  if (!res.ok) throw unread();
  return res.json();
}

/** The newest first, each wallet once. `complete`: nothing older was left out. */
export async function oneStepBack(of: Address, chain: Reader = nodeAt(`${location.origin}/api/rpc`), ask = (of: Address) => askLinks(of, "/api/links")): Promise<{ filled: Filled[]; complete: boolean }> {
  const { last, complete } = await ask(of);
  if (!Array.isArray(last)) throw unread();
  const filled = await Promise.all(
    last.slice(0, MOST).map(async (l): Promise<Filled> => {
      const { from, coin, value, time, hash } = l as Record<string, unknown>;
      if (typeof from !== "string" || !isAddress(from, { strict: false }) || !COINS.includes(coin) || !/^\d{1,30}$/.test(String(value)) || !(typeof time === "number" && time > 0 && time < 1e11) || !/^0x[0-9a-f]{64}$/i.test(String(hash))) throw unread();
      const holds = (token: Address) => chain.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [from] });
      const [usdt, usdc, bnb, made, code] = await Promise.all([holds(USDT), holds(USDC), chain.getBalance({ address: from }), chain.getTransactionCount({ address: from }), chain.getCode({ address: from })]);
      // The pool's USDT comes out of Aave's contract, as anybody's does who lends there. The contract that was called tells them apart.
      const called = isPersonal(code) ? null : (await chain.getTransaction({ hash: hash as Hex })).to?.toLowerCase();
      const kind = called && PAYS_OUT.includes(called) ? "pool" : !isPersonal(code) ? "contract" : made >= COMPANY ? "company" : "wallet";
      return { from, coin: coin as Filled["coin"], value: BigInt(value as string), time, hash: hash as Hex, kind, dollars: usdt + usdc, bnb, made };
    }),
  );
  return { filled, complete: complete === true };
}

/** The same on the test network, where only what has happened on this copy is known. */
export const oneStepBackOn = (copy: string, of: Address) => {
  const { ours, links } = copyAt(location.origin, copy);
  return oneStepBack(of, nodeAt(ours), (of) => askLinks(of, links));
};
