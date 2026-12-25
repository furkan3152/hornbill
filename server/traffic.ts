/**
 * How much may be downloaded from this server. Its host gives 5 GB a month for nothing, and
 * whatever else its owner runs there shares them.
 */
import { Limiter, type Limits, inDays, own, take, waitFor } from "./limit.ts";

const MB = 1e6;
const DAY = 24 * 3_600_000;
/**
 * Every file counts here with its headers, and every answer under /api without them. The films
 * stop after the first third, the pictures and the files for a refill after the second, and the
 * page's code before the last ninth. That is kept for the way out of the pool, and nothing else
 * takes from it. The count starts anew with the server.
 */
const MONTH = { each: 1_000 * MB, all: 4_500 * MB };
const month: Limits = { each: new Limiter(MONTH.each, 31 * DAY), all: new Limiter(MONTH.all, 31 * DAY) };
const KEPT = 1 / 9;

export interface Share {
  what: string;
  limits: Limits[];
}
/**
 * In MB a day, for one visitor and for all together. The first pair is there for people who
 * have had little so far, so a few strangers cannot take everything.
 */
const share = (what: string, ...pairs: [each: number, all: number][]): Share => ({ what, limits: pairs.map(([each, all]) => ({ each: new Limiter(each * MB, DAY), all: new Limiter(all * MB, DAY) })) });
/** What the headers of an answer take. */
const HEAD = 1_000;
/**
 * The front page has 3 KB. The headers of every file count here too, and of every answer that is nothing
 * else, so nobody can ask for those on and on. A visit takes about 60 KB. The first pair has no end for
 * all together: the front page also tells how to get money out without it, so it opens for whoever comes.
 */
const front = share("this page", [3, Infinity], [9, 90]);
/** All of it has 6 MB, and a browser loads it once. So there is enough for more than twenty new people behind one address. */
const code = share("this page", [15, 600], [135, 300]);
/** The way out of the pool has 5 MB. Other downloads cannot use up its share, nor that of the code it needs. */
const wayOut = share("the files for the way out", [10, 300], [40, 100]);
const pictures = share("the pictures", [1, 40], [19, 60]);
/**
 * A long visit loads 2.2 MB of them, and 3.7 MB when the window changes from wide to
 * narrow. So there is enough for ten people behind one address. Without them the page
 * shows still pictures.
 */
const films = share("the films", [4, 60], [46, 60]);
/** The one for a deposit has 2 MB, and those for a refill have 12 to 16. */
const proofs = share("the proof files", [30, 400], [120, 200]);
/** What /api says about BNB Chain. An open page takes a few MB of that in a day. The pool's lists have limits of their own, in pool.ts. */
export const answers = share("data from BNB Chain", [10, 400], [40, 200]);

/** Which share a file is taken from. */
export function shareOf(path: string, type: string): Share {
  if (type.startsWith("text/html")) return front;
  if (type.startsWith("video/")) return films;
  if (type.startsWith("image/")) return pictures;
  if (!path.startsWith("/circuits/")) return code;
  return path.startsWith("/circuits/ragequit/") ? wayOut : proofs;
}

/** What to say when this visitor cannot have `n` bytes more. */
export function usedUp(from: Share, who: string, n: number): { status: number; error: string; wait: number } | null {
  const no = (mine: boolean, time: string, wait: number, again: string) => ({ status: mine ? 429 : 503, error: `${mine ? "Your network has" : "Many people have"} downloaded ${from.what}${mine ? " too often" : ""} ${time}. Try again ${again}.`, wait });
  const today = waitFor(from.limits, who, n);
  if (today) return no(own(from.limits, who, n), "today", today, "tomorrow");
  // Whoever has the page already gets to their money with the answers alone, and those are short. So is the front page.
  if (from === answers || from === front) return null;
  const kept = from === wayOut ? 0 : from === code ? KEPT : from === films ? 2 / 3 : 1 / 3;
  const mine = !month.each.room(who, n + kept * MONTH.each);
  if (!mine && month.all.room("all", n + kept * MONTH.all)) return null;
  const { wait } = mine ? month.each : month.all;
  return no(mine, "this month", wait, inDays(wait));
}
/** Counts what is on its way, and says whether it still fits. Some answers go on after a visitor's part of the month is used up, but they take nothing more from the others, nor from the way out. */
export function sent(from: Share | null, who: string, n: number): boolean {
  const kept = from === wayOut ? 0 : KEPT;
  if (month.each.room(who, n + kept * MONTH.each) && month.each.take(who, n) && month.all.room("all", n + kept * MONTH.all)) month.all.take("all", n);
  return !from || take(from.limits, who, n);
}
/** Counts the headers of an answer about a file, whatever it says. What to say instead when this visitor has had too many. */
export function tooOften(who: string): ReturnType<typeof usedUp> {
  const no = usedUp(front, who, HEAD);
  if (!no) sent(front, who, HEAD);
  return no;
}
