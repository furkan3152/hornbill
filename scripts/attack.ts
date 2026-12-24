/**
 * We attack our own users. Somebody who reads the pool's whole public record asks
 * which wallet put in the money that refilled a small wallet. How often is the first
 * guess right?
 *
 *   npm run attack                                 on the pool's record of this moment
 *   npm run attack -- test/fixtures/record.json    on the one of 23 December 2026, for the numbers in docs/attack.md
 *
 * Nobody has refilled with real money yet, so the users are made up. The people around
 * them are the real ones of the pool's public record. It takes about ten minutes and
 * prints totals, never an address. The same record gives the same numbers.
 */
import { readFile } from "node:fs/promises";
import { type Address, createPublicClient, http, parseEther } from "viem";
import { bsc } from "viem/chains";
import { FEE_SHARES, LEAST_IN, LEFT_IN, MOST_IN, PP_USDT, REFILLS, type Refill } from "../src/core/config.ts";
import { type Crowd, type Deal, type Match, type Paid, TOO_FEW, counts, crowd, deal, matches, suspects } from "../src/core/crowd.ts";
import { type PublicDeposit, type PublicRecord, type PublicSpend, fetchPublicRecord, parsePublicRecord } from "../src/core/record.ts";

const [HOUR, DAY] = [3_600, 86_400];
/** The made-up people refill in the last month of the record. */
const MONTH = 30 * DAY;
/** How long they wait, in days, give or take a quarter. */
const WAITS = [1 / 24, 1, 3, 5, 7, 14] as const;
/** What they had put in, in USDT. */
const PUT_IN = [50, 100, 150, 200, 250] as const;
/** USDT for one share of the pool in December 2026. */
const RATE = 1.0061;
const shares = (usdt: number) => parseEther((usdt / RATE).toFixed(6));
const refill = (usdt: number, time: number): Paid => ({ time, shares: shares(usdt) + FEE_SHARES });
const ME = "somebody made up";
const deposit = (usdt: number, time: number): PublicDeposit => ({ from: ME, asset: PP_USDT, shares: shares(usdt), time, commitment: ME, takenBack: false });

const sum = (l: readonly number[]) => l.reduce((a, b) => a + b, 0);
const mean = (l: readonly number[]) => sum(l) / l.length;
/** Rolls the same numbers every time. */
const dice = (seed: number) => () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;

/** What the record tells about one person at the moment of a payment. */
export interface Trace {
  who: readonly string[];
  /** The share of the histories dealt in crowd.ts in which this person still had enough. */
  could: number;
  /** Seconds since the last deposit, and the shares put in. What visibly left again does not count. */
  wait: number;
  left: number;
  /** Never put in less or more than Hornbill allows. */
  ours: boolean;
}
/** Everybody who had money in the pool before the first of these payments. What came in later says nothing. */
export function traces(d: Deal, paid: readonly Paid[]): Trace[] {
  const first = Math.min(...paid.map((p) => p.time));
  const { histories } = suspects(d, paid);
  return d.people.flatMap((who, i) => {
    const could = histories.filter((h) => h.includes(who)).length / histories.length;
    const still = d.still[i]!.filter((x) => x.time <= first);
    if (still.length === 0) return [];
    const ours = d.into[i]!.every((x) => x.time > first || (x.amount > LEAST_IN / RATE - 0.01 && x.amount < MOST_IN / RATE + 0.01));
    return [{ who, could, wait: first - still.at(-1)!.time, left: sum(still.map((x) => x.amount)), ours }];
  });
}

/** One way to suspect people. More points, more suspicious. */
export type Rule = (t: Trace) => number;
/** How long people waited whose payments empty a deposit exactly, in seconds. */
export const waits = (known: readonly Match[]) => known.flatMap((m) => m.spends.map((s) => s.time - Math.max(...m.deposits.filter((d) => d.time <= s.time).map((d) => d.time))));
/** Most people pay soon after they put money in, so the newest money is the most suspicious. How much more, the known waits say: each speaks for waits up to about three times as long or as short. */
export const byClock = (known: readonly number[]): Rule => ({ could, wait }) => {
  const minutes = (s: number) => Math.max(1, s / 60);
  return (could * sum(known.map((k) => Math.exp(-(Math.log(minutes(wait) / minutes(k)) ** 2) / 2)))) / minutes(wait);
};
/** A small payment comes out of little money sooner than out of much. This takes any part of it to be equally likely. */
export const bySize: Rule = ({ could, left }) => could / left;
/** For somebody who has read these files: nobody who broke our limits, and last of all those whom the app told to wait. What it showed them then can be worked out today. */
const insider = (then: Deal, paid: readonly Paid[], poolShares: bigint): Rule => (t) => (t.ours ? bySize(t) * (crowd(then, { paid, me: t.who[0]!, poolShares }).after < TOO_FEW ? 1e-6 : 1) : 0);
/** For somebody who knows our limits and that everybody waits about so many days. */
const timed = (days: number): Rule => (t) => (t.ours ? bySize(t) * (Math.abs(t.wait / DAY / days - 1) < 0.26 ? 1 : 1e-6) : 0);

