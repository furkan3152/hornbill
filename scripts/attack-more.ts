/**
 * More ways to the owner, on made-up refills like those of attack.ts, for somebody
 * who has read our rules: a round sum put in, or one that the page names, the rest of
 * the money that goes home later, two small wallets of one person, the hour of the
 * refill, and all small wallets at once.
 *
 *   npm run attack:more                                 on the pool's record of this moment
 *   npm run attack:more -- test/fixtures/record.json    for the numbers in docs/attack.md
 */
import { readFile } from "node:fs/promises";
import { Worker, parentPort, workerData } from "node:worker_threads";
import { parseEther } from "viem";
import { FAR, LEFT_IN, PP_USDT, REFILLS, type Refill, mostHome } from "../src/core/config.ts";
import { type Deal, deal, dice } from "../src/core/crowd.ts";
import { type Trace, lists, stand, traces } from "../src/core/guess.ts";
import { LIVE, type PublicDeposit, type PublicRecord, fetchPublicRecord, parsePublicRecord } from "../src/core/record.ts";
import { DAY, ME, PEOPLE, PUT_IN, type Plan, RATE, alikes, deposit, endOf, knowing, like, lived, onlyUsdt, patient, place, rank, refill, roller, toldToGo, until } from "./attack.ts";

const n = (shares: bigint) => Number(shares) / 1e18;
const itsMe = (t: Trace) => t.who.includes(ME);
const dealt = (r: Pick<PublicRecord, "deposits" | "spends" | "ragequits">) => deal({ ...r, asset: PP_USDT, own: [] });
const says = (before: Deal, paid: ReturnType<typeof refill>, who = ME) => {
  const l = traces(before, [paid]);
  const me = l.find((t) => t.who.includes(who))!;
  return stand(l.filter((t) => t !== me), me, lists(before.waits)).place >= FAR;
};

/** What one share of the pool cost in USDT, read off its contract on these days of 2026. */
const PRICES = ([["09-05T00:00", 1.002], ["11-06T00:17", 1.00405], ["11-08T04:12", 1.00421], ["11-09T14:38", 1.00432], ["11-20T20:12", 1.00508], ["11-27T07:06", 1.0054], ["11-30T11:48", 1.00557], ["12-02T06:58", 1.00564], ["12-05T15:26", 1.00579], ["12-06T16:08", 1.00583], ["12-09T10:02", 1.00592], ["12-12T00:29", 1.00601], ["12-13T21:07", 1.00607], ["12-18T21:53", 1.00623], ["12-22T20:41", 1.00637], ["12-23T15:13", 1.0064]] as const).map(([day, price]) => ({ time: Date.parse(`2026-${day}:00Z`) / 1000, price }));
export function priceAt(time: number) {
  const next = PRICES.findIndex((p) => p.time > time);
  const i = next < 0 ? PRICES.length - 1 : Math.max(1, next);
  const [a, b] = [PRICES[i - 1]!, PRICES[i]!];
  return a.price + ((b.price - a.price) * (time - a.time)) / (b.time - a.time);
}
/** Whose deposit cost a multiple of 50 USDT, give or take a fiftieth of a percent. */
export const roundOnes = (l: readonly PublicDeposit[]) => new Set(l.filter((d) => {
  const cost = n(d.shares) * priceAt(d.time);
  const near = Math.max(50, Math.round(cost / 50) * 50);
  return Math.abs(cost - near) < near / 5_000 && near <= 1_000;
}).map((d) => d.from));

type Range = readonly [from: number, to: number];
/** The page names a sum to put in for refills of 20: whole USDT out of this range, and odd cents. `before`: the range of an earlier version. */
export const NAMED = { now: [400, 989], before: [441, 558] } satisfies Record<string, Range>;
/** Such a sum for one person who does what the page says. */
export function named({ person, days }: Pick<Plan, "person" | "days">, [from, to]: Range) {
  const roll = roller(person, 77, days);
  return from + Math.floor((to - from + 1) * roll()) + Math.floor(10 * roll()) / 10 + (1 + Math.floor(9 * roll())) / 100;
}
/** Whose deposit cost a sum out of this range that is not round. */
export const within = (l: readonly PublicDeposit[], [from, to]: Range) => new Set(l.filter((d) => {
  const cost = n(d.shares) * priceAt(d.time);
  return cost >= from && cost < to + 1 && !roundOnes([d]).size;
}).map((d) => d.from));

