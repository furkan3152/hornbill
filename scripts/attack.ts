/**
 * We attack our own users. Somebody who reads the pool's whole public record asks
 * which wallet put in the money that refilled a small wallet. How often is the first
 * guess right?
 *
 *   npm run attack                                 on the pool's record of this moment
 *   npm run attack -- test/fixtures/record.json    on the one of 23 December 2026, for the numbers in docs/attack.md
 *
 * Overcoat has no users yet, so these are made up. The people around
 * them are the real ones of the pool's public record. It takes some minutes, uses every
 * core and prints totals, never an address. The same record gives the same numbers.
 */
import { readFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { Worker, parentPort, workerData } from "node:worker_threads";
import { type Address, createPublicClient, http, parseEther } from "viem";
import { bsc } from "viem/chains";
import { FAR, FEE_SHARES, LEAST_IN, LEFT_IN, MOST_IN, PP_USDT, REFILLS, type Refill } from "../src/core/config.ts";
import { type Crowd, type Deal, type Match, type Paid, crowd, deal, dice, matches } from "../src/core/crowd.ts";
import { type Count, MOST, type Rule, type Trace, byClock, bySize, count, lists, stand, traces } from "../src/core/guess.ts";
import { LIVE, type PublicDeposit, type PublicRecord, type PublicSpend, fetchPublicRecord, parsePublicRecord } from "../src/core/record.ts";

export const DAY = 86_400;
const HOUR = 3_600;
/** The made-up people refill in the last month of the record. */
const MONTH = 30 * DAY;
export const PEOPLE = 60;
/** How long they wait, in days, give or take a quarter. */
const WAITS = [1 / 24, 1, 3, 5, 7, 14] as const;
/** What they had put in, in USDT. */
export const PUT_IN = [50, 100, 250, 500, 1000] as const;
/** What our first version went by: at most so much, no smaller refill, and so many who came in after you. */
const FIRST = { most: 250, refill: 10, after: 5 } as const;
/** USDT for one share of the pool in December 2026. */
export const RATE = 1.0061;
const shares = (usdt: number) => parseEther((usdt / RATE).toFixed(6));
export const refill = (usdt: number, time: number): Paid => ({ time, shares: shares(usdt) + FEE_SHARES });
export const ME = "somebody made up";
export const deposit = (usdt: number, time: number): PublicDeposit => ({ from: ME, asset: PP_USDT, shares: shares(usdt), time, commitment: ME, takenBack: false });

const sum = (l: readonly number[]) => l.reduce((a, b) => a + b, 0);
const mean = (l: readonly number[]) => sum(l) / l.length;
const itsMe = (t: Trace) => t.who.includes(ME);

/** Somebody who never put in less or more than the app allows, as far as anybody can tell at that moment. */
export const like = (d: Deal, time: number) => (t: Trace) => d.into[d.people.indexOf(t.who)]!.every((x) => x.time > time || (x.amount > LEAST_IN / RATE - 0.01 && x.amount < MOST_IN / RATE + 0.01));
/** Whom the app had told by then that it is enough. Anybody can work that out today. */
export function toldToGo(then: Deal, paid: readonly Paid[]) {
  const all = traces(then, paid);
  return new Set(all.filter((t) => stand(all.filter((x) => x !== t), t, lists(then.waits)).place >= FAR).flatMap((t) => t.who));
}

/** The suspects, the first one first, and in any order when they look just alike. Whoever could not have paid is none. */
export const rank = (l: readonly Trace[], rule: Rule, roll: () => number) =>
  l.map((t) => ({ t, points: rule(t), any: roll() })).filter((x) => x.points > 0).sort((a, b) => b.points - a.points || a.any - b.any).map((x) => x.t);
export const place = (l: readonly Trace[], who: string) => l.findIndex((t) => t.who.includes(who)) + 1 || Infinity;

/** The pool holds other coins too. */
export function onlyUsdt(r: PublicRecord): PublicRecord {
  const of = <T extends { asset: string }>(l: readonly T[]) => l.filter((x) => x.asset.toLowerCase() === PP_USDT.toLowerCase());
  return { ...r, deposits: of(r.deposits), spends: of(r.spends), ragequits: of(r.ragequits) };
}
export const endOf = (r: PublicRecord) => Math.max(...[...r.deposits, ...r.spends, ...r.ragequits].map((x) => x.time));
/** The record as it was at that moment, and what the pool held. */
export function until(r: PublicRecord, time: number) {
  const then = <T extends { time: number }>(l: readonly T[]) => l.filter((x) => x.time <= time);
  const all = (l: readonly { shares: bigint }[]) => l.reduce((s, x) => s + x.shares, 0n);
  const [ragequits, spends] = [then(r.ragequits), then(r.spends)];
  const back = new Set(ragequits.map((q) => q.commitment));
  const deposits = then(r.deposits).map((d) => ({ ...d, takenBack: back.has(d.commitment) }));
  return { deposits, spends, ragequits, held: all(deposits) - all(spends) - all(ragequits) };
}

/** One person puts in one sum, waits and refills a small wallet once. */
export interface Plan {
  /** 0 to 59. Each refills at a moment of their own, whatever they put in and however long they waited. */
  person: number;
  days: number;
  putIn: number;
  /** How many more people like ours use the app. */
  more?: number;
}
export const roller = (...of: number[]) => dice(of.reduce((a, b) => a * 1_009 + Math.ceil(b), 7));
/** More people like ours, for the day when more use the app. Each puts in such a sum some time in the month before, waits as long and takes 20 USDT a week, three times at most. `spends`: a list for each of them. */
export function alikes(n: number, time: number, days: number, roll: () => number): { deposits: PublicDeposit[]; spends: PublicSpend[][] } {
  const [deposits, spends]: [PublicDeposit[], PublicSpend[][]] = [[], []];
  for (let k = 0; k < n; k++) {
    const [at, usdt] = [Math.floor(time - roll() * MONTH), PUT_IN[Math.floor(roll() * PUT_IN.length)]!];
    const who = `${ME} as well, no. ${k}`;
    deposits.push({ ...deposit(usdt, at), from: who, commitment: who });
    const first = Math.floor(at + days * DAY * (0.75 + roll() / 2));
    const theirs: PublicSpend[] = [];
    for (let i = 0; i < 3 && first + 7 * i * DAY < time && 20 * (i + 1) < usdt; i++) theirs.push({ ...refill(20, first + 7 * i * DAY), asset: PP_USDT, outputs: [], nullifiers: [], hash: "0x" });
    spends.push(theirs);
  }
  return { deposits, spends };
}

type List = "clock" | "size" | "both" | "rules" | "look" | "waited" | "opened";
/** One refill of a made-up person, and where that person stands on each of the attacker's lists, from 1. */
export interface Case extends Plan, Record<List, number> {
  /** Which five days of the month it falls into. */
  part: number;
  usdt: Refill;
  /** The place that the app showed at that moment, and how many it said had come in later. */
  shown: number;
  after: number;
  /** How many others could have paid and always stayed within our limits. */
  alike: number;
  /** Whether everyone would see who paid, had this person taken out everything at once. */
  named: boolean;
}
/** The moment of the refill, and the deposit before it. `end`: the last day on which one of them refills. */
export function lived({ person, days, putIn }: Plan, end: number) {
  const time = Math.floor(end - MONTH + ((person + roller(person)()) / PEOPLE) * MONTH);
  return { time, mine: deposit(putIn, Math.floor(time - days * DAY * (0.75 + roller(person, 10 * days)() / 2))) };
}
/** For somebody who has read these files: crosses out whoever broke our limits, and puts those last whom the app told to wait. */
export function knowing(now: Deal, before: Deal, paid: readonly Paid[]): Rule {
  const [go, ours, { both }] = [toldToGo(before, paid), like(now, paid[0]!.time), lists(now.waits)];
  return (t) => (ours(t) ? both(t) * (t.who.some((w) => go.has(w)) ? 1 : 1e-6) : 0);
}
/** For somebody who knows our limits and that everybody waits about so many days. */
export function patient(d: Deal, time: number, days: number): Rule {
  const ours = like(d, time);
  return (t) => (ours(t) ? bySize(t) * (Math.abs(t.wait / DAY / days - 1) < 0.26 ? 1 : 1e-6) : 0);
}
/** `look`: the wallets that have sent as many transactions as a refill wallet, if that is known. */
export async function attack(record: PublicRecord, plan: Plan, look?: ReadonlySet<string>): Promise<Case[]> {
  const { person, days, more = 0 } = plan;
  const end = endOf(record);
  const { time, mine } = lived(plan, end);
  const crowded = alikes(more, time, days, roller(person, more, 3));
  const full = { ...record, deposits: [mine, ...crowded.deposits, ...record.deposits], spends: [...crowded.spends.flat(), ...record.spends] };
  const then = until(full, time);
  // The refill is the question, so it is dealt to nobody. One deal answers for every size.
  // The attacker looks today, and what others did after the refill helps too.
  const [d, before] = [await deal({ ...full, asset: PP_USDT, own: [] }), await deal({ ...then, asset: PP_USDT, own: [] })];
  const whole = { asset: PP_USDT, shares: mine.shares, time, outputs: [] };
  const named = matches(full.deposits, [...full.spends, whole], PP_USDT).some((m) => m.deposits.includes(mine) && m.spends.includes(whole));
  const any = roller(person, 5);
  return REFILLS.flatMap((usdt): Case[] => {
    const paid = [refill(usdt, time)];
    if (paid[0]!.shares + LEFT_IN > mine.shares) return [];
    const [l, seen] = [traces(d, paid), traces(before, paid)];
    const { time: clock, both } = lists(d.waits);
    const ours = like(d, time);
    const at = (rule: Rule) => place(rank(l, rule, any), ME);
    const rules = knowing(d, before, paid);
    return [{
      ...plan, part: Math.floor((time - end + MONTH) / (5 * DAY)), usdt, named,
      shown: stand(seen.filter((t) => !itsMe(t)), seen.find(itsMe)!, lists(before.waits)).place,
      after: crowd(before, { paid, me: ME, poolShares: then.held }).after,
      clock: at(clock), size: at(bySize), both: at(both),
      rules: at(rules),
      // The same, and wallets that look like a refill wallet come before all others.
      look: look ? place(rank(l, (t) => rules(t) * (t.who.some((w) => w.startsWith(ME) || look.has(w)) ? 1 : 1e-12), roller(person, 8)), ME) : Infinity,
      waited: at(patient(d, time, days)),
      // For somebody who can open every account but the sealed ones one day, and crosses them out.
      opened: place(rank(l, (t) => (t.who.every((w) => w.startsWith(ME)) ? both(t) : 0), roller(person, 6)), ME),
      alike: sum(l.filter((t) => ours(t) && !itsMe(t)).map((t) => t.could)),
    }];
  });
}

/** What the app lets through after one or two weeks. */
export const letThrough = (l: readonly Case[]) => l.filter((c) => c.days >= 7 && c.shown >= FAR);

/** The same on every core. */
async function attackAll(record: PublicRecord, plans: readonly Plan[], look?: ReadonlySet<string>): Promise<Case[]> {
  const n = Math.min(availableParallelism(), plans.length);
  const parts = await Promise.all(Array.from({ length: n }, (_, k) => new Promise<Case[][]>((done, fail) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { record, look, plans: plans.filter((_, i) => i % n === k) } });
    worker.once("message", done).once("error", fail);
  })));
  return plans.flatMap((_, i) => parts[i % n]![Math.floor(i / n)]!);
}

