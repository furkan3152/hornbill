/** Where our own user stands on the list of somebody who has read the pool's whole public record and wants a name. */
import { describe, expect, it } from "vitest";
import { type Paid, deal } from "../src/core/crowd.ts";
import { FAR } from "../src/core/config.ts";
import { counts } from "../src/core/guess.ts";
import type { PublicDeposit, Spend } from "../src/core/record.ts";

const A = "0xpool";
const E = 10n ** 18n;
const [HOUR, DAY] = [3_600, 86_400];
const NOW = 200 * DAY;
const units = (n: number) => BigInt(Math.round(n * 1e6)) * 10n ** 12n;
/** `ago`: in days. */
const put = (from: string, n: number, ago: number): PublicDeposit => ({ from, asset: A, shares: units(n), time: Math.round(NOW - ago * DAY), takenBack: false, commitment: `${from} ${ago}` });
/** Somebody who paid everything out an hour after it went in, for all to see. That tells the attacker how long people wait. */
const quick = [put("quick", 77.7, 90)];
const spends: Spend[] = [{ asset: A, shares: units(77.7), time: NOW - 90 * DAY + HOUR, outputs: [] }];
const many = (n: number, usdt: number, from: number, step = 1) => Array.from({ length: n }, (_, i) => put(`w${i} ${usdt}`, usdt, from - i * step));

/** What the app says about a refill of 20 USDT now, or of another size. */
async function ask(others: PublicDeposit[], mine: PublicDeposit[], o: { paid?: Paid[]; since?: number; put?: bigint; usdt?: 10 | 20 | 50; unknown?: true } = {}) {
  const deposits = [...(o.unknown ? [] : quick), ...others, ...mine];
  const d = await deal({ deposits, spends: o.unknown ? [] : spends, ragequits: [], asset: A, own: o.paid ?? [] });
  return counts(d, { deposits, asset: A, rate: E, now: NOW, paid: o.paid ?? [], me: "ME", poolShares: 1_000_000n * E, since: o.since, put: o.put })[o.usdt ?? 20];
}

describe("the list of suspects", () => {
  it("begins with whoever put money in last", async () => {
    // Nine people with less money, but they came long ago.
    expect(await ask(many(9, 200, 60), [put("me", 500, 1 / 24)])).toMatchObject({ place: 1, by: "time" });
    // Now they came in after us, and so they are suspected first.
    expect(await ask(many(9, 200, 10), [put("me", 500, 12)])).toMatchObject({ place: 10, enough: null });
  });
  it("goes by the newest money also when nobody could be seen paying yet", async () => {
    expect(await ask(many(9, 200, 60), [put("me", 500, 1)], { unknown: true })).toMatchObject({ place: 1, by: "time" });
    expect(await ask(many(9, 200, 10), [put("me", 500, 12)], { unknown: true })).toMatchObject({ place: 10 });
  });
  it("begins with whoever put in the least, and no waiting changes that", async () => {
    const rich = many(9, 900, 10);
    expect(await ask(rich, [put("me", 50, 12)])).toMatchObject({ place: 1, by: "amount", enough: Infinity });
    expect(await ask(rich, [put("me", 950, 12)])).toMatchObject({ place: 10, enough: null });
  });
  it("has nobody on it who could not have paid, or who came in too late", async () => {
    const poor = many(9, 15, 10);
    expect(await ask(poor, [put("me", 500, 12)])).toMatchObject({ place: 1 });
    expect(await ask(poor, [put("me", 500, 12)], { usdt: 10 })).toMatchObject({ place: 10 });
    // Those who came in after the first refill could not have made it.
    expect(await ask(many(9, 200, 10), [put("me", 500, 12)], { paid: [{ time: NOW - 11 * DAY, shares: units(20) }] })).toMatchObject({ place: 1 });
  });
  it("counts all refills of one small wallet together", async () => {
    const [d, me] = [many(9, 60, 10, 0.1), [put("me", 500, 12)]];
    expect(await ask(d, me, { paid: [{ time: NOW - DAY, shares: units(20) }] })).toMatchObject({ place: 10 });
    expect(await ask(d, me, { paid: [1, 2, 3].map((n) => ({ time: NOW - n * DAY, shares: units(20) })) })).toMatchObject({ place: 1, enough: Infinity });
  });
  it("knows our own money before the public record shows it", async () => {
    const o = { since: NOW - 60, put: units(100) };
    expect(await ask(many(9, 900, 10), [], o)).toMatchObject({ place: 1 });
    // It counts as new money, however long the rest has been in.
    expect(await ask(many(9, 900, 10), [put("me", 950, 12)], o)).toMatchObject({ place: 1, by: "time" });
    expect(await ask(many(9, 60, 10), [], { ...o, since: NOW - 12 * DAY })).toMatchObject({ place: 10 });
  });
});

describe("when to come back", () => {
  it("is the day on which enough have come in ahead of us, if people come as they did in the last month", async () => {
    // Every three days one of them, the first 29 days ago: so the next would come tomorrow.
    const d = many(9, 100, 29, 3);
    const { place, enough } = await ask(d, [put("me", 500, 1 / 24)]);
    expect(place).toBe(1);
    expect((enough! - NOW) / DAY).toBeCloseTo(1 + 3 * (FAR - 2), 0);
  });
  it("is never when nobody comes, or only people with more money than ours", async () => {
    expect(await ask(many(9, 100, 80), [put("me", 500, 1 / 24)])).toMatchObject({ enough: Infinity });
    expect(await ask(many(9, 900, 29, 3), [put("me", 50, 1 / 24)])).toMatchObject({ enough: Infinity });
  });
  it("is never after a first refill: whoever comes later could not have made that one", async () => {
    expect(await ask(many(9, 100, 29, 3), [put("me", 500, 1)], { paid: [{ time: NOW - HOUR, shares: units(20) }] })).toMatchObject({ enough: Infinity });
  });
});