/** What stays of a deposit when all has gone home that the app lets out in private: one share, and what whole USDT and the room for the fee leave. */
const REST = [1, 2.1] as const;
/** The deposits out of which came the refill and one of these sums, and nothing else but such a rest. */
export const fits = (deposits: readonly PublicDeposit[], paid: number, sums: readonly number[]) =>
  new Set(deposits.filter((d) => sums.some((s) => ((rest) => rest >= REST[0] && rest <= REST[1])(n(d.shares) - paid - s))).map((d) => d.from));

/** Where the right one stands, from 1. */
export interface Found { usdt: Refill; go: boolean; rules: number; round: number; named: number; home: number; halves: number; part: number }
/** One person refills once. `odd`: the sum put in is not round. `range`: it is one that the page names. `later`: so many days after the refill the rest goes home. */
export async function once(record: PublicRecord, plan: Plan, { odd = false, range, later = 0 }: { odd?: boolean; range?: Range; later?: number } = {}): Promise<Found[]> {
  const putIn = range ? named(plan, range) : odd ? plan.putIn - 7 - 16 * roller(plan.person, 99)() : plan.putIn;
  const { time, mine } = lived({ ...plan, putIn }, endOf(record) - later * DAY);
  const full = { ...record, deposits: [mine, ...record.deposits] };
  const [now, before] = [await dealt(full), await dealt(until(full, time))];
  const others = roundOnes(record.deposits);
  const inside = range ? within(record.deposits, range) : null;
  const deposits = [...record.deposits.filter((d) => !d.takenBack && d.time < time), mine];
  const out = record.spends.filter((s) => s.time > time).map((s) => n(s.shares));
  return REFILLS.flatMap((usdt): Found[] => {
    const paid = refill(usdt, time);
    if (paid.shares + LEFT_IN > mine.shares) return [];
    const l = traces(now, [paid]);
    const rules = knowing(now, before, [paid]);
    const at = (some: readonly Trace[], rule = rules) => place(rank(some, rule, roller(plan.person, 5)), ME);
    /** After looking for the sums that went home. They went to an address that nobody has seen before. */
    const after = (sums: readonly number[]) => {
      const who = fits(deposits, n(paid.shares), sums);
      // Whoever finds no such deposit is back at the rules.
      return at(who.size ? l.filter((t) => t.who.some((w) => who.has(w))) : l);
    };
    const roll = roller(plan.person, usdt, plan.days);
    const rate = parseEther(String(RATE));
    // The relayer's fee was between 0.031 and 0.047 shares in December 2026.
    const home = (sum: number) => n(refill(sum, 0).shares) - 0.016 * roll();
    const rest = mine.shares - paid.shares;
    const all = mostHome([{ shares: rest }], rate);
    const whole = home(all);
    const half = home(Math.floor(all / 2));
    const second = home(mostHome([{ shares: rest - parseEther(half.toFixed(12)) }], rate));
    const two = [...out, half, second];
    return [{
      usdt,
      go: says(before, paid),
      rules: at(l),
      round: at(l, (t) => rules(t) * (t.who.some((w) => (w === ME ? !odd : others.has(w))) ? 1 : 1e-12)),
      named: inside ? at(l, (t) => rules(t) * (t.who.some((w) => w === ME || inside.has(w)) ? 1 : 1e-12)) : Infinity,
      home: after([...out, whole]),
      halves: after(two.flatMap((a, i) => two.slice(i + 1).map((b) => a + b))),
      // A part of it, between 40 and 90%. The rest is still in the pool.
      part: after([...out, home(Math.floor(all * (0.4 + 0.5 * roll())))]),
    }];
  });
}

