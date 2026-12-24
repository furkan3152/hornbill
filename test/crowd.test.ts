import { describe, expect, it } from "vitest";
import { type Paid, counts, crowd, deal, matches, perDay, suspects } from "../src/core/crowd.ts";
import type { PublicDeposit, Ragequit, Spend } from "../src/core/record.ts";

const A = "0xpool";
const E = 10n ** 18n;
const units = (n: number) => BigInt(Math.round(n * 1e6)) * 10n ** 12n;
const put = (from: string, n: number, time: number, takenBack = false): PublicDeposit => ({ from, asset: A, shares: units(n), time, takenBack, commitment: `${from} ${time}` });
const out = (n: number, time: number, outputs: string[] = []): Spend => ({ asset: A, shares: units(n), time, outputs });
const paid = (n: number, time: number): Paid => ({ shares: units(n), time });
const PLENTY = 1_000_000n * E;

const left = (d: PublicDeposit[], s: Spend[]) => matches(d, s, A).flatMap((m) => m.deposits.map((x) => x.from)).sort();
const whole = async (deposits: PublicDeposit[], spends: Spend[], refills: Paid[], me = "me", poolShares = PLENTY, ragequits: Ragequit[] = []) =>
  crowd(await deal({ deposits, spends, ragequits, asset: A, own: refills }), { paid: refills, me, poolShares });
const ask = async (...o: Parameters<typeof whole>) => {
  const { alike, ...c } = await whole(...o);
  return c;
};
/** Nobody in these put money in after "me". */
const all = (n: number) => ({ after: 0, likely: n, most: n });

describe("payments that give their sender away", () => {
  it("is one that takes out a deposit whole, or all but the dust 0xbow's app leaves", () => {
    expect(left([put("a", 40, 1), put("b", 55, 1)], [out(40, 2)])).toEqual(["a"]);
    expect(left([put("a", 40, 1)], [out(39.9996, 2)])).toEqual(["a"]);
    expect(left([put("a", 40, 1)], [out(39.99, 2)])).toEqual([]);
  });
  it("is not one made before the deposit, in another coin, or for a deposit taken back in public", () => {
    expect(left([put("a", 40, 3)], [out(40, 2)])).toEqual([]);
    expect(left([put("a", 40, 1)], [{ ...out(40, 2), asset: "0xother" }])).toEqual([]);
    expect(left([put("a", 40, 1, true)], [out(40, 2)])).toEqual([]);
  });
  it("can be two payments, or one for several deposits of a wallet", () => {
    expect(left([put("a", 40, 1)], [out(15, 2), out(25, 3)])).toEqual(["a"]);
    expect(left([put("a", 40, 1), put("a", 12, 1), put("b", 52.5, 1)], [out(52, 2)])).toEqual(["a", "a"]);
  });
  it("joins two wallets that empty into one large payment, and nobody else", async () => {
    const d = [put("a", 7000, 1), put("b", 6500, 1), put("c", 10, 1), put("e", 13490, 1)];
    expect(left(d, [out(13499.98, 2)])).toEqual(["a", "b"]);
    const { people } = await deal({ deposits: d, spends: [out(13499.98, 2)], ragequits: [], asset: A, own: [] });
    expect(people.map((p) => [...p].sort())).toContainEqual(["a", "b"]);
    expect(people).toHaveLength(3);
  });
});

describe("how many others could have sent all refills of a pocket", () => {
  it("counts all refills together, and only money that was there before each", async () => {
    const d = [put("me", 100, 1), put("a", 60, 1), put("b", 101, 1), put("c", 500, 5)];
    expect(await ask(d, [], [paid(50, 3)])).toEqual(all(2));
    expect(await ask(d, [], [paid(50, 3), paid(50, 6)])).toEqual(all(1));
    expect(await ask(d, [], [paid(50, 6), paid(50, 7)])).toEqual({ after: 1, likely: 2, most: 2 });
  });
  it("leaves out you, whoever took the money back, and whoever visibly left", async () => {
    const d = [put("Me", 100, 1), put("a", 60, 1, true), put("b", 60, 1), put("c", 70, 1)];
    expect(await ask(d, [out(60, 2)], [paid(50, 3)], "mE")).toEqual(all(1));
  });
  it("deals the pool's other payments out, because they were somebody's", async () => {
    // One of the three made it, and has too little left. An attacker who only looks for exact sums still counts both others.
    const d = [put("me", 100, 1), put("a", 101, 1), put("b", 102, 1)];
    const c = await ask(d, [out(90, 2)], [paid(50, 3)]);
    expect(c).toEqual({ after: 0, likely: 1, most: 2 });
  });
  it("does not deal your own refills to others", async () => {
    const d = [put("me", 100, 1), put("a", 101, 1), put("b", 102, 1)];
    const made = [out(50, 2), out(40, 3)];
    expect(await ask(d, made, [paid(50, 2), paid(40, 3)])).toEqual(all(2));
  });
  it("never counts more people than the pool still has money for", async () => {
    const d = [put("me", 100, 1), ...Array.from({ length: 9 }, (_, i) => put(`w${i}`, 200 + i, 1))];
    expect(await ask(d, [], [paid(50, 3)], "me", 160n * E)).toEqual(all(2));
    expect(await ask(d, [], [paid(50, 3)], "me", 40n * E)).toEqual(all(0));
  });
  it("says nobody when nobody else is there", async () => {
    expect(await ask([put("me", 100, 1)], [], [paid(50, 3)])).toEqual(all(0));
    expect(await ask([], [], [paid(50, 3)])).toEqual(all(0));
  });
});

