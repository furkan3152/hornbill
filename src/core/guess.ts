import { parseEther } from "viem";
import { FAR, FEE_SHARES, LEFT_IN, REFILLS, type Refill } from "./config.ts";
import { type Crowd, type Deal, type Paid, crowd, suspects } from "./crowd.ts";
import type { PublicDeposit } from "./record.ts";

/**
 * We try to find our own user, before anybody else does. Somebody has read the
 * pool's whole public record and wants to know who refilled this small wallet. Here
 * everyone who could have is put in order, the most suspicious first, and the app
 * says how far down our user stands. scripts/attack.ts runs the same code on
 * made-up people.
 */

const DAY = 86_400;
const MONTH = 30 * DAY;
const sum = (l: readonly number[]) => l.reduce((a, b) => a + b, 0);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** What the record tells about one person at the moment of a payment. */
export interface Trace {
  who: readonly string[];
  /** The share of the histories dealt in crowd.ts in which this person still had enough. */
  could: number;
  /** Seconds since the last deposit, and the shares put in. What visibly left again does not count. */
  wait: number;
  left: number;
}
/** Everybody who had money in the pool before the first of these payments. What came in later says nothing. */
export function traces(d: Deal, paid: readonly Paid[]): Trace[] {
  const first = Math.min(...paid.map((p) => p.time));
  const { histories } = suspects(d, paid);
  return d.people.flatMap((who, i) => {
    const still = d.still[i]!.filter((x) => x.time <= first);
    if (still.length === 0) return [];
    return [{ who, could: histories.filter((h) => h.includes(who)).length / histories.length, wait: first - still.at(-1)!.time, left: sum(still.map((x) => x.amount)) }];
  });
}

/** One way to suspect people. More points, more suspicious. */
export type Rule = (t: Trace) => number;
/** Most people pay soon after they put money in, so the newest money is the most suspicious. How much more, the known waits say, if there are any: each speaks for waits up to about three times as long or as short. */
export const byClock = (known: readonly number[]): Rule => ({ could, wait }) => {
  const minutes = (s: number) => Math.max(1, s / 60);
  const usual = known.length ? sum(known.map((k) => Math.exp(-(Math.log(minutes(wait) / minutes(k)) ** 2) / 2))) : 1;
  return (could * usual) / minutes(wait);
};
/** A small payment comes out of little money sooner than out of much. This takes any part of it to be equally likely. */
export const bySize: Rule = ({ could, left }) => could / left;

export type Way = "time" | "amount" | "both";
type Lists = Record<Way, Rule>;
export const lists = (known: readonly number[]): Lists => {
  const time = byClock(known);
  return { amount: bySize, time, both: (t) => time(t) / t.left };
};
export interface Place {
  /** On the list where our user stands highest. 1 is the first suspect. */
  place: number;
  /** What that list goes by. When it is the amount, no waiting helps. */
  by: Way;
}
/** Where `me` would stand among these others so many seconds later. Whoever looks just as suspicious does not hide anybody. */
export function stand(others: readonly Trace[], me: Trace, by: Lists, later = 0): Place {
  const then = (t: Trace) => ({ ...t, wait: t.wait + later });
  const places = (Object.keys(by) as Way[]).map((way) => {
    const mine = by[way](then(me));
    return { by: way, place: 1 + others.filter((t) => by[way](then(t)) > mine).length };
  });
  return places.reduce((a, b) => (b.place < a.place ? b : a));
}

/** Steps in which the app looks ahead. */
const STEP = DAY / 2;
const WEEK = 7 * DAY;
/** More refills in a row than this are not counted. */
export const MOST = 6;

/** How well a refill of one size would hide, and when it should be good enough. */
export interface Count extends Crowd, Place {
  /**
   * Seconds. Null when it is good enough already. Infinity when waiting does not
   * help: it is the amount that gives it away, or there was a first refill, which
   * nobody who comes in later could have sent.
   */
  enough: number | null;
  /**
   * How many refills of this size in a row, one a week and this one included, would
   * each still hide. 0 when this one does not. It stops at `MOST` and where the money
   * ends. What others will do by then nobody knows, so it is a guess.
   */
  lasts: number;
}
interface Asked extends Omit<Parameters<typeof crowd>[1], "paid"> {
  /** The refills this small wallet has had. */
  paid: readonly Paid[];
  deposits: readonly PublicDeposit[];
  asset: string;
  /** USDT for one share, with 18 decimals. */
  rate: bigint;
  now: number;
  /** All that this account has put in, in shares, for as long as the public record may not show it. */
  put?: bigint;
  /** What it has in the pool now. Without it, all that was put in and not paid to this small wallet. */
  has?: readonly { shares: bigint }[];
}
/** The same for a refill of each size that would be made now, on top of the ones before. */
export function counts(d: Deal, { deposits, asset, rate, now, put = 0n, has, ...o }: Asked): Record<Refill, Count> {
  const by = lists(d.waits);
  const isMe = (t: Trace) => t.who.some((w) => same(w, o.me));
  /** Everybody else and we ourselves, after these payments. */
  const both = (paid: readonly Paid[]) => {
    const all = traces(d, paid);
    const known = all.find(isMe);
    const first = paid[0]!.time;
    const waited = Math.min(known?.wait ?? Infinity, o.since && o.since <= first ? first - o.since : Infinity);
    const me = { who: [o.me], could: known?.could ?? 1, wait: Number.isFinite(waited) ? waited : 0, left: known?.left ?? Number(put) / 1e18 };
    return { others: all.filter((t) => !isMe(t)), me };
  };
  const count = (usdt: Refill): Count => {
    const shares = (parseEther(String(usdt)) * 10n ** 18n) / rate + FEE_SHARES;
    const next = (n: number) => [...o.paid, ...Array.from({ length: n }, (_, i) => ({ time: now + i * WEEK, shares }))];
    const paid = next(1);
    const { others, me } = both(paid);
    const place = stand(others, me, by);
    const notes = has?.map((n) => Number(n.shares) / 1e18) ?? [me.left - sum(o.paid.map((p) => Number(p.shares) / 1e18))];
    const most = Math.min(MOST, sum(notes.map((n) => Math.max(0, Math.floor((n - Number(LEFT_IN) / 1e18) / (Number(shares) / 1e18))))));
    const hides = (n: number) => {
      const then = both(next(n));
      return stand(then.others, then.me, by).place >= FAR;
    };
    let lasts = place.place >= FAR ? Math.min(1, most) : 0;
    while (lasts > 0 && lasts < most && hides(lasts + 1)) lasts++;
    const found = { ...crowd(d, { ...o, paid }), ...place, lasts };
    if (found.place >= FAR || o.paid.length > 0) return { ...found, enough: found.place >= FAR ? null : Infinity };
    // Who may come in next: the same people as in the last month, once more.
    const lately = deposits.filter((x) => same(x.asset, asset) && !x.takenBack && !same(x.from, o.me) && x.shares >= shares && x.time > now - MONTH);
    const coming = [...new Map([...lately].sort((a, b) => b.time - a.time).map((x) => [x.from.toLowerCase(), { who: [], could: 1, wait: now - MONTH - x.time, left: Number(x.shares) / 1e18 }])).values()];
    for (let later = STEP; later <= MONTH; later += STEP) {
      if (stand([...others, ...coming.filter((t) => t.wait + later >= 0)], me, by, later).place >= FAR) return { ...found, enough: now + later };
    }
    return { ...found, enough: Infinity };
  };
  return Object.fromEntries(REFILLS.map((r) => [r, count(r)])) as Record<Refill, Count>;
}