const PAIRS: [Refill, Refill][] = [[20, 20], [10, 10], [20, 10], [20, 50], [50, 20], [10, 5], [10, 20], [5, 10]];
/** `others`: how many besides the owner of the first one could have sent both and fit our rules both times. `fits`: with that owner. */
export interface Pair { equal: boolean; at: number; others: number; fits: number }
const OTHER = `${ME} else`;
/** One person fills two small wallets, `gap` days apart, give or take a tenth, each when the app says go. Somebody guesses that both belong together. `apart`: the guess is wrong, and the second one is filled by another person of ours. */
export async function twice(record: PublicRecord, person: number, people: number, putIn: number, gap: number, apart = false): Promise<Pair[]> {
  const second = Math.floor(endOf(record) - ((person + roller(person, 3)()) / people) * 24 * DAY);
  const first = Math.floor(second - gap * (0.9 + 0.2 * roller(person, 4)()) * DAY);
  const mine = deposit(putIn, Math.floor(first - (9 + 12 * roller(person, 5)()) * DAY));
  const theirs = apart ? [{ ...deposit(1_500 - putIn, Math.floor(second - (9 + 12 * roller(person, 6)()) * DAY)), from: OTHER, commitment: OTHER }] : [];
  const full = { ...record, deposits: [mine, ...theirs, ...record.deposits] };
  const [then, before, now] = [await dealt(until(full, first)), await dealt(until(full, second)), await dealt(full)];
  return PAIRS.flatMap(([a, b]): Pair[] => {
    const [one, two] = [refill(a, first), refill(b, second)];
    if (!says(then, one) || !says(before, two, apart ? OTHER : ME)) return [];
    const [go, too, ours, { both }] = [toldToGo(then, [one]), toldToGo(before, [two]), like(now, first), lists(now.waits)];
    const told = (t: Trace) => t.who.some((w) => go.has(w)) && t.who.some((w) => too.has(w));
    const l = traces(now, [one, two]);
    const fits = l.filter((t) => t.could > 0 && ours(t) && told(t));
    return [{ equal: a === b, at: place(rank(l, (t) => (ours(t) ? both(t) * (told(t) ? 1 : 1e-6) : 0), roller(person, 7)), ME), others: fits.filter((t) => !itsMe(t)).length, fits: fits.length }];
  });
}

/** When people refill, by the clock where they live: at some minute between nine and nine, which is what the calendar entry names, or just after ten, as an earlier version said every time. */
const HOURS = { ten: [10, 10.25], day: [9, 21] } satisfies Record<string, Range>;
/** Where they live, in hours before or after UTC, each as likely. */
const ZONES = Array.from({ length: 15 }, (_, i) => i - 5);
const hour = (time: number, zone: number) => (((time / 3_600 + zone) % 24) + 24) % 24;
/** Where it was such a time of day at that moment. */
export const zones = (time: number, [from, to]: Range) => ZONES.filter((z) => hour(time, z) >= from && hour(time, z) < to);
/** Where the right one stands by the rules, and when suspects who paid in at night count less. */
export interface Hour { kind: keyof typeof HOURS; usdt: Refill; rules: number; zone: number }
/** One person pays in between 8 and 24 o'clock and refills once. The attacker takes one deposit in ten to be made at night. */
export async function daytime(record: PublicRecord, plan: Plan): Promise<Hour[]> {
  const lives = lived(plan, endOf(record) - DAY);
  const roll = roller(plan.person, plan.days, plan.putIn, 41);
  const zone = ZONES[Math.floor(roll() * ZONES.length)]! * 3_600;
  const midnight = (time: number) => Math.floor((time + zone) / DAY) * DAY - zone;
  const mine = { ...lives.mine, time: midnight(lives.mine.time) + Math.floor((8 + 16 * roll()) * 3_600) };
  const full = { ...record, deposits: [mine, ...record.deposits] };
  const now = await dealt(full);
  const found: Hour[] = [];
  for (const [kind, [from, to]] of Object.entries(HOURS) as [Hour["kind"], Range][]) {
    const time = midnight(lives.time) + Math.floor((from + (to - from) * roll()) * 3_600);
    if (time <= mine.time) continue;
    const before = await dealt(until(full, time));
    /** How well the last five deposits of a suspect fit the day of the zones that are left. */
    const awake = (who: readonly string[]) => {
      const times = full.deposits.filter((d) => who.includes(d.from) && d.time < time).slice(-5);
      return zones(time, [from, to]).reduce((s, z) => s + times.reduce((p, d) => p * (hour(d.time, z) >= 8 ? 1 : 0.1), 1), 0);
    };
    for (const usdt of REFILLS) {
      const paid = refill(usdt, time);
      if (paid.shares + LEFT_IN > mine.shares || !says(before, paid)) continue;
      const [l, rules] = [traces(now, [paid]), knowing(now, before, [paid])];
      const at = (rule: typeof rules) => place(rank(l, rule, roller(plan.person, 5)), ME);
      found.push({ kind, usdt, rules: at(rules), zone: at((t) => rules(t) * awake(t.who)) });
    }
  }
  return found;
}