describe("how many of them came in after you", () => {
  // Most people pay soon after they put money in, so whoever came in last is suspected first.
  it("counts those who put money in after your last deposit and before the refill", async () => {
    const d = [put("a", 100, 1), put("me", 100, 2), put("b", 100, 3), put("c", 100, 4), put("e", 100, 9)];
    expect(await ask(d, [], [paid(50, 5)])).toEqual({ after: 2, likely: 3, most: 3 });
    // More money of your own puts you last again.
    expect(await ask([...d, put("me", 100, 4)], [], [paid(50, 5)])).toEqual({ after: 0, likely: 3, most: 3 });
  });
  it("counts somebody who was there before and put in more", async () => {
    const d = [put("a", 100, 1), put("me", 100, 2), put("a", 15, 3)];
    expect(await ask(d, [], [paid(50, 5)])).toEqual({ after: 1, likely: 1, most: 1 });
  });
  it("is settled by the first refill: whoever came later could not have sent that one", async () => {
    const d = [put("me", 100, 1), put("a", 100, 2), put("b", 100, 4), put("c", 100, 4)];
    expect(await ask(d, [], [paid(20, 3), paid(20, 5)])).toEqual({ after: 1, likely: 1, most: 1 });
  });
  it("takes your word for a deposit the public record does not show yet", async () => {
    const d = [put("a", 100, 1), put("b", 100, 3)];
    const dealt = await deal({ deposits: d, spends: [], ragequits: [], asset: A, own: [] });
    expect(crowd(dealt, { paid: [paid(50, 5)], me: "me", poolShares: PLENTY, since: 2 })).toMatchObject({ after: 1 });
    expect(crowd(dealt, { paid: [paid(50, 5)], me: "me", poolShares: PLENTY, since: 4 })).toMatchObject({ after: 0 });
    // Without either nobody can be said to have come later.
    expect(crowd(dealt, { paid: [paid(50, 5)], me: "me", poolShares: PLENTY })).toMatchObject({ after: 0 });
  });
});

describe("how many of those put in as little as you", () => {
  // A small payment comes out of little money sooner than out of much, so whoever put in little is suspected first.
  it("counts the ones who came in after you and never had more in the pool than Hornbill allows", async () => {
    const d = [put("small before", 60, 1), put("me", 100, 2), put("small", 60, 3), put("rich", 9_000, 3), put("twice", 200, 3), put("twice", 200, 4), put("too small", 15, 4), put("late", 60, 9)];
    expect(await whole(d, [], [paid(50, 5)])).toEqual({ after: 3, alike: 1, likely: 4, most: 4 });
  });
  it("counts somebody whose large money has visibly left", async () => {
    const d = [put("me", 100, 1), put("a", 9_000, 2), put("a", 60, 3)];
    expect(await whole(d, [], [paid(50, 9)])).toMatchObject({ after: 1, alike: 0 });
    expect(await whole(d, [out(9_000, 4)], [paid(50, 9)])).toMatchObject({ after: 1, alike: 1 });
  });
});

// What is taken back names the payment that left it over, and so who made that payment.
const back = (from: string, n: number, time: number, commitment: string): Ragequit => ({ from, asset: A, shares: units(n), time, commitment, nullifier: `5${commitment}` });
describe("money that somebody took back in public after paying in private", () => {
  it("fixes who made that payment, also for somebody who only crosses out what is plain", async () => {
    const d = [put("me", 100, 1), put("a", 100, 1), put("b", 100, 1)];
    const s = [out(35, 2, ["7"])];
    // Before: a or b could have made it, and either has enough left for 50.
    expect(await ask(d, s, [paid(50, 9)])).toEqual(all(2));
    // a took the rest of 65 back, so a paid the 35 and has nothing left.
    expect(await ask(d, s, [paid(50, 9)], "me", PLENTY, [back("a", 65, 3, "7")])).toEqual(all(1));
    // Only 20 of it: 45 are still there, too little for 50 and enough for 40.
    expect(await ask(d, s, [paid(50, 9)], "me", PLENTY, [back("a", 20, 3, "7")])).toEqual(all(1));
    expect(await ask(d, s, [paid(40, 9)], "me", PLENTY, [back("a", 20, 3, "7")])).toEqual(all(2));
  });
  it("says nothing about a transfer inside the pool, where the rest may belong to whoever got it", async () => {
    const d = [put("me", 100, 1), put("a", 100, 1), put("b", 100, 1)];
    const fee = [out(0.04, 2, ["7", "8"])];
    const { histories, people } = await deal({ deposits: d, spends: fee, ragequits: [back("b", 30, 3, "7")], asset: A, own: [] });
    const payers = new Set(histories.map((h) => people[h.findIndex((l) => l.some((p) => p.amount < 1))]![0]));
    expect(payers.size).toBeGreaterThan(1);
  });
});