/** One small wallet gets 20 USDT a week, the first about a week after the deposit. After each refill the attacker looks at all of them. */
async function weekly(record: PublicRecord, people = 30) {
  const end = endOf(record);
  const rows: { refills: number; clock: number; size: number; both: number; others: Crowd }[] = [];
  for (let i = 0; i < people; i++) {
    const [roll, any] = [roller(i, 1), roller(i, 2)];
    const first = Math.floor(end - 21 * DAY - MONTH + ((i + roll()) / people) * MONTH);
    const mine = deposit(PUT_IN[2 + (i % 3)]!, Math.floor(first - 7 * DAY * (0.75 + roll() / 2)));
    const d = await deal({ ...record, deposits: [mine, ...record.deposits], asset: PP_USDT, own: [] });
    for (const refills of [1, 2, 3, 4]) {
      const paid = Array.from({ length: refills }, (_, k) => refill(20, first + 7 * k * DAY));
      const [l, by] = [traces(d, paid), lists(d.waits)];
      const at = (rule: Rule) => place(rank(l, rule, any), ME);
      rows.push({ refills, clock: at(by.time), size: at(by.amount), both: at(by.both), others: crowd(d, { paid, me: ME, poolShares: until(record, paid.at(-1)!.time).held + mine.shares }) });
    }
  }
  return rows;
}