/** The suspects, the first one first, and in any order when they look just alike. Whoever could not have paid is none. */
export const rank = (l: readonly Trace[], rule: Rule, roll: () => number) =>
  l.map((t) => ({ t, points: rule(t), any: roll() })).filter((x) => x.points > 0).sort((a, b) => b.points - a.points || a.any - b.any).map((x) => x.t);
const place = (l: readonly Trace[], who: string) => l.findIndex((t) => t.who.includes(who)) + 1 || Infinity;

/** The pool holds other coins too. */
function onlyUsdt(r: PublicRecord): PublicRecord {
  const of = <T extends { asset: string }>(l: readonly T[]) => l.filter((x) => x.asset.toLowerCase() === PP_USDT.toLowerCase());
  return { ...r, deposits: of(r.deposits), spends: of(r.spends), ragequits: of(r.ragequits) };
}
const endOf = (r: PublicRecord) => Math.max(...[...r.deposits, ...r.spends, ...r.ragequits].map((x) => x.time));
/** The record as it was at that moment, and what the pool held. */
function until(r: PublicRecord, time: number) {
  const then = <T extends { time: number }>(l: readonly T[]) => l.filter((x) => x.time <= time);
  const all = (l: readonly { shares: bigint }[]) => l.reduce((s, x) => s + x.shares, 0n);
  const [ragequits, spends] = [then(r.ragequits), then(r.spends)];
  const back = new Set(ragequits.map((q) => q.commitment));
  const deposits = then(r.deposits).map((d) => ({ ...d, takenBack: back.has(d.commitment) }));
  return { deposits, spends, ragequits, held: all(deposits) - all(spends) - all(ragequits) };
}

/** More people like ours, for the day when more use the app. Each puts in such a sum some time in the month before, waits as long and takes 20 USDT a week, three times at most. */
function alikes(n: number, time: number, days: number, roll: () => number): Pick<PublicRecord, "deposits" | "spends"> {
  const [deposits, spends]: [PublicDeposit[], PublicSpend[]] = [[], []];
  for (let k = 0; k < n; k++) {
    const [at, usdt] = [Math.floor(time - roll() * MONTH), PUT_IN[Math.floor(roll() * PUT_IN.length)]!];
    const who = `${ME} as well, no. ${k}`;
    deposits.push({ ...deposit(usdt, at), from: who, commitment: who });
    const first = Math.floor(at + days * DAY * (0.75 + roll() / 2));
    for (let i = 0; i < 3 && first + 7 * i * DAY < time && 20 * (i + 1) < usdt; i++) spends.push({ ...refill(20, first + 7 * i * DAY), asset: PP_USDT, outputs: [], nullifiers: [], hash: "0x" });
  }
  return { deposits, spends };
}