it("counts nobody once your own refill has been named that way", async () => {
  const d = [put("me", 100, 1), put("a", 100, 1), put("b", 100, 2)];
  const r = [back("me", 40, 9, "7")];
  expect(await ask(d, [out(50, 3, ["7"])], [paid(50, 3)], "me", PLENTY, r)).toEqual(all(0));
});

describe("when it is worth coming back", () => {
  it("follows how many people put enough in lately", () => {
    const now = 100 * 86_400;
    const day = (n: number) => now - n * 86_400;
    // Ten people in thirty days, and one of them twice. Small deposits and old ones do not count, nor do yours.
    const d = [...Array.from({ length: 10 }, (_, i) => put(`w${i}`, 50, day(1 + 2 * i))), put("w1", 60, day(5)), put("x", 5, day(2)), put("y", 50, day(40)), put("me", 50, day(3))];
    expect(perDay({ deposits: d, asset: A, me: "ME", least: units(20), now })).toBeCloseTo(10 / 30);
    expect(perDay({ deposits: [], asset: A, me: "me", least: 1n, now })).toBe(0);
  });
  it("is never again after a first refill, because whoever comes later could not have sent that one", async () => {
    const now = 100 * 86_400;
    const deposits = [put("me", 100, now - 86_400), ...Array.from({ length: 12 }, (_, i) => put(`w${i}`, 200, now - (2 + 2 * i) * 86_400))];
    const d = await deal({ deposits, spends: [], ragequits: [], asset: A, own: [] });
    const ask = (paid: Paid[]) => counts(d, { deposits, asset: A, rate: E, now, paid, me: "me", poolShares: PLENTY })[20];
    // Twelve people in thirty days: five of them take twelve and a half.
    expect(ask([])).toMatchObject({ after: 0, enough: now + 12.5 * 86_400 });
    expect(ask([paid(20, now - 60)])).toMatchObject({ after: 0, enough: Infinity });
  });
});

describe("against a pool where the truth is known", () => {
  // Everybody pays only from their own money, at random moments, the way people do.
  function pool(seed: number) {
    let x = seed;
    const roll = () => ((x = (x * 48271) % 2147483647) / 2147483647);
    const has = new Map<string, number>();
    const deposits: PublicDeposit[] = [];
    const spends: (Spend & { by: string })[] = [];
    for (let time = 1; time < 400; time++) {
      const who = `w${Math.floor(roll() * 40)}`;
      if (roll() < 0.4) {
        const n = [20, 50, 100, 300, 1000][Math.floor(roll() * 5)]! + roll();
        deposits.push(put(who, n, time));
        has.set(who, (has.get(who) ?? 0) + n);
      } else {
        const n = [10, 20, 50, 100, 200][Math.floor(roll() * 5)]! + roll() / 10;
        if ((has.get(who) ?? 0) < n) continue;
        spends.push({ ...out(n, time), by: who });
        has.set(who, has.get(who)! - n);
      }
    }
    return { deposits, spends };
  }
  it("keeps the true sender among the suspects, and gives the same answer twice", async () => {
    let kept = 0;
    let all = 0;
    for (const seed of [11, 23, 57]) {
      const { deposits, spends } = pool(seed);
      const by = new Map<string, Spend[]>();
      for (const s of spends) by.set(s.by, [...(by.get(s.by) ?? []), s]);
      for (const [who, theirs] of [...by].filter(([, l]) => l.length >= 2).slice(0, 4)) {
        const refills = theirs.slice(-2).map(({ shares, time }) => ({ shares, time }));
        const d = await deal({ deposits, spends, ragequits: [], asset: A, own: refills });
        const { possible, histories } = suspects(d, refills);
        expect(possible.length).toBeGreaterThan(0);
        kept += histories.filter((h) => h.some((p) => p.includes(who))).length / histories.length;
        all++;
        if (all % 4 !== 1) continue;
        const again = await deal({ deposits, spends, ragequits: [], asset: A, own: refills });
        expect(crowd(again, { paid: refills, me: who, poolShares: PLENTY })).toEqual(crowd(d, { paid: refills, me: who, poolShares: PLENTY }));
      }
    }
    expect(all).toBeGreaterThan(8);
    expect(kept / all).toBeGreaterThan(0.6);
  });
});
