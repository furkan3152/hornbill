/**
 * Which addresses a small wallet had payments with in USDT, USDC or BNB, and who filled it
 * last, from the node's own index. The browser asks about the small wallet alone and compares
 * at home, so no question ever names two wallets together. The address comes in
 * the body, which our code writes to no log.
 */
import { CHAIN_ID, USDC, USDT } from "../src/core/config.ts";
import { OVER, counted, isOver, overspent } from "./budget.ts";
import { capped } from "./capped.ts";
import { Limiter, type Limits, take, waitFor } from "./limit.ts";

const MINUTE = 60_000;
/** Each question is two searches of the node's index, which cost far more than a plain read. The first share is there for whoever comes, whatever the others do. */
const often: Limits[] = [
  { each: new Limiter(5, MINUTE), all: new Limiter(100, MINUTE) },
  { each: new Limiter(15, MINUTE), all: new Limiter(100, MINUTE) },
];
/** The two searches, and at most this much for the number of the chain. */
const UNITS = 2 * 120 + 10;
/** The most the node hands out at once. A personal wallet has fewer; for a busy one the answer says that it is not complete. */
const PAGE = "0x3e8";
const MAX_ANSWER = 4_000_000;
const TIMEOUT_MS = 20_000;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

interface Row {
  from?: unknown;
  to?: unknown;
  category?: unknown;
  hash?: unknown;
  metadata?: { blockTimestamp?: unknown } | null;
  rawContract?: { value?: unknown; address?: unknown } | null;
}
/** What people fill a small wallet with, and the least of it that is not just dust from a stranger. */
const COINS = new Map<string, { coin: string; least: bigint }>([
  [USDT.toLowerCase(), { coin: "USDT", least: 10n ** 18n }],
  [USDC.toLowerCase(), { coin: "USDC", least: 10n ** 18n }],
  ["", { coin: "BNB", least: 10n ** 15n }],
]);
const LAST = 5;
/** The wallets that filled this one last, each with its newest payment. */
function lastFrom(incoming: Row[], of: string) {
  const found = new Map<string, object>();
  for (const t of incoming) {
    const from = typeof t.from === "string" && ADDRESS.test(t.from) ? t.from.toLowerCase() : null;
    const { value, address } = t.rawContract ?? {};
    const kind = COINS.get(t.category === "erc20" ? String(address).toLowerCase() : "");
    const time = Date.parse(String(t.metadata?.blockTimestamp)) / 1000;
    if (!from || from === of || found.has(from) || !kind || typeof value !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(value) || BigInt(value) < kind.least || !(time > 0) || !/^0x[0-9a-fA-F]{64}$/.test(String(t.hash))) continue;
    found.set(from, { from, coin: kind.coin, value: String(BigInt(value)), time, hash: t.hash });
    if (found.size === LAST) break;
  }
  return [...found.values()];
}

const fail = (status: number, error: string, headers?: HeadersInit) => Response.json({ error }, { status, headers });
const UNREAD = "The history of this address could not be read.";
const NO_KEY = "This server has no node key, so it cannot look up who filled a wallet. Whoever runs it has to set BSC_RPC_URL.";
const WRONG = "This server's node refuses its key or is not on BNB Chain, so it cannot look up who filled a wallet. Whoever runs it has to correct BSC_RPC_URL.";

export async function POST(req: Request): Promise<Response> {
  const asked = (await req.json().catch(() => null)) as { of?: unknown } | null;
  const of = asked?.of;
  if (typeof of !== "string" || !ADDRESS.test(of)) return fail(400, "Send one address.");
  const who = req.headers.get("x-client-ip") || "unknown";
  if (!take(often, who)) return fail(429, "Too many requests. Wait a minute.", { "retry-after": String(waitFor(often, who)) });
  const node = process.env.BSC_RPC_URL;
  if (!node) return fail(501, NO_KEY);
  if (!/^https?:\/\//.test(node)) return fail(501, WRONG);
  const spent = overspent(who, UNITS);
  if (spent) return fail(429, spent);

  // BNB sent for fees ties two wallets together as well as USDT does, so it asks for both, also when a contract passed them on.
  // But not for payments of nothing: in USDT and USDC too, anybody can write those down for any two wallets.
  const search = { fromBlock: "0x0", toBlock: "latest", category: ["external", "internal", "erc20"], excludeZeroValue: true, maxCount: PAGE, order: "desc", withMetadata: true };
  const searches = [{ toAddress: of }, { fromAddress: of }].map((side, id) => ({ jsonrpc: "2.0", id, method: "alchemy_getAssetTransfers", params: [{ ...search, ...side }] }));
  // The same key opens other chains as well, and there this wallet may have no past at all.
  const calls = [...searches, { jsonrpc: "2.0", id: searches.length, method: "eth_chainId", params: [] }];
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(TIMEOUT_MS)]);
  try {
    const coming = fetch(node, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(calls), signal, redirect: "error" });
    const res = await counted(coming, who, UNITS, req.signal);
    const text = await capped(res, MAX_ANSWER, signal);
    if (isOver(res.status, text)) return fail(429, OVER);
    if (res.status === 401 || res.status === 403) return fail(501, WRONG);
    if (!res.ok) throw new Error("refused");
    const all = JSON.parse(text) as { id?: unknown; result?: unknown }[];
    if (!Array.isArray(all) || all.length !== calls.length) throw new Error("not every answer");
    const chain = all.find((a) => a.id === searches.length)?.result;
    if (typeof chain !== "string") throw new Error("no chain");
    if (Number(chain) !== CHAIN_ID) return fail(501, WRONG);
    const answers = all.filter((a) => a.id !== searches.length) as { id?: unknown; result?: { transfers?: Row[]; pageKey?: unknown } }[];
    const others = new Set<string>();
    for (const { result } of answers) {
      // Read in full or not at all: a part taken for the whole would call a linked wallet clean.
      if (!Array.isArray(result?.transfers)) throw new Error("no list");
      for (const t of result.transfers) {
        const coin = t.category === "erc20" ? String(t.rawContract?.address).toLowerCase() : "";
        // Anybody can make a coin that says of any two wallets that one paid the other. So it counts as a partner itself, and names nobody else.
        const foreign = ADDRESS.test(coin) && !COINS.has(coin);
        // Whoever makes a contract pays to nobody.
        for (const a of foreign ? [coin] : t.to == null ? [t.from] : [t.from, t.to]) {
          if (typeof a !== "string" || !ADDRESS.test(a)) throw new Error("no address");
          others.add(a.toLowerCase());
        }
      }
    }
    others.delete(of.toLowerCase());
    const incoming = answers.find((a) => a.id === 0)!.result!.transfers!;
    return Response.json({ with: [...others], complete: answers.every((a) => !a.result!.pageKey), last: lastFrom(incoming, of.toLowerCase()) });
  } catch {
    // The original error can name the node's address, which holds the key.
    return fail(502, UNREAD);
  }
}