/**
 * How likely each person has paid the first of these small wallets, when each of them
 * belongs to somebody else. `fits`: for each small wallet how well each person fits it
 * alone. All ways to share the wallets out cannot be counted, so it walks among them.
 */
export function paired(fits: readonly (readonly number[])[], roll: () => number, steps = 200_000): number[] {
  const able = fits.map((l) => l.flatMap((x, who) => (x > 0 ? [who] : [])));
  /** Whose each wallet is, or -1, and which wallet each person has. */
  const [owner, has] = [fits.map(() => -1), new Map<number, number>()];
  // A wallet without an owner, or with one who could not have paid it, is hardly ever kept.
  const points = (wallet: number, who: number) => (who < 0 ? -60 : fits[wallet]![who]! > 0 ? Math.log(fits[wallet]![who]!) : -80);
  const times = fits[0]!.map(() => 0);
  for (let k = 0; k < steps; k++) {
    const wallet = Math.floor(roll() * fits.length);
    const who = able[wallet]![Math.floor(roll() * able[wallet]!.length)];
    const old = owner[wallet]!;
    if (who !== undefined && who !== old) {
      // Whoever had the other wallet changes places.
      const other = has.get(who);
      const gain = points(wallet, who) - points(wallet, old) + (other === undefined ? 0 : points(other, old) - points(other, who));
      if (gain >= 0 || roll() < Math.exp(gain)) {
        has.delete(old);
        for (const [w, p] of [[wallet, who], ...(other === undefined ? [] : [[other, old]])] as [number, number][]) {
          owner[w] = p;
          if (p >= 0) has.set(p, w);
        }
      }
    }
    if (k > steps / 5 && owner[0]! >= 0) times[owner[0]!]!++;
  }
  const all = times.reduce((a, b) => a + b, 0) || 1;
  return times.map((n) => n / all);
}
/** Where the right one stands for somebody who looks at one small wallet, and for somebody who looks at those of all the others like ours as well. */
export interface Together { alone: number; all: number }
/** The simulation of attack.ts: 20 out of 500 USDT after about a week, and so many more people like ours. `draw`: other people each time, 0 for those of attack.ts. */
export async function together(record: PublicRecord, person: number, more: number, draw: number): Promise<Together> {
  const [{ time, mine }, days] = [lived({ person, days: 7, putIn: 500 }, endOf(record)), 7];
  const others = alikes(more, time, days, draw ? roller(person, more, 3, draw) : roller(person, more, 3));
  // All their refills are the question, so they are dealt to nobody.
  const d = await dealt({ ...record, deposits: [mine, ...others.deposits, ...record.deposits] });
  const fits = [[refill(20, time)], ...others.spends.filter((l) => l.length)].map((paid) => {
    const [l, rule] = [traces(d, paid), patient(d, paid[0]!.time, days)];
    return d.people.map((who) => ((t) => (t ? rule(t) : 0))(l.find((t) => t.who === who)));
  });
  const roll = roller(person, 9, draw);
  const me = d.people.findIndex((p) => p.includes(ME));
  const at = (l: readonly number[]) => 1 + l.map((x) => ({ x, any: roll() })).filter((a, i, all) => i !== me && (a.x > l[me]! || (a.x === l[me] && a.any > all[me]!.any))).length;
  return { alone: at(fits[0]!), all: at(paired(fits, roll)) };
}