/** When somebody refills one small wallet: first on the day on which the app shows `from` or more, and then so many days after that. */
interface Rhythm {
  from: number;
  day: (refills: number) => number;
}
/** What came of it. */
interface Run {
  /** Days until the first refill. */
  waited: number;
  /** How many refills the app then said would pass, and how many did before it said stop. */
  promised: number;
  passed: number;
  /** The record ended before the app said stop. */
  open: boolean;
}
/** Looks at the app once a day, 30 days at most, and stops where it stops. `says`: what it says on a day, after refills on these days. `days`: how many the record still has. */
export async function inARow(says: (day: number, paid: readonly number[]) => Promise<Count>, { from, day }: Rhythm, days: number): Promise<Run | null> {
  for (let waited = 0; waited <= Math.min(30, days); waited++) {
    const { place, lasts } = await says(waited, []);
    if (place < from || lasts < 1) continue;
    const paid = [waited];
    while (paid.length < MOST) {
      const next = waited + day(paid.length);
      if (next > days) return { waited, promised: lasts, passed: paid.length, open: true };
      if ((await says(next, paid)).lasts < 1) break;
      paid.push(next);
    }
    return { waited, promised: lasts, passed: paid.length, open: false };
  }
  return null;
}
const WEEKLY = "one a week";
const RHYTHMS: Record<string, Rhythm> = {
  [WEEKLY]: { from: FAR, day: (n) => 7 * n },
  "one every two weeks": { from: FAR, day: (n) => 14 * n },
  "two a week, three days apart": { from: FAR, day: (n) => 7 * Math.floor(n / 2) + 3 * (n % 2) },
  "two at once, every week": { from: FAR, day: (n) => 7 * Math.floor(n / 2) },
  [`one a week, the first at ${FAR + 2} or more`]: { from: FAR + 2, day: (n) => 7 * n },
};
/** People put money in, each on another day, and refill by what the app says on the record as it was that day. */
async function rhythms(record: PublicRecord) {
  const end = endOf(record);
  // Ours are dealt none of the payments, so one deal a day answers for all of them. That is a little strict: the app itself lets some more through.
  const days = new Map<number, { d: Deal; held: bigint }>();
  const runs: { putIn: number; usdt: Refill; rhythm: string; run: Run | null }[] = [];
  /** For those whom the app told to wait on the first day: the day it named, the day it said go, and the last one looked at. */
  const waits: { named: number; go: number; last: number }[] = [];
  for (let person = 0; person < PEOPLE; person++) {
    const last = 20 + person;
    for (const putIn of PUT_IN.slice(1)) {
      const mine = deposit(putIn, Math.floor(end - (last + roller(person, 9)()) * DAY));
      const ask = async (usdt: Refill, day: number, on: readonly number[]) => {
        const at = (x: number) => end - (last - x) * DAY;
        const now = at(day);
        if (!days.has(now)) {
          const then = until(record, now);
          days.set(now, { d: await deal({ ...then, asset: PP_USDT, own: [] }), held: then.held });
        }
        const { d, held } = days.get(now)!;
        return count(d, usdt, { rate: parseEther(String(RATE)), now, paid: on.map((x) => refill(usdt, at(x))), me: ME, poolShares: held + mine.shares, since: mine.time, put: mine.shares });
      };
      for (const usdt of REFILLS) {
        if (refill(usdt, 0).shares + LEFT_IN > mine.shares) continue;
        const seen = new Map<string, Promise<Count>>();
        const says = (day: number, on: readonly number[]) => {
          const key = [day, ...on].join();
          if (!seen.has(key)) seen.set(key, ask(usdt, day, on));
          return seen.get(key)!;
        };
        const theirs = [];
        for (const [rhythm, how] of Object.entries(RHYTHMS)) theirs.push({ putIn, usdt, rhythm, run: await inARow(says, how, last) });
        runs.push(...theirs);
        const { enough } = await says(0, []);
        if (enough) waits.push({ named: Math.ceil((enough - end) / DAY) + last, go: theirs[0]!.run?.waited ?? Infinity, last: Math.min(30, last) });
      }
    }
  }
  return { runs, waits };
}

