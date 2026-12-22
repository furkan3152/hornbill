/**
 * What things are worth, read on chain and never from the swap service or the
 * relayer. An asset without a usable price cannot be bought or sold.
 */
import { type Abi, type Address, type PublicClient, parseAbi } from "viem";
import { ASSETS, ASSET_IDS, type AssetId, SGOV } from "./config.ts";

/** USD with 8 decimals. Null: unread, stale, or outside any sane range. */
export interface Prices {
  usdt: bigint;
  asset: Record<AssetId, bigint | null>;
}
export type PriceReader = Pick<PublicClient, "multicall">;
export type Token = AssetId | "usdt";

const USD = 10n ** 8n;
interface Feed {
  address: Address;
  description: string;
  least: bigint;
  most: bigint;
}
/** Chainlink on BNB Chain. Each says what it measures, and that is checked at every reading. */
export const FEEDS: Record<Exclude<Token, "sgov">, Feed> = {
  usdt: { address: "0xB97Ad0E74fa7d920791E90258A6E2085088b4320", description: "USDT / USD", least: (USD * 98n) / 100n, most: (USD * 102n) / 100n },
  btcb: { address: "0x264990fbd0A4796A3E3d8E37C4d5F87a3aCa5Ebf", description: "BTC / USD", least: 10_000n * USD, most: 1_000_000n * USD },
  wbnb: { address: "0x0567F2323251f0Aab15c8dFb1967E4e8A7D42aeE", description: "BNB / USD", least: 50n * USD, most: 20_000n * USD },
  xaut: { address: "0x86896fEB19D8A607c3b11f2aF50A0f239Bd71CD0", description: "XAU / USD", least: 1_000n * USD, most: 20_000n * USD },
};
const FEED_IDS = Object.keys(FEEDS) as (keyof typeof FEEDS)[];
const MAX_AGE = 3600n;
/** A clock may run this much behind BNB Chain. */
const CLOCK_SLACK = 300n;

/** Ondo's own count of fund shares behind one SGOVon. It grows as dividends are paid in. */
const ONDO_ORACLE: Address = "0xF4Fd8a1B412633e10527454137A29Db7Aa35F15e";
const ONE = 10n ** 18n;
const SHARES_MOST = 2n * ONE;
/**
 * No feed on BNB Chain gives the fund's share price. It holds T-bills and pays
 * its interest out monthly, so the price only saws: from December 2024 to
 * December 2026 every close was between 100.21 and 100.74 USD.
 */
const SGOV_SHARE = 100_475_000_00n;
/** XAUt trades about 0.5% under the gold price, a little less to buy and a little more to sell. */
const GOLD_PPM = 995_000n;
const PPM = 1_000_000n;
/** How far the real price can be from ours, either way. Every comparison takes the side that is worse for the user. */
const ERROR_PPM: Record<Token, bigint> = { usdt: 0n, btcb: 0n, wbnb: 0n, sgov: 2_700n, xaut: 5_000n };

const abi = parseAbi([
  "function description() view returns (string)",
  "function decimals() view returns (uint8)",
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function getRoundData(uint80) view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function getSValue(address) view returns (uint128 value, bool paused)",
  "function getCurrentBlockTimestamp() view returns (uint256)",
]);
const MULTICALL: Address = "0xcA11bde05977b3631167028862bE2a173976CA11";
type Round = readonly [bigint, bigint, bigint, bigint, bigint];

/** What the feed says, brought to the token we hold. */
const asToken = (id: keyof typeof FEEDS, answer: bigint) => (id === "xaut" ? (answer * GOLD_PPM) / PPM : answer);

/** Throws only when USDT itself has no usable price, because then nothing can be compared. */
export async function readPrices(client: PriceReader): Promise<Prices> {
  const ask = (address: Address, functionName: string, ...args: unknown[]) => ({ address, abi: abi as Abi, functionName, args });
  const read = await client.multicall({
    allowFailure: true,
    contracts: [ask(MULTICALL, "getCurrentBlockTimestamp"), ask(ONDO_ORACLE, "getSValue", SGOV), ...FEED_IDS.flatMap((id) => ["description", "decimals", "latestRoundData"].map((f) => ask(FEEDS[id].address, f)))],
  });
  const got = (i: number): unknown => (read[i]?.status === "success" ? read[i].result : undefined);
  const block = got(0) as bigint | undefined;
  // A node that is stuck in the past would call an old price new.
  const clock = BigInt(Math.floor(Date.now() / 1000));
  const now = block === undefined ? null : block > clock ? block : clock;

  const feed = (id: keyof typeof FEEDS): bigint | null => {
    const at = 2 + 3 * FEED_IDS.indexOf(id);
    const { description, least, most } = FEEDS[id];
    const round = got(at + 2) as Round | undefined;
    if (now === null || !round || got(at) !== description || got(at + 1) !== 8) return null;
    const [, answer, , updated] = round;
    if (updated === 0n || now - updated > MAX_AGE || updated > now + CLOCK_SLACK || answer < least || answer > most) return null;
    return asToken(id, answer);
  };
  const usdt = feed("usdt");
  if (usdt === null) throw new Error("The price of USDT is missing, too old or far from 1 USD, so nothing is bought or sold now. Your money has not moved. Try again later.");

  const ondo = got(1) as readonly [bigint, boolean] | undefined;
  const sgov = ondo && !ondo[1] && ondo[0] >= ONE && ondo[0] <= SHARES_MOST ? (SGOV_SHARE * ondo[0]) / ONE : null;
  return { usdt, asset: { sgov, xaut: feed("xaut"), btcb: feed("btcb"), wbnb: feed("wbnb") } };
}

