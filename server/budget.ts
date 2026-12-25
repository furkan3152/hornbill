/**
 * What the paid node may cost. Its host counts every question in units, and gives so many of
 * them a month. Without a key of our own nobody pays.
 */
import { Limiter, type Limits, inDays, own, take, waitFor } from "./limit.ts";

/**
 * Free nodes for the time when it has nothing left, or when nobody has given this server a key.
 * They hear of small wallets then, so they are none of those that the browser asks about the refill wallet.
 */
export const FREE = ["https://bsc-mainnet.public.blastapi.io", "https://bsc-dataseed1.ninicoin.io"];

const DAY = 24 * 3_600_000;
/** The units of a month: 30 million with a free account. For any other plan BSC_RPC_UNITS says how many. */
const MONTH = Number(process.env.BSC_RPC_UNITS) || 30_000_000;
/**
 * The last third is kept for the pool's past. The count lies in memory and starts anew with the
 * server, so the node can have nothing left before this says so. It says so itself then, and a
 * free one is asked. See rpc.ts.
 */
const month: Limits = { each: new Limiter(MONTH / 5, 31 * DAY), all: new Limiter(MONTH, 31 * DAY) };
const KEPT = MONTH / 3;
/**
 * A page that is open all day asks for most while a payment does not show up, because it looks
 * every minute then. One visitor has enough for several pages on such a day. The first share is
 * there for people who have asked for little so far, so a few strangers cannot take everything.
 */
const budget: Limits[] = [
  { each: new Limiter(200_000, DAY), all: new Limiter(5_000_000, DAY) },
  { each: new Limiter(1_400_000, DAY), all: new Limiter(10_000_000, DAY) },
];
/**
 * What no free node gives out: the pool's past. Whoever takes money out in public while the pool's
 * index is down has to read it, in a few long lists. No other question can use up what is kept for
 * that, and nobody can use it up in one day.
 */
const past: Limits[] = [{ each: new Limiter(100_000, DAY), all: new Limiter(KEPT / 10, DAY) }];

/** What to say when there is too little left for this question. `kept`: it may use what is kept for the pool's past. */
export function overspent(who: string, units: number, kept = false): string | null {
  if (!process.env.BSC_RPC_URL) return null;
  const no = (mine: boolean, time: string, again: string) => `${mine ? "Your network has asked BNB Chain too often" : "Many people have asked BNB Chain through this page"} ${time}. Try again ${again}.`;
  const from = kept ? past : budget;
  if (waitFor(from, who, units)) return no(own(from, who, units), "today", "tomorrow");
  const mine = !kept && !month.each.room(who, units);
  if (!mine && month.all.room("all", kept ? units : units + KEPT)) return null;
  return no(mine, "this month", inDays((mine ? month.each : month.all).wait));
}
/** Takes that much from the budget. */
export function pay(who: string, units: number, kept = false) {
  if (!process.env.BSC_RPC_URL) return;
  take(kept ? past : budget, who, units);
  month.each.take(who, units);
  month.all.take("all", units);
}
/**
 * Counts a question once the node has worked on it, or when the visitor hangs up before that. One
 * that it did not take is free: a page asks on and on while the node is down, and that must not
 * use up everybody's day.
 */
export async function counted(answer: Promise<Response>, who: string, units: number, left: AbortSignal, kept = false): Promise<Response> {
  const res = await answer.catch((e) => {
    if (left.aborted) pay(who, units, kept);
    throw e;
  });
  // With 400 it says what is wrong with the question.
  if (res.ok || res.status === 400) pay(who, units, kept);
  return res;
}
/** What to say when the node's own month is over. This server may have started after most of it was used. */
export const OVER = "Many people have asked BNB Chain through this page this month. Try again next month.";
export const isOver = (status: number, text: string) => isDrained(status, text) && /month/i.test(text);
/** Whether a node says that it has nothing left for us, with its status or inside the answer. */
export const isDrained = (status: number, text: string) => status === 429 || /"code"\s*:\s*429\b/.test(text);