type List = "clock" | "size" | "both" | "insider" | "timed";
/** One refill of a made-up person, and where that person stands on each of the attacker's lists, from 1. */
export interface Case extends Record<List, number> {
  /** Which five days of the month it falls into. */
  part: number;
  days: number;
  putIn: number;
  usdt: Refill;
  /** Who else is left, and how many of the likely ones put in amounts like ours. */
  others: Crowd;
  alike: number;
  /** The number the app showed at that moment. Not asked for those who did not even wait a day. */
  shown: number;
  /** Whether everyone would see who paid, had this person taken out everything at once. */
  named: boolean;
}
interface Options {
  people?: number;
  days?: readonly number[];
  /** How many more people like ours use the app. */
  more?: number;
  seed?: number;
  say?: (line: string) => void;
}
export async function attack(record: PublicRecord, { people = 60, days = WAITS, more = 0, seed = 2_026, say = () => {} }: Options = {}): Promise<Case[]> {
  const [roll, any, apart, end] = [dice(seed), dice(7 * seed), dice(11 * seed), endOf(record)];
  // Only other people's cases, so that nothing is learned from the answer.
  const clock = byClock(waits(matches(record.deposits, record.spends, PP_USDT)));
  const cases: Case[] = [];
  for (let i = 0; i < people; i++) {
    const time = Math.floor(end - MONTH + ((i + roll()) / people) * MONTH);
    const putIn = PUT_IN[i % PUT_IN.length]!;
    for (const wait of days) {
      const mine = deposit(putIn, Math.floor(time - wait * DAY * (0.75 + roll() / 2)));
      const like = alikes(more, time, wait, any);
      const full = { ...record, deposits: [...like.deposits, ...record.deposits], spends: [...like.spends, ...record.spends] };
      const then = until(full, time);
      const poolShares = then.held + mine.shares;
      // The attacker looks today, and what others did after the refill helps too.
      const deposits = [mine, ...full.deposits];
      // The refill is the question, so it is dealt to nobody. One deal answers for every size.
      const d = await deal({ ...full, deposits, asset: PP_USDT, own: [] });
      const past = { deposits: [mine, ...then.deposits], asset: PP_USDT };
      const before = wait < 1 ? null : await deal({ ...then, ...past, own: [] });
      const app = before && counts(before, { ...past, rate: parseEther(String(RATE)), now: time, paid: [], me: ME, poolShares });
      const whole = { asset: PP_USDT, shares: mine.shares, time, outputs: [] };
      const named = matches(deposits, [...full.spends, whole], PP_USDT).some((m) => m.deposits.includes(mine) && m.spends.includes(whole));
      for (const usdt of REFILLS) {
        const paid = [refill(usdt, time)];
        if (paid[0]!.shares + LEFT_IN > mine.shares) continue;
        const l = traces(d, paid);
        const at = (rule: Rule, roll = any) => place(rank(l, rule, roll), ME);
        const shown = app?.[usdt].after ?? NaN;
        cases.push({
          part: Math.floor((time - end + MONTH) / (5 * DAY)), days: wait, putIn, usdt, named, shown,
          clock: at(clock), size: at(bySize), both: at((t) => clock(t) / t.left),
          insider: before && shown >= TOO_FEW ? at(insider(before, paid, poolShares)) : NaN,
          timed: at(timed(wait), apart),
          others: crowd(d, { paid, me: ME, poolShares }),
          alike: sum(l.filter((t) => t.ours && !t.who.includes(ME)).map((t) => t.could)),
        });
      }
    }
    if ((i + 1) % 10 === 0) say(`${i + 1} of ${people} people`);
  }
  return cases;
}

/** One small wallet gets 20 USDT a week, the first about five days after the deposit. After each refill the attacker looks at all of them. */
async function weekly(record: PublicRecord, { people = 30, seed = 2_026 }: Options = {}) {
  const [roll, any, end] = [dice(seed), dice(7 * seed), endOf(record)];
  const clock = byClock(waits(matches(record.deposits, record.spends, PP_USDT)));
  const rows: { refills: number; clock: number; size: number; others: Crowd }[] = [];
  for (let i = 0; i < people; i++) {
    const first = Math.floor(end - 21 * DAY - MONTH + ((i + roll()) / people) * MONTH);
    const mine = deposit(PUT_IN[1 + (i % 4)]!, Math.floor(first - 5 * DAY * (0.75 + roll() / 2)));
    const d = await deal({ ...record, deposits: [mine, ...record.deposits], asset: PP_USDT, own: [] });
    for (const refills of [1, 2, 3, 4]) {
      const paid = Array.from({ length: refills }, (_, k) => refill(20, first + 7 * k * DAY));
      const l = traces(d, paid);
      rows.push({ refills, clock: place(rank(l, clock, any), ME), size: place(rank(l, bySize, any), ME), others: crowd(d, { paid, me: ME, poolShares: until(record, paid.at(-1)!.time).held + mine.shares }) });
    }
  }
  return rows;
}

/** The clock on real payments whose sender everyone can see, as if nobody had noticed. Each case is left out of what it is judged by. */
async function onRealOnes(record: PublicRecord, known: readonly Match[], any = dice(1)) {
  const places: { clock: number }[] = [];
  for (const m of known) {
    const l = traces(await deal({ ...record, asset: PP_USDT, own: m.spends }), m.spends);
    places.push({ clock: place(rank(l, byClock(waits(known.filter((x) => x !== m))), any), m.deposits[0]!.from) });
  }
  return places;
}