/** The clock on real payments whose sender everyone can see, as if nobody had noticed. Each case is left out of what it is judged by. */
async function onRealOnes(record: PublicRecord, known: readonly Match[], any = dice(1)) {
  const places: { clock: number }[] = [];
  for (const m of known) {
    const d = await deal({ ...record, asset: PP_USDT, own: m.spends });
    places.push({ clock: place(rank(traces(d, m.spends), byClock(d.waits), any), m.deposits[0]!.from) });
  }
  return places;
}

const percent = (x: number) => (Number.isNaN(x) ? "none" : `${Math.round(100 * x)}%`);
const often = <T>(l: readonly T[], hit: (x: T) => boolean) => mean(l.map((x) => Number(hit(x))));
/** How often the right one comes first on this list, and how often among the first three. */
const right = <K extends string>(l: readonly Record<K, number>[], list: K) => [1, 3].map((k) => percent(often(l, (c) => c[list] <= k))).join(" / ");
const PARTS = [0, 1, 2, 3, 4, 5];
/** One standard error. People who refill in the same days meet the same crowd, so they are no separate draws. What counts is how far each stretch of five days is off as a whole. */
function off(l: readonly Case[], hit: (c: Case) => boolean) {
  const share = often(l, hit);
  const parts = PARTS.map((p) => sum(l.filter((c) => c.part === p).map((c) => Number(hit(c)) - share)));
  return (Math.hypot(...parts) / l.length) * Math.sqrt(parts.length / (parts.length - 1));
}
/** The largest of these errors, for the first suspect and for the first three. */
const chance = (groups: readonly (readonly Case[])[], list: List) => [1, 3].map((k) => percent(Math.max(...groups.filter((l) => l.length).map((l) => off(l, (c) => c[list] <= k))))).join(" / ");
function table(title: string, head: string[], rows: string[][]) {
  const wide = head.map((h, i) => Math.max(...[h, ...rows.map((r) => r[i]!)].map((x) => x.length)));
  console.log(`\n${title}`);
  for (const r of [head, ...rows]) console.log(`  ${r.map((x, i) => (i ? x.padStart(wide[i]!) : x.padEnd(wide[i]!))).join("   ")}`);
}

