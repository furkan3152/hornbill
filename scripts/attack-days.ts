/**
 * On which day should somebody refill? Whoever knows the app can work out for each
 * wallet of the pool since when the app has been telling it to go, and looks first at
 * those whose owner would refill just now.
 *
 *   npm run attack:days    on the pool's record of 23 December 2026, for the numbers in docs/attack.md
 *
 * Made-up people put money in, one every second day, and look at the app every day. We
 * judge a refill on each day from the first go on, and then ask how often the attacker
 * is right if everybody refilled at once, or on a day drawn from the 10 or 21 after it,
 * and the attacker knows that. Refills below a fiftieth and above about a quarter of
 * the deposit are left out. It takes about ten minutes on four cores and prints totals
 * only.
 */
import { readFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { Worker, parentPort, workerData } from "node:worker_threads";
import { LEFT_IN, PP_USDT, REFILLS, type Refill } from "../src/core/config.ts";
import { type Deal, deal } from "../src/core/crowd.ts";
import { DRAWN_FROM } from "../src/core/day.ts";
import type { Trace } from "../src/core/guess.ts";
import { traces } from "../src/core/guess.ts";
import { type PublicRecord, parsePublicRecord } from "../src/core/record.ts";
import { ME, PUT_IN, deposit, endOf, like, onlyUsdt, refill, roller, toldToGo, until } from "./attack.ts";

const DAY = 86_400;
/** The first of these people puts money in so many days before the end of the record. */
const FROM = 78;
/** Refills are judged in the last month of the record. */
const MONTH = 30;
/** Nobody looks longer than this for the first go. */
const PATIENCE = 30;
const LONGEST = Math.max(...Object.values(DRAWN_FROM));

/** One suspect: how likely they had the money, and for how many days the app has told them to go. */
type Suspect = [could: number, since: number];
/** One refill, so many days after the first go. */
export interface Day {
  putIn: number;
  usdt: Refill;
  /** Days before the end of the record. */
  ago: number;
  since: number;
  waited: number;
  /** Null when the app said wait on that day. */
  others: Suspect[] | null;
  could: number;
}

/** How often the first suspect is the right one, for somebody who knows that people refill from `first` to `last` days after the first go. Equal suspects share it. */
export function right({ others, could, since }: Day, first: number, last: number): number {
  // Somebody may be late, but hardly by weeks.
  const points = ([could, since]: Suspect) => could * (since >= first && since <= last ? 1 : since > last + 7 ? 1e-4 : 0.05);
  const mine = points([could, since]);
  const theirs = others!.map(points);
  return theirs.some((p) => p > mine * (1 + 1e-9)) ? 0 : 1 / (1 + theirs.filter((p) => p >= mine * (1 - 1e-9)).length);
}
const mean = (l: readonly number[]) => l.reduce((a, b) => a + b, 0) / l.length;
/** Every day of the record counts the same, however many people refilled on it. */
export function onAverage(l: readonly Day[], first: number, last: number) {
  const those = l.filter((d) => d.since >= first && d.since <= last);
  const made = those.filter((d) => d.others);
  const days = [...new Set(made.map((d) => d.ago))];
  return { cases: made.length, right: mean(days.map((ago) => mean(made.filter((d) => d.ago === ago).map((d) => right(d, first, last))))), waited: mean(made.map((d) => d.waited)), still: made.length / those.length };
}

const usdts = (putIn: number) => REFILLS.filter((r) => refill(r, 0).shares * 4n + LEFT_IN < deposit(putIn, 0).shares && r * 50 >= putIn);
/** `mine`: which of the people. */
async function days(record: PublicRecord, mine: (n: number) => boolean): Promise<Day[]> {
  const end = endOf(record);
  const at = (ago: number) => end - ago * DAY;
  const on = (r: PublicRecord, ago: number) => deal({ ...until(r, at(ago)), asset: PP_USDT, own: [] });
  // Whom the app told to go on each day, without any of ours.
  const told = new Map<string, Set<string>>();
  for (let ago = FROM + PATIENCE; ago >= 0; ago--) {
    const d = await on(record, ago);
    for (const r of REFILLS) told.set(`${ago}/${r}`, toldToGo(d, [refill(r, at(ago))]));
  }
  const newest = (d: Deal, t: Trace, time: number) => Math.max(...d.still[d.people.indexOf(t.who)]!.filter((x) => x.time <= time).map((x) => x.time));
  const found: Day[] = [];
  for (let n = 0; 2 * n < FROM; n++) {
    if (!mine(n)) continue;
    const from = FROM - 2 * n;
    const time = Math.floor(at(from) - roller(from, 17)() * DAY);
    for (const putIn of PUT_IN.slice(1)) {
      const ours = { ...record, deposits: [deposit(putIn, time), ...record.deposits] };
      const full = await deal({ ...ours, asset: PP_USDT, own: [] });
      const go = new Map<number, Set<string>>();
      for (let ago = from; ago >= Math.max(0, from - PATIENCE - LONGEST); ago--) {
        const d = await on(ours, ago);
        for (const r of usdts(putIn)) if (toldToGo(d, [refill(r, at(ago))]).has(ME)) go.set(ago, (go.get(ago) ?? new Set()).add(String(r)));
      }
      for (const usdt of usdts(putIn)) {
        const says = (ago: number) => !!go.get(ago)?.has(String(usdt));
        let first = from;
        while (first >= 0 && !says(first)) first--;
        if (first < 0 || from - first > PATIENCE) continue;
        for (let since = 0; since <= LONGEST; since++) {
          const ago = first - since;
          if (ago < 0 || ago >= MONTH) continue;
          const day = { putIn, usdt, ago, since, waited: from - ago };
          if (!says(ago)) {
            found.push({ ...day, others: null, could: 0 });
            continue;
          }
          const [now, fits] = [at(ago), like(full, at(ago))];
          const l = traces(full, [refill(usdt, now)]).filter((t) => t.could > 0 && fits(t));
          const since0 = (t: Trace) => {
            const longest = Math.floor((end - newest(full, t, now)) / DAY);
            for (let x = Math.min(longest, FROM + PATIENCE); x >= ago; x--) if (t.who.some((w) => told.get(`${x}/${usdt}`)!.has(w))) return x - ago;
            return Infinity;
          };
          const others = l.filter((t) => !t.who.includes(ME) && t.who.some((w) => told.get(`${ago}/${usdt}`)!.has(w)));
          found.push({ ...day, could: l.find((t) => t.who.includes(ME))!.could, others: others.map((t) => [t.could, since0(t)]) });
        }
      }
    }
  }
  return found;
}

function report(l: readonly Day[]) {
  const percent = (x: number) => `${Math.round(100 * x)}%`;
  for (const [title, some] of [["the last 30 days of the record", l], ["the last 10 days", l.filter((d) => d.ago < 10)]] as const) {
    console.log(`\nRefills in ${title}`);
    for (const [name, first, last] of [["on the first day the app says go", 0, 0], [`on a day drawn from the ${DRAWN_FROM.first} after it`, 1, DRAWN_FROM.first], [`on a day drawn from the ${DRAWN_FROM.later} after it`, 1, DRAWN_FROM.later]] as const) {
      const { cases, right, waited, still } = onAverage(some, first, last);
      console.log(`  ${name.padEnd(46)} first suspect right in ${percent(right).padStart(3)} of ${String(cases).padStart(4)} cases, ${waited.toFixed(0)} days after paying in. On that day the app still said go in ${percent(still)}`);
    }
  }
}

const job = workerData as { days: PublicRecord; part: number; parts: number } | null;
if (job?.days) parentPort!.postMessage(await days(job.days, (n) => n % job.parts === job.part));
else if (process.argv[1]?.endsWith("attack-days.ts")) {
  const record = onlyUsdt(parsePublicRecord(JSON.parse(await readFile("test/fixtures/record.json", "utf8"))));
  const parts = availableParallelism();
  const all = await Promise.all(Array.from({ length: parts }, (_, part) => new Promise<Day[]>((done, fail) => {
    new Worker(new URL(import.meta.url), { workerData: { days: record, part, parts } }).once("message", done).once("error", fail);
  })));
  report(all.flat());
}