const percent = (x: number) => (Number.isNaN(x) ? "none" : `${Math.round(100 * x)}%`);
const often = <T>(l: readonly T[], hit: (x: T) => boolean) => mean(l.map((x) => Number(hit(x))));
/** How often the right one comes first on this list, and how often among the first three. */
const right = <K extends string>(l: readonly Record<K, number>[], list: K) => [1, 3].map((k) => percent(often(l, (c) => c[list] <= k))).join(" / ");
const left = (l: readonly { others: Crowd }[]) => (["after", "likely", "most"] as const).map((k) => mean(l.map((c) => c.others[k])).toFixed(1));
const PARTS = [0, 1, 2, 3, 4, 5];
/** One standard error. People who refill in the same days meet the same crowd, so they are no separate draws. What counts is how far each stretch of five days is off as a whole. */
function off(l: readonly Case[], hit: (c: Case) => boolean) {
  const share = often(l, hit);
  const parts = PARTS.map((p) => sum(l.filter((c) => c.part === p).map((c) => Number(hit(c)) - share)));
  return (Math.hypot(...parts) / l.length) * Math.sqrt(parts.length / (parts.length - 1));
}
/** The largest of these errors, for the first suspect and for the first three. */
const chance = (groups: readonly (readonly Case[])[], list: List) => [1, 3].map((k) => percent(Math.max(...groups.map((l) => off(l, (c) => c[list] <= k))))).join(" / ");
function table(title: string, head: string[], rows: string[][]) {
  const wide = head.map((h, i) => Math.max(...[h, ...rows.map((r) => r[i]!)].map((x) => x.length)));
  console.log(`\n${title}`);
  for (const r of [head, ...rows]) console.log(`  ${r.map((x, i) => (i ? x.padStart(wide[i]!) : x.padEnd(wide[i]!))).join("   ")}`);
}