const percent = (x: number) => `${Math.round(100 * x)}%`;
const often = <T>(l: readonly T[], f: (x: T) => boolean) => percent(l.filter(f).length / l.length);
const right = (l: readonly number[]) => `${often(l, (x) => x === 1)} / ${often(l, (x) => x <= 3)}`;

type Answer = Found | Pair | Hour | Together;
type Job = { kind: "round" | "odd" | "later" | "hour" | keyof typeof NAMED; plan: Plan } | { kind: "pairs"; person: number; putIn: number; gap: number; apart: boolean } | { kind: "together"; person: number; more: number; draw: number };
const plans: Plan[] = Array.from({ length: PEOPLE }, (_, person) => [7, 14].flatMap((days) => PUT_IN.map((putIn) => ({ person, days, putIn })))).flat();
const TWO = 40;
const MORE = [5, 10, 25, 50];
const DRAWS = 5;
const run = async (record: PublicRecord, job: Job): Promise<Answer[]> => (job.kind === "pairs" ? twice(record, job.person, TWO, job.putIn, job.gap, job.apart) : job.kind === "together" ? [await together(record, job.person, job.more, job.draw)] : job.kind === "hour" ? daytime(record, job.plan) : once(record, job.plan, { odd: job.kind === "odd", range: job.kind === "now" || job.kind === "before" ? NAMED[job.kind] : undefined, later: job.kind === "later" ? 14 : 0 }));

