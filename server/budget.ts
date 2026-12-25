/**
 * What the paid node may cost in a day. Its host counts every question in units, and a free
 * account has 30 million of them a month. Without a key of our own nobody pays.
 */
import { Limiter, type Limits, own, take, waitFor } from "./limit.ts";

const DAY = 24 * 3_600_000;
/**
 * A page that is open all day asks for about 110,000 units when its money is ready, for 400,000
 * when its wallet is set up and still empty, and for 540,000 while a deposit waits for its
 * approval. One visitor has five times that. The first share is there for people who have asked for
 * little so far, so a few strangers cannot take everything.
 */
const budget: Limits[] = [
  { each: new Limiter(200_000, DAY), all: new Limiter(5_000_000, DAY) },
  { each: new Limiter(2_600_000, DAY), all: new Limiter(10_000_000, DAY) },
];

/** What to say when there is too little left for this question. */
export function overspent(who: string, units: number): string | null {
  if (!process.env.BSC_RPC_URL || !waitFor(budget, who, units)) return null;
  return own(budget, who, units) ? "Your network has asked BNB Chain too often today. Try again tomorrow." : "Many people have asked BNB Chain through this page today. Try again tomorrow.";
}
/** Takes that much from the budget. */
export const pay = (who: string, units: number) => void (process.env.BSC_RPC_URL && take(budget, who, units));
/**
 * Counts a question once the node has worked on it, or when the visitor hangs up before that. One
 * that it did not take is free: a page asks on and on while the node is down, and that must not
 * use up everybody's day.
 */
export async function counted(answer: Promise<Response>, who: string, units: number, left: AbortSignal): Promise<Response> {
  const res = await answer.catch((e) => {
    if (left.aborted) pay(who, units);
    throw e;
  });
  // With 400 it says what is wrong with the question.
  if (res.ok || res.status === 400) pay(who, units);
  return res;
}