async function report(record: PublicRecord) {
  const [end, times] = [endOf(record), record.deposits.map((d) => d.time)];
  const known = matches(record.deposits, record.spends, PP_USDT);
  const within = (s: number) => known.filter((m) => Math.max(...m.spends.map((x) => x.time)) - Math.max(...m.deposits.map((x) => x.time)) <= s).length;
  console.log(`The pool's public record of USDT, up to ${new Date(end * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC

What it gives away, without any Hornbill user
  ${record.deposits.length} deposits by ${new Set(record.deposits.map((d) => d.from)).size} wallets in ${Math.round((Math.max(...times) - Math.min(...times)) / DAY)} days, ${record.spends.length} payments out, ${Math.round(Number(until(record, end).held) / 1e18)} shares inside
  ${known.length} times payments emptied deposits exactly, so everyone sees whose they were (${sum(known.map((m) => m.deposits.length))} deposits, ${sum(known.map((m) => m.spends.length))} payments)
  ${within(HOUR)} of them within an hour, ${within(6 * HOUR)} within 6 hours, ${within(DAY)} within a day, ${within(3 * DAY)} within 3 days, ${within(7 * DAY)} within a week`);
  console.log(`  the clock on these ${known.length}, as if nobody had noticed: ${right(await onRealOnes(record, known), "clock")}

In every pair of numbers: the first suspect is the right one / the right one is among the first three.
Left over: others who came in later and could have paid, about all who could, at most.

Made-up people refill in the last 30 days`);
  const all = await attack(record, { say: (line) => console.log(`  ${line}`) });
  const name = (days: number) => (days < 1 ? "1 hour" : `${days} day${days > 1 ? "s" : ""}`);
  for (const usdt of REFILLS) {
    const of = (days: number) => all.filter((c) => c.usdt === usdt && c.days === days);
    table(`One refill of ${usdt} USDT, ${of(1).length} people`, ["waited about", "by the clock", "by the size", "by both", "later", "likely", "at most"],
      WAITS.map((days) => [name(days), right(of(days), "clock"), right(of(days), "size"), right(of(days), "both"), ...left(of(days))]));
  }

  const l = all.filter((c) => c.usdt === 20);
  const waited = WAITS.map((days) => l.filter((c) => c.days === days));
  console.log(`\nFor 20 USDT, one standard error is up to ${chance(waited, "clock")} by the clock, ${chance(waited, "size")} by the size and ${chance(waited, "both")} by both.`);
  table("20 USDT out of a deposit of", ["", "by the size"], PUT_IN.map((x) => [`${x} USDT`, right(l.filter((c) => c.putIn === x), "size")]));
  table(`20 USDT, and others who could have paid and always put in ${LEAST_IN} to ${MOST_IN} USDT`, ["five days from", "by the size", "such others"],
    PARTS.map((p) => l.filter((c) => c.part === p)).map((some, p) => [new Date((end - MONTH + 5 * p * DAY) * 1000).toISOString().slice(0, 10), right(some, "size"), mean(some.map((c) => c.alike)).toFixed(1)]));
  console.log(`  on average ${mean(l.map((c) => c.alike)).toFixed(1)}, and nobody at all in ${percent(often(l, (c) => c.alike < 0.5))} of the cases`);
  table("What the app showed for 20 USDT", ["waited about", "on average", `${TOO_FEW} or more`],
    waited.slice(1).map((some, i) => [name(WAITS[i + 1]!), mean(some.map((c) => c.shown)).toFixed(1), percent(often(some, (c) => c.shown >= TOO_FEW))]));
  const enough = REFILLS.map((usdt) => all.filter((c) => c.usdt === usdt && c.shown >= TOO_FEW));
  table(`Refills at a moment when the app showed ${TOO_FEW} or more`, ["refill", "cases", "by the clock", "by the size", "knows our rules"],
    enough.map((some, i) => [`${REFILLS[i]} USDT`, `${some.length}`, right(some, "clock"), right(some, "size"), right(some, "insider")]));
  console.log(`  one standard error is up to ${chance(enough, "clock")} by the clock, ${chance(enough, "size")} by the size, ${chance(enough, "insider")} for somebody who knows our rules`);

  const several = await weekly(record);
  table("20 USDT a week, 30 people, the first refill about 5 days after the deposit and 21 to 51 days before the end", ["refills", "by the clock", "by the size", "later", "likely", "at most"],
    [1, 2, 3, 4].map((n) => several.filter((r) => r.refills === n)).map((some, i) => [`${i + 1}`, right(some, "clock"), right(some, "size"), ...left(some)]));
  const crowded = [{ more: 0, all: l.filter((c) => c.days === 7) }];
  for (const more of [5, 10, 25, 50]) crowded.push({ more, all: (await attack(record, { days: [7], more })).filter((c) => c.usdt === 20) });
  table("A simulation: 20 USDT after about 7 days, if more people had used the app like ours in the month before", ["more people", "by the size", "knows how long they wait", `app shows ${TOO_FEW} or more`, "such others"],
    crowded.map(({ more, all }) => [`${more}`, right(all, "size"), right(all, "timed"), percent(often(all, (c) => c.shown >= TOO_FEW)), mean(all.map((c) => c.alike)).toFixed(1)]));
  console.log(`  one standard error is up to ${chance(crowded.map((c) => c.all), "size")} by the size and ${chance(crowded.map((c) => c.all), "timed")} for somebody who knows how long they wait`);
  console.log(`\nTaking out everything instead: everyone sees who it was in ${percent(often(all, (c) => c.named))} of the cases, however long they waited.`);
}

if (process.argv[1]?.endsWith("attack.ts")) {
  const file = process.argv[2];
  const record = onlyUsdt(file ? parsePublicRecord(JSON.parse(await readFile(file, "utf8"))) : await fetchPublicRecord());
  if (!file) {
    // A refill wallet that was filled once has sent four transactions: two to register with the pool, one to allow the USDT and one to deposit it. The file has stand-ins for the wallets, so only the live record can say how many others have sent so few.
    const chain = createPublicClient({ chain: bsc, transport: http("https://bsc-dataseed.bnbchain.org", { batch: { batchSize: 20 } }) });
    const sent = await Promise.all([...new Set(record.deposits.map((d) => d.from as Address))].map((address) => chain.getTransactionCount({ address })));
    console.log(`Of ${sent.length} wallets ${sent.filter((n) => n === 4).length} have sent exactly four transactions, as a refill wallet has, ${sent.filter((n) => n < 4).length} fewer and ${sent.filter((n) => n > 10).length} more than ten.\n`);
  }
  await report(record);
}
