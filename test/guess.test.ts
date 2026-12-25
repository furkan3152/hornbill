/** Where our own user stands on the list of somebody who has read the pool's whole public record and wants a name. */
import { describe, expect, it } from "vitest";
import { type Paid, deal } from "../src/core/crowd.ts";
import { FAR, FEE_SHARES } from "../src/core/config.ts";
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
async function ask(others: PublicDeposit[], mine: PublicDeposit[], o: { paid?: Paid[]; since?: number; put?: bigint; has?: { shares: bigint }[]; usdt?: 10 | 20 | 50 | 100; unknown?: true; gone?: PublicDeposit[] } = {}) {
  const deposits = [...(o.unknown ? [] : quick), ...others, ...mine];
  const out = (o.gone ?? []).map((x) => ({ asset: A, shares: x.shares, time: x.time + HOUR, outputs: [] }));
  const d = await deal({ deposits, spends: o.unknown ? [] : [...spends, ...out], ragequits: [], asset: A, own: o.paid ?? [] });
  return counts(d, { rate: E, now: NOW, paid: o.paid ?? [], me: "ME", poolShares: 1_000_000n * E, since: o.since, put: o.put, has: o.has })[o.usdt ?? 20];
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
  it("never crosses us out, also when we joined our notes in another app or were paid inside the pool", async () => {
    const mine = [put("me", 60, 90), put("me", 60, 91), put("me", 60, 92)];
    expect(await ask(many(9, 900, 80), mine, { usdt: 100, has: [{ shares: units(179) }] })).toMatchObject({ place: 1, by: "amount" });
    expect(await ask(many(9, 900, 80), [put("me", 60, 90)], { usdt: 100, has: [{ shares: units(179) }] })).toMatchObject({ place: 1, by: "amount" });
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
  it("counts on no more newcomers than would still be there: of the last month's, those who are", async () => {
    // The same nine, but every other one has paid everything out again. So the third that helps comes nine days later.
    const d = many(9, 100, 29, 3).map((x, i) => ({ ...x, shares: x.shares + units(i / 3) }));
    const { place, enough } = await ask(d, [put("me", 500, 1 / 24)], { gone: d.filter((_, i) => i % 2 === 0) });
    expect(place).toBe(1);
    expect((enough! - NOW) / DAY).toBeCloseTo(4 + 6 * (FAR - 2), 0);
  });
  it("is not named when nobody comes, or only people with more money than ours", async () => {
    expect(await ask(many(9, 100, 80), [put("me", 500, 1 / 24)])).toMatchObject({ enough: Infinity });
    expect(await ask(many(9, 900, 29, 3), [put("me", 50, 1 / 24)])).toMatchObject({ enough: Infinity });
  });
  it("is not named after a first refill: whoever comes later could not have made that one", async () => {
    expect(await ask(many(9, 100, 29, 3), [put("me", 500, 1)], { paid: [{ time: NOW - HOUR, shares: units(20) }] })).toMatchObject({ enough: Infinity });
  });
});

describe("how many refills one small wallet can take", () => {
  // One a week, and the last a week ago. None of them is in the record.
  const soon = (n: number, usdt = 20) => Array.from({ length: n }, (_, i) => ({ time: NOW - (n - i) * 7 * DAY, shares: units(usdt) + FEE_SHARES }));
  it("goes down with those who would not have had enough for all of them", async () => {
    // 20 USDT cost 20.047. Nine can pay once, seven twice, six three times and three four times.
    const others = [30, 35, 45, 65, 65, 65, 100, 130, 300].map((usdt, i) => put(`w${i}`, usdt, 80 - i));
    const mine = [put("me", 500, 90)];
    expect(await ask(others, mine)).toMatchObject({ place: 10, lasts: 3 });
    // The refills it has had count as well.
    expect(await ask(others, mine, { paid: soon(1) })).toMatchObject({ place: 8, lasts: 2 });
    expect(await ask(others, mine, { paid: soon(2) })).toMatchObject({ place: 7, lasts: 1 });
    expect(await ask(others, mine, { paid: soon(3) })).toMatchObject({ place: 4, lasts: 1 });
  });
  it("is one when all the others are new: a week ago the same refill would have stood out", async () => {
    expect(await ask(many(9, 200, 5, 0.1), [put("me", 500, 6)])).toMatchObject({ place: 10, lasts: 1 });
  });
  it("is none when this one does not hide either", async () => {
    expect(await ask(many(9, 900, 60), [put("me", 950, 1 / 24)])).toMatchObject({ place: 1, lasts: 0 });
  });
  it("is not counted further than six, and wants one more to hide behind for each", async () => {
    expect(await ask(many(9, 900, 80), [put("me", 950, 90)])).toMatchObject({ place: 10, lasts: 6 });
    expect(await ask(many(5, 900, 80), [put("me", 950, 90)])).toMatchObject({ place: 6, lasts: 3 });
  });
  it("is no more than the money is enough for, with the fees and what always stays behind", async () => {
    // The others could pay 50 USDT twice, and so could we if nothing had to stay.
    const others = many(9, 100.5, 80);
    expect(await ask(others, [put("me", 101, 90)], { usdt: 50 })).toMatchObject({ place: 10, lasts: 1 });
    expect(await ask(others, [put("me", 101.1, 90)], { usdt: 50 })).toMatchObject({ lasts: 2 });
    expect(await ask(others, [put("me", 101.1, 90)], { usdt: 50, paid: soon(1, 50) })).toMatchObject({ lasts: 1 });
    // Most of it went to another small wallet. No refill is paid out of two notes.
    expect(await ask(many(9, 200, 80), [put("me", 500, 90)], { has: [{ shares: units(45) }, { shares: units(22) }, { shares: units(20.5) }] })).toMatchObject({ lasts: 3 });
  });
});
