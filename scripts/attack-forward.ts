/**
 * The attack of attack.ts the other way round. Somebody knows the savings wallet, sees
 * it fill the refill wallet and that one pay into the pool, and asks which payment out
 * of the pool is the refill. The same made-up refills, those that the app lets through.
 *
 *   npm run attack:forward                                 on the pool's record of this moment
 *   npm run attack:forward -- test/fixtures/record.json    for the numbers in docs/attack.md
 */
import { readFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { Worker, parentPort, workerData } from "node:worker_threads";
import { LEFT_IN, PP_USDT, REFILLS } from "../src/core/config.ts";
import { type Paid, deal, matches } from "../src/core/crowd.ts";
import { LIVE, type PublicDeposit, type PublicRecord, type PublicSpend, fetchPublicRecord, parsePublicRecord } from "../src/core/record.ts";
import { priceAt } from "./attack-more.ts";
import { DAY, ME, PEOPLE, PUT_IN, type Plan, endOf, lived, onlyUsdt, refill, toldToGo, until } from "./attack.ts";

/** Whether a payment brought one of the sums that the app pays. What it cost on top, the relayer's fee, was between 0.029 and 0.068 shares since September 2026. */
const brought = ({ shares, time }: Paid) => REFILLS.some((usdt) => ((fee) => fee > 0.02 && fee < 0.08)(Number(shares) / 1e18 - usdt / priceAt(time)));
/** The payments that could have come out of this deposit, but for those that empty somebody else's and so name their owner. `round`: only the sums that the app pays. */
export function later({ deposits, spends }: Pick<PublicRecord, "deposits" | "spends">, mine: PublicDeposit) {
  const named = new Set(matches(deposits, spends, PP_USDT).flatMap((m) => m.spends));
  const any = spends.filter((s) => s.time > mine.time && s.shares >= LEFT_IN && s.shares + LEFT_IN <= mine.shares && !named.has(s));
  return { any, round: any.filter(brought) };
}
/** Tells whether the app would have let a payment through at that moment for the owner of this deposit. */
export async function goes(record: PublicRecord, mine: PublicDeposit, time: number) {
  const then = await deal({ ...until({ ...record, deposits: [mine, ...record.deposits] }, time), asset: PP_USDT, own: [] });
  return (paid: Paid) => toldToGo(then, [paid]).has(ME);
}

/** One refill, and how many other payments could be it: by the deposit alone, by the sums that the app pays, and by what the app said on that day. */
interface Found { putIn: number; ago: number; any: number; round: number; told: number }
async function forward(record: PublicRecord, plan: Plan): Promise<Found[]> {
  const { time, mine } = lived(plan, endOf(record));
  const go = REFILLS.map((usdt) => refill(usdt, time)).filter((paid) => paid.shares + LEFT_IN <= mine.shares).filter(await goes(record, mine, time));
  if (!go.length) return [];
  const { any, round } = later(record, mine);
  const told: PublicSpend[] = [];
  // The payment itself is the question, so the record ends just before it.
  for (const s of round) if ((await goes({ ...record, spends: record.spends.filter((x) => x !== s) }, mine, s.time))(s)) told.push(s);
  return go.map(() => ({ putIn: plan.putIn, ago: (endOf(record) - time) / DAY, any: any.length, round: round.length, told: told.length }));
}

const mean = (l: readonly number[]) => l.reduce((a, b) => a + b, 0) / l.length;
const percent = (x: number) => `${Math.round(100 * x)}%`;
/** Nothing tells the payments that are left from the refill, so the first guess is any of them. */
const right = (l: readonly Found[], by: "any" | "round" | "told") => `${[1, 3].map((n) => percent(mean(l.map((x) => Math.min(1, n / (1 + x[by])))))).join(" / ")}, ${mean(l.map((x) => x[by])).toFixed(1)} others`;

const work = workerData as { record: PublicRecord; forward?: Plan[] } | null;
if (work?.forward) {
  const answers: Found[][] = [];
  for (const plan of work.forward) answers.push(await forward(work.record, plan));
  parentPort!.postMessage(answers.flat());
} else if (process.argv[1]?.endsWith("attack-forward.ts")) {
  const file = process.argv[2];
  const record = onlyUsdt(file ? parsePublicRecord(JSON.parse(await readFile(file, "utf8"))) : await fetchPublicRecord(LIVE));
  const plans: Plan[] = Array.from({ length: PEOPLE }, (_, person) => [7, 14].flatMap((days) => PUT_IN.map((putIn) => ({ person, days, putIn })))).flat();
  const cores = availableParallelism();
  const all = (await Promise.all(Array.from({ length: cores }, (_, k) => new Promise<Found[]>((done, fail) => {
    new Worker(new URL(import.meta.url), { workerData: { record, forward: plans.filter((_, i) => i % cores === k) } }).once("message", done).once("error", fail);
  })))).flat();
  console.log("Somebody knows the savings wallet and looks for the small one. First guess right / right one among three, and how many other payments are left, in the refills that the app lets through, after one or two weeks.\n");
  const show = (name: string, l: readonly Found[]) => l.length && console.log(`${name}, ${l.length} cases. Any payment that fits the deposit: ${right(l, "any")}. Only the sums that the app pays: ${right(l, "round")}. Only when it said go: ${right(l, "told")}`);
  for (const putIn of PUT_IN) show(`${putIn} USDT in`, all.filter((x) => x.putIn === putIn));
  show("Together", all);
  console.log();
  for (let from = 30; from > 0; from -= 5) show(`Refilled ${from} to ${from - 5} days before the record ends`, all.filter((x) => x.ago <= from && x.ago > from - 5));
}