const decimals = (t: Token) => (t === "usdt" ? 18 : ASSETS[t].decimals);
/** In USD with 26 decimals, so that nothing is lost to rounding. */
function worth(prices: Prices, token: Token, amount: bigint, side: "most" | "least"): bigint | null {
  const price = token === "usdt" ? prices.usdt : prices.asset[token];
  if (price === null) return null;
  const error = side === "most" ? ERROR_PPM[token] : -ERROR_PPM[token];
  return (amount * price * (PPM + error) * 10n ** BigInt(18 - decimals(token))) / PPM;
}

export interface Side {
  token: Token;
  amount: bigint;
}
/**
 * What a trade costs at worst, in hundredths of a percent, rounded up: what is
 * given counts at the most it can be worth, what comes back at the least.
 * `kept` is the part of what was given that comes back unswapped.
 * Null when one of the two has no price.
 */
export function costBps(prices: Prices, give: Side, get: Side, kept = 0n): number | null {
  const all = worth(prices, give.token, give.amount, "most");
  const swapped = worth(prices, give.token, give.amount - kept, "most");
  const back = worth(prices, get.token, get.amount, "least");
  if (all === null || swapped === null || back === null || all <= 0n) return null;
  const lost = (swapped - back) * 10_000n;
  return Number(lost > 0n ? (lost + all - 1n) / all : lost / all);
}

/** The least of `get` that keeps the cost within `limit`. */
export function leastFor(prices: Prices, give: Side, get: Token, limit: number): bigint | null {
  const unit = 10n ** BigInt(decimals(get));
  const paid = worth(prices, give.token, give.amount, "most");
  const one = worth(prices, get, unit, "least");
  if (paid === null || one === null) return null;
  const per = one * 10_000n;
  return (paid * BigInt(10_000 - limit) * unit + per - 1n) / per;
}

/** Highest cost we accept, in hundredths of a percent. T-bills and gold get more room, because their price is known less exactly. */
export const mostCost = (...tokens: Token[]) => 150 + 50 * tokens.filter((t) => t === "sgov" || t === "xaut").length;

const DAY = 86_400n;
const PHASE = 1n << 64n;
/** 30 days hold about 45,000 rounds of the fastest feed. */
const LOOK_BACK = Array.from({ length: 20 }, (_, i) => 1n << BigInt(i));
const ENOUGH_DAYS = 24;

/** The middle of the daily prices of the last 30 days, or null when too few days can be read. */
export async function median30(client: PriceReader, id: AssetId): Promise<bigint | null> {
  if (id === "sgov" || !ASSET_IDS.includes(id)) return null;
  const { address, description, least, most } = FEEDS[id];
  try {
    const [name, places, last] = await client.multicall({ allowFailure: false, contracts: [{ address, abi, functionName: "description" }, { address, abi, functionName: "decimals" }, { address, abi, functionName: "latestRoundData" }] });
    if (name !== description || places !== 8) return null;
    const [newest, , , at] = last;
    const rounds = async (ids: bigint[]) =>
      (await client.multicall({ allowFailure: true, contracts: ids.map((r) => ({ address, abi, functionName: "getRoundData", args: [r] }) as const) }))
        .flatMap((r) => (r.status === "success" && r.result[3] > 0n && r.result[1] >= least && r.result[1] <= most ? [{ round: r.result[0], price: r.result[1], time: r.result[3] }] : []));

    // First how fast the rounds go by, then the round nearest to each day.
    const marks = [{ round: newest, time: at }, ...(await rounds(LOOK_BACK.filter((n) => newest % PHASE > n).map((n) => newest - n)))].sort((a, b) => (a.round > b.round ? -1 : 1));
    const wanted = Array.from({ length: 30 }, (_, i) => at - BigInt(i) * DAY).flatMap((time) => {
      const i = marks.findIndex((m) => m.time <= time);
      if (i < 0) return [];
      const [older, newer] = [marks[i]!, marks[Math.max(0, i - 1)]!];
      const span = newer.time - older.time;
      return [span <= 0n ? older.round : older.round + ((newer.round - older.round) * (time - older.time)) / span];
    });
    const days = new Map((await rounds([...new Set(wanted)])).filter((r) => r.time <= at && at - r.time <= 31n * DAY).map((r) => [(at - r.time) / DAY, r.price]));
    if (days.size < ENOUGH_DAYS) return null;
    const sorted = [...days.values()].sort((a, b) => (a < b ? -1 : 1));
    return asToken(id, sorted[Math.floor(sorted.length / 2)]!);
  } catch {
    return null;
  }
}