const work = workerData as { record: PublicRecord; jobs?: Job[] } | null;
if (work?.jobs) {
  const answers: Answer[][] = [];
  for (const job of work.jobs) answers.push(await run(work.record, job));
  parentPort!.postMessage(answers);
} else if (process.argv[1]?.endsWith("attack-more.ts")) {
  const { availableParallelism } = await import("node:os");
  const file = process.argv[2];
  const record = onlyUsdt(file ? parsePublicRecord(JSON.parse(await readFile(file, "utf8"))) : await fetchPublicRecord(LIVE));
  const jobs: Job[] = [
    ...(["round", "odd", "later"] as const).flatMap((kind) => plans.map((plan) => ({ kind, plan }))),
    // Each of them draws a sum, so what the plan says does not count.
    ...(["now", "before"] as const).flatMap((kind) => plans.filter((plan) => plan.putIn === 500).map((plan) => ({ kind, plan }))),
    ...[false, true].flatMap((apart) => [30, 7].flatMap((gap) => Array.from({ length: TWO }, (_, person) => [500, 1000].map((putIn) => ({ kind: "pairs" as const, person, putIn, gap, apart }))).flat())),
    ...plans.map((plan) => ({ kind: "hour" as const, plan })),
    ...MORE.flatMap((more) => Array.from({ length: DRAWS * PEOPLE }, (_, i) => ({ kind: "together" as const, person: i % PEOPLE, more, draw: Math.floor(i / PEOPLE) }))),
  ];
  const cores = availableParallelism();
  const parts = await Promise.all(Array.from({ length: cores }, (_, k) => new Promise<Answer[][]>((done, fail) => {
    new Worker(new URL(import.meta.url), { workerData: { record, jobs: jobs.filter((_, i) => i % cores === k) } }).once("message", done).once("error", fail);
  })));
  const of = <T>(pick: (j: Job) => boolean) => jobs.flatMap((j, i) => (pick(j) ? parts[i % cores]![Math.floor(i / cores)]! : [])) as T[];
  const go = (kind: Job["kind"]) => of<Found>((j) => j.kind === kind).filter((x) => x.go);
  const [round, odd, later] = [go("round"), go("odd"), go("later")];
  console.log("First suspect right / right one among the first three, in the refills that the app lets through, after one or two weeks.\n");
  console.log(`${roundOnes(record.deposits).size} of ${new Set(record.deposits.map((d) => d.from)).size} wallets have put in a multiple of 50 USDT.`);
  console.log(`A round sum put in, ${round.length} cases. By our rules: ${right(round.map((x) => x.rules))}. Round sums first: ${right(round.map((x) => x.round))}`);
  console.log(`7 to 23 USDT less put in, ${odd.length} cases. By our rules: ${right(odd.map((x) => x.rules))}. Round sums first: ${right(odd.map((x) => x.round))}`);
  for (const kind of ["now", "before"] as const) {
    const [[from, to], l] = [NAMED[kind], go(kind)];
    const lets = (days: number) => often(of<Found>((j) => j.kind === kind && j.plan.days === days).filter((x) => x.usdt === 20), (x) => x.go);
    console.log(`A sum that ${kind === "now" ? "the page names" : "an earlier version named"}, ${from} to ${to + 1} USDT and not round, as ${within(record.deposits, NAMED[kind]).size} of the wallets have put in, ${l.length} cases. By our rules: ${right(l.map((x) => x.rules))}. Such sums first: ${right(l.map((x) => x.named))}. The app says go for 20 USDT after one / two weeks in ${lets(7)} / ${lets(14)}`);
  }
  console.log();
  for (const [name, l] of [["The rest goes home", round], ["The rest goes home, and the record goes on for 14 more days", later]] as const)
    console.log(`${name}, ${l.length} cases. By our rules: ${right(l.map((x) => x.rules))}. After doing the sum: ${right(l.map((x) => x.home))}, in two halves ${right(l.map((x) => x.halves))}, only 40 to 90% of it ${right(l.map((x) => x.part))}`);
  console.log();
  for (const gap of [30, 7])
    for (const equal of [true, false]) {
      const l = of<Pair>((j) => j.kind === "pairs" && !j.apart && j.gap === gap).filter((x) => x.equal === equal);
      if (l.length) console.log(`Two small wallets, ${gap} days apart, ${equal ? "equal" : "different"} sums, ${l.length} pairs: ${right(l.map((x) => x.at))}. Nobody else fits both: ${often(l, (x) => !x.others)}, others on average ${(l.reduce((s, x) => s + x.others, 0) / l.length).toFixed(1)}`);
    }
  // Does the pool's record tell whether the guess is right?
  for (const gap of [30, 7])
    for (const apart of [false, true]) {
      const l = of<Pair>((j) => j.kind === "pairs" && j.apart === apart && j.gap === gap);
      if (l.length) console.log(`${apart ? "Two owners" : "One owner"}, ${gap} days apart, ${l.length} pairs: exactly one wallet fits both in ${often(l, (x) => x.fits === 1)}, and the owner of the first one does in ${often(l, (x) => x.fits > x.others)}`);
    }
  console.log();
  for (const [kind, name] of [["ten", "just after ten o'clock"], ["day", "at some minute between nine and nine"]] as const) {
    const l = of<Hour>((j) => j.kind === "hour").filter((x) => x.kind === kind);
    console.log(`Refilled ${name}, ${l.length} cases. By our rules: ${right(l.map((x) => x.rules))}. And by the time zone: ${right(l.map((x) => x.zone))}`);
  }
  console.log();
  for (const more of MORE) {
    const l = of<Together>((j) => j.kind === "together" && j.more === more);
    console.log(`A simulation with ${more} more people like ours, ${l.length} cases. One small wallet alone: ${right(l.map((x) => x.alone))}. All of them at once: ${right(l.map((x) => x.all))}`);
  }
}