/** `look`: see `attack`. Only the live record can tell. */
async function report(record: PublicRecord, look?: ReadonlySet<string>) {
  const [end, times] = [endOf(record), record.deposits.map((d) => d.time)];
  const known = matches(record.deposits, record.spends, PP_USDT);
  const within = (s: number) => known.filter((m) => Math.max(...m.spends.map((x) => x.time)) - Math.max(...m.deposits.map((x) => x.time)) <= s).length;
  console.log(`The pool's public record of USDT, up to ${new Date(end * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC

What it gives away, without any user of ours
  ${record.deposits.length} deposits by ${new Set(record.deposits.map((d) => d.from)).size} wallets in ${Math.round((Math.max(...times) - Math.min(...times)) / DAY)} days, ${record.spends.length} payments out, ${Math.round(Number(until(record, end).held) / 1e18)} shares inside
  ${known.length} times payments emptied deposits exactly, so everyone sees whose they were (${sum(known.map((m) => m.deposits.length))} deposits, ${sum(known.map((m) => m.spends.length))} payments)
  ${within(HOUR)} of them within an hour, ${within(6 * HOUR)} within 6 hours, ${within(DAY)} within a day, ${within(3 * DAY)} within 3 days, ${within(7 * DAY)} within a week`);

  const people = Array.from({ length: PEOPLE }, (_, person) => person);
  const plans: Plan[] = people.flatMap((person) => [...WAITS.map((days) => ({ person, days, putIn: 500 })), ...[7, 14].flatMap((days) => PUT_IN.filter((x) => x !== 500).map((putIn) => ({ person, days, putIn })))]);
  const MORE = [5, 10, 25, 50];
  // One person of the simulation has put in 500 USDT, like the ones it is compared with.
  const simulated: Plan[] = MORE.flatMap((more) => people.map((person) => ({ person, days: 7, putIn: 500, more })));
  const [real, several, cases, { runs, waits }] = await Promise.all([onRealOnes(record, known), weekly(record), attackAll(record, [...plans, ...simulated], look), rhythms(record)]);
  console.log(`  the clock on these ${known.length}, as if nobody had noticed: ${right(real, "clock")}

In every pair of numbers: the first suspect is the right one / the right one is among the first three.
${PEOPLE} made-up people refill in the last 30 days, each at another moment.`);

  const all = cases.filter((c) => !c.more);
  const name = (days: number) => (days < 1 ? "1 hour" : `${days} day${days > 1 ? "s" : ""}`);
  const go = (c: Case) => c.shown >= FAR;
  const waited = WAITS.map((days) => all.filter((c) => c.usdt === 20 && c.putIn === 500 && c.days === days));
  table("20 USDT out of 500 USDT", ["waited about", "by the clock", "by the amount", "by both", `the app shows ${FAR} or more`],
    waited.map((l, i) => [name(WAITS[i]!), right(l, "clock"), right(l, "size"), right(l, "both"), percent(often(l, go))]));
  console.log(`  one standard error is up to ${chance(waited, "clock")} by the clock, ${chance(waited, "size")} by the amount and ${chance(waited, "both")} by both`);
  const cells = (days: number, text: (l: Case[]) => string) => PUT_IN.map((putIn) => [`${putIn} USDT in`, ...REFILLS.map((usdt) => {
    const l = all.filter((c) => c.days === days && c.putIn === putIn && c.usdt === usdt);
    return l.length ? text(l) : "";
  })]);
  const sizes = ["", ...REFILLS.map((r) => `${r} USDT out`)];
  table("By the amount, after about a week", sizes, cells(7, (l) => right(l, "size")));
  for (const days of [7, 14]) table(`How often the app shows ${FAR} or more, after about ${name(days)}`, sizes, cells(days, (l) => percent(often(l, go))));

  const week = all.filter((c) => c.days >= 7);
  const groups = [week, week.filter((c) => c.putIn <= FIRST.most && c.usdt >= FIRST.refill && c.after >= FIRST.after), letThrough(all)];
  const rows = ["whenever they like", `our first version: up to ${FIRST.most} USDT in, ${FIRST.after} came in later`, `now: up to ${MOST_IN} USDT in, the app shows ${FAR} or more`];
  table("All refills after one or two weeks, by the moment at which they are made", ["", "cases", "by the clock", "by the amount", "by both"],
    groups.map((l, i) => [rows[i]!, `${l.length}`, right(l, "clock"), right(l, "size"), right(l, "both")]));
  console.log(`  one standard error is up to ${chance(groups, "clock")} by the clock, ${chance(groups, "size")} by the amount and ${chance(groups, "both")} by both`);
  const bySum = [...PUT_IN.map((x) => letThrough(all).filter((c) => c.putIn === x)), letThrough(all)];
  table(`The last of these, for somebody who also knows our rules${look ? ", and for one who puts wallets first that have sent exactly four transactions by today" : ""}`, ["", "cases", "goes by both", ...(look ? ["and by the look"] : []), "others within our limits"],
    bySum.map((l, i) => [PUT_IN[i] ? `${PUT_IN[i]} USDT in` : "together", `${l.length}`, ...(l.length ? [right(l, "rules"), ...(look ? [right(l, "look")] : []), mean(l.map((c) => c.alike)).toFixed(1)] : ["", "", ...(look ? [""] : [])])]));
  console.log(`  one standard error is up to ${chance(bySum, "rules")}${look ? `, and ${chance(bySum, "look")} by the look` : ""}
  goes by both, for each five days in which the refills fall: ${PARTS.map((p) => letThrough(all).filter((c) => c.part === p)).map((l) => `${right(l, "rules")} of ${l.length}`).join(", ")}`);

  const inRow = runs.flatMap(({ run, ...x }) => (run ? [{ ...x, ...run }] : []));
  /** Where the record ends too early, it can only say that enough have passed. */
  const passed = (l: typeof inRow, n: number) => percent(often(l.filter((x) => !x.open || x.passed >= n), (x) => x.passed >= n));
  const fewer = (l: typeof inRow) => percent(often(l.filter((x) => !x.open || x.passed >= x.promised), (x) => x.passed < x.promised));
  const at = (l: readonly number[], part: number) => `${[...l].sort((a, b) => a - b)[Math.floor(part * (l.length - 1))]}`;
  table(`One refill a week for one small wallet, from the day on which the app first shows ${FAR} or more. ${PEOPLE} people, each puts in on another day`, ["", "go within 7 / 14 / 30 days", "after days", "refills in a row", "least to most", "promised", "fewer than promised"],
    PUT_IN.slice(1).flatMap((putIn) => REFILLS.flatMap((usdt) => {
      const l = inRow.filter((x) => x.rhythm === WEEKLY && x.putIn === putIn && x.usdt === usdt);
      const [days, kept] = [l.map((x) => x.waited), l.map((x) => x.passed)];
      return usdt < putIn ? [[`${putIn} USDT in, ${usdt} out`, [7, 14, 30].map((n) => percent(days.filter((x) => x <= n).length / PEOPLE)).join(" / "), ...(l.length ? [at(days, 0.5), at(kept, 0.5), `${at(kept, 0)} to ${at(kept, 1)}`, at(l.map((x) => x.promised), 0.5), fewer(l)] : ["", "", "", "", ""])]] : [];
    })));
  table("All of these together, in other rhythms", ["", "go within 30 days", "two or more pass", "three or more", "cases with two or more promised", "fewer passed then"], Object.keys(RHYTHMS).map((rhythm) => {
    const l = inRow.filter((x) => x.rhythm === rhythm);
    const more = l.filter((x) => x.promised > 1);
    return [rhythm, percent(l.length / runs.filter((x) => x.rhythm === rhythm).length), passed(l, 2), passed(l, 3), `${more.length}`, fewer(more)];
  }));
  const [none, some] = [waits.filter((w) => w.named === Infinity), waits.filter((w) => w.named < Infinity)];
  const kept = (times: number) => percent(often(some.filter((w) => w.go < Infinity || w.named * times <= w.last), (w) => w.go <= w.named * times));
  console.log(`  On the first day the app named the day of the first refill in ${percent(some.length / waits.length)} of ${waits.length} cases. By that day it said go in ${kept(1)}, by twice the time in ${kept(2)}. Where it named none, it said go within 30 days in ${percent(often(none.filter((w) => w.go < Infinity || w.last === 30), (w) => w.go < Infinity))}.`);

  table("20 USDT a week, 30 people with 250 to 1000 USDT in, the first refill about a week after the deposit", ["refills", "by the clock", "by the amount", "by both", "later", "likely", "at most"],
    [1, 2, 3, 4].map((n) => several.filter((r) => r.refills === n)).map((l, i) => [`${i + 1}`, right(l, "clock"), right(l, "size"), right(l, "both"), ...(["after", "likely", "most"] as const).map((k) => mean(l.map((r) => r.others[k])).toFixed(1))]));
  const crowded = [0, ...MORE].map((more) => cases.filter((c) => (c.more ?? 0) === more && c.usdt === 20 && c.putIn === 500 && c.days === 7));
  table("A simulation: 20 USDT out of 500 USDT after about a week, if more people had used the app like ours in the month before", ["more people", "by the amount", "by both", "knows our limits and how long they wait", "has opened all other accounts", `the app shows ${FAR} or more`, "others within our limits"],
    crowded.map((l, i) => [`${[0, ...MORE][i]}`, right(l, "size"), right(l, "both"), right(l, "waited"), right(l, "opened"), percent(often(l, go)), mean(l.map((c) => c.alike)).toFixed(1)]));
  console.log(`  one standard error is up to ${chance(crowded, "size")} by the amount, ${chance(crowded, "both")} by both, ${chance(crowded, "waited")} for somebody who knows how long they wait and ${chance(crowded, "opened")} for somebody who has opened all other accounts`);
  console.log(`\nTaking out everything instead: everyone sees who it was in ${percent(often(all, (c) => c.named))} of the cases, however long they waited.`);
}

