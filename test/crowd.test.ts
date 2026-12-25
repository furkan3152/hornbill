import { describe, expect, it } from "vitest";
import { type Paid, crowd, deal, matches, suspects } from "../src/core/crowd.ts";
import type { PublicDeposit, Ragequit, Spend } from "../src/core/record.ts";

const A = "0xpool";
const E = 10n ** 18n;
const units = (n: number) => BigInt(Math.round(n * 1e6)) * 10n ** 12n;
const put = (from: string, n: number, time: number, takenBack = false): PublicDeposit => ({ from, asset: A, shares: units(n), time, takenBack, commitment: `${from} ${time}` });
const out = (n: number, time: number, outputs: string[] = []): Spend => ({ asset: A, shares: units(n), time, outputs });
const paid = (n: number, time: number): Paid => ({ shares: units(n), time });
const PLENTY = 1_000_000n * E;

const left = (d: PublicDeposit[], s: Spend[]) => matches(d, s, A).flatMap((m) => m.deposits.map((x) => x.from)).sort();
const ask = async (deposits: PublicDeposit[], spends: Spend[], refills: Paid[], me = "me", poolShares = PLENTY, ragequits: Ragequit[] = []) =>
  crowd(await deal({ deposits, spends, ragequits, asset: A, own: refills }), { paid: refills, me, poolShares });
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
  it("are looked for quickly, however many deposits a stranger makes to hold everybody up", () => {
    // 100 deposits of about 10, and sums of them that almost fit. Trying every group of five would take an hour.
    const many = Array.from({ length: 100 }, (_, i) => put("stranger", 10 + i / 1_000, i));
    const from = performance.now();
    expect(left([...many, put("a", 40, 1)], [out(40, 200), ...Array.from({ length: 60 }, (_, i) => out(30.5 + i / 7, 201 + i))])).toContain("a");
    // Nor by 1,500 payments, of which any two could belong together.
    const [others, theirs] = [Array.from({ length: 500 }, (_, i) => put(`w${i}`, 90 + i / 13, i)), Array.from({ length: 1_500 }, (_, i) => out(20 + i / 17, 600 + i))];
    left(others, theirs);
    expect(performance.now() - from).toBeLessThan(10_000);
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
  it("counts only whoever has one deposit large enough for each refill, because a refill spends one note", async () => {
    const d = [put("small", 30, 1), put("small", 31, 1), put("small", 32, 1), put("large", 100, 1), put("me", 200, 3), put("late", 20, 1), put("late", 25, 2), put("late", 80, 5)];
    expect(await ask(d, [], [paid(40, 4)])).toEqual(all(1));
    // Two refills may come out of two deposits.
    expect(await ask(d, [], [paid(28, 4), paid(28, 4)])).toEqual(all(2));
    // A deposit that somebody visibly took out whole is no longer there.
    expect(await ask([...d, put("small", 77, 1)], [out(77, 2)], [paid(40, 4)])).toEqual(all(1));
  });
  it("never leaves out whoever paid, also when other payments came out of the same deposit before", async () => {
    const d = [put("me", 100, 1), put("me", 45, 1), put("a", 150, 1), put("b", 160, 1)];
    const refills = [paid(60, 3), paid(35, 4), paid(44, 5)];
    const dealt = await deal({ deposits: d, spends: refills.slice(0, 2).map((p) => ({ ...p, asset: A, outputs: [] })), ragequits: [], asset: A, own: refills.slice(0, 2) });
    const { possible, histories } = suspects(dealt, refills);
    expect([possible, ...histories].every((l) => l.some((p) => p.includes("me")))).toBe(true);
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