const job = workerData as { record: PublicRecord; plans?: Plan[]; look?: ReadonlySet<string> } | null;
if (job?.plans) {
  const answers: Case[][] = [];
  for (const plan of job.plans) answers.push(await attack(job.record, plan, job.look));
  parentPort!.postMessage(answers);
} else if (process.argv[1]?.endsWith("attack.ts")) {
  const file = process.argv[2];
  const record = onlyUsdt(file ? parsePublicRecord(JSON.parse(await readFile(file, "utf8"))) : await fetchPublicRecord(LIVE));
  let look: Set<string> | undefined;
  if (!file) {
    // A refill wallet that was filled once has sent four transactions: two to register with the pool, one to allow the USDT and one to deposit it. The file has stand-ins for the wallets, so only the live record can say how many others have sent so few. These are the counts of today, not those of the moment of each refill.
    const chain = createPublicClient({ chain: bsc, transport: http("https://bsc-dataseed.bnbchain.org", { batch: { batchSize: 20 } }) });
    const sent = await Promise.all([...new Set(record.deposits.map((d) => d.from as Address))].map(async (address) => ({ address, n: await chain.getTransactionCount({ address }) })));
    look = new Set(sent.filter(({ n }) => n === 4).map(({ address }) => address.toLowerCase()));
    console.log(`Of ${sent.length} wallets ${look.size} have sent exactly four transactions, as a refill wallet has, ${sent.filter(({ n }) => n < 4).length} fewer and ${sent.filter(({ n }) => n > 10).length} more than ten.\n`);
  }
  await report(record, look);
}
