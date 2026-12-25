/** The attack on made-up users, among the real people of the pool's record of 23 December 2026. */
import { expect, it } from "vitest";
import { type Day, onAverage, right } from "../scripts/attack-days.ts";
import { goes, later } from "../scripts/attack-forward.ts";
import { NAMED, daytime, fits, named, once, paired, priceAt, roundOnes, together, twice, within, zones } from "../scripts/attack-more.ts";
import { type Case, attack, deposit, endOf, inARow, letThrough, lived, onlyUsdt, rank, refill } from "../scripts/attack.ts";
import { FAR, PP_USDT, REFILLS } from "../src/core/config.ts";
import { deal, dice } from "../src/core/crowd.ts";
import { type Count, byClock, bySize, traces } from "../src/core/guess.ts";
import { parsePublicRecord } from "../src/core/record.ts";
import snapshot from "./fixtures/record.json";

const record = parsePublicRecord(snapshot);
const E = 10n ** 18n;
const HOUR = 3_600;
const NOW = Date.parse("2026-12-23T12:00:00Z") / 1000;
const clock = byClock((await deal({ ...record, asset: PP_USDT, own: [] })).waits);

/** Who could have paid 20 shares now, if "me" put in 100 at each of these times. */
async function ask(...times: number[]) {
  const mine = times.map((time) => ({ from: "me", asset: PP_USDT, shares: 100n * E, time, commitment: `mine ${time}`, takenBack: false }));
  return traces(await deal({ ...record, deposits: [...record.deposits, ...mine], asset: PP_USDT, own: [] }), [{ time: NOW, shares: 20n * E }]);
}
const names = (l: ReturnType<typeof rank>) => l.flatMap((t) => t.who);
const first = () => 0;
const some = (who: string, could: number, left: number) => ({ who: [who], could, left, wait: HOUR });

it("suspects whoever put money in an hour before, ahead of everybody else", async () => {
  const l = rank(await ask(NOW - HOUR), clock, first);
  expect(l[0]!.who).toEqual(["me"]);
  expect(l.length).toBeGreaterThan(5);
});

it("never suspects money that came in after the payment", async () => {
  const late = await ask(NOW + 1);
  for (const rule of [clock, bySize]) {
    expect(rank(late, rule, first).length).toBeGreaterThan(5);
    expect(names(rank(late, rule, first))).not.toContain("me");
  }
  // Whoever was there before looks no newer and no richer for it.
  const again = await ask(NOW - 50 * HOUR, NOW + 1);
  expect(again.find((t) => t.who.includes("me"))).toMatchObject({ wait: 50 * HOUR, left: 100 });
});

it("goes from little money to much when it goes by the size, and leaves out who has none", () => {
  expect(names(rank([some("rich", 1, 9_000), some("spent", 0, 30), some("small", 1, 50)], bySize, first))).toEqual(["small", "rich"]);
});

it("puts people who look just alike in any order, not the right one first", () => {
  const rolls = [0.9, 0.1, 0.5];
  expect(names(rank([some("me", 1, 50), some("one", 1, 50), some("two", 1, 50), some("rich", 1, 9_000)], bySize, () => rolls.shift() ?? 0))).toEqual(["one", "two", "me", "rich"]);
});

it("finds people like ours among the likely ones when more of them use the app", async () => {
  const around = async (more: number) => (await Promise.all([10, 30, 50].map((person) => attack(record, { person, days: 7, putIn: 500, more })))).flat().filter((c) => c.usdt === 20);
  const [now, then] = [await around(0), await around(25)];
  // Some of the 25 came in too late or have spent what they had.
  then.forEach((c, i) => {
    expect(c.alike - now[i]!.alike).toBeGreaterThan(5);
    expect(c.alike - now[i]!.alike).toBeLessThanOrEqual(25);
    expect(c.shown).toBeGreaterThan(now[i]!.shown);
  });
  const places = (l: typeof now, list: "size" | "waited") => l.reduce((a, c) => a + c[list], 0);
  expect(places(then, "size")).toBeGreaterThan(places(now, "size"));
  // Whoever knows how long they all wait has fewer of them to choose from.
  expect(places(then, "waited")).toBeLessThan(places(then, "size"));
  // Whoever can open everybody else's account one day crosses them out. Alone, ours is found at once.
  expect(now.map((c) => c.opened)).toEqual([1, 1, 1]);
  then.forEach((c) => expect(c.opened).toBeLessThanOrEqual(26));
  expect(then.reduce((a, c) => a + c.opened, 0)).toBeGreaterThan(3);
});

it("asks whoever knows our rules about the same refills as everybody else", () => {
  const made = (days: number, putIn: number, shown: number) => ({ days, putIn, shown }) as Case;
  const [soon, week, early, small] = [made(1, 500, 9), made(7, 500, 4), made(14, 500, 3), made(14, 50, 12)];
  expect(letThrough([soon, week, early, small])).toEqual([week, small]);
});

it("puts wallets first that have sent as few transactions as a refill wallet, for whoever looks at that too", async () => {
  const plan = { person: 30, days: 7, putIn: 500 };
  const [plain, alone, all] = [await attack(record, plan), await attack(record, plan, new Set()), await attack(record, plan, new Set(record.deposits.map((d) => d.from.toLowerCase())))];
  expect(plain.some((c) => c.rules > 1)).toBe(true);
  // Nobody else looks like one, so ours is the first suspect. When all others do, the look says nothing.
  expect(alone.map((c) => c.look)).toEqual(alone.map(() => 1));
  expect(all.map((c) => c.look)).toEqual(all.map((c) => c.rules));
  // The other lists do not change.
  expect(alone.map(({ look, ...c }) => c)).toEqual(plain.map(({ look, ...c }) => c));
});

it("looks once a day until the app says go, and then refills in its rhythm until the app says stop", async () => {
  // The app says go from the third day on, lets two refills through and promises one.
  const says = async (day: number, paid: readonly number[]) => ({ place: day < 3 ? 1 : FAR + 1 - paid.length, lasts: day < 3 || paid.length > 1 ? 0 : 1 }) as Count;
  const weekly = { from: FAR, day: (n: number) => 7 * n };
  expect(await inARow(says, weekly, 60)).toEqual({ waited: 3, promised: 1, passed: 2, open: false });
  // Nobody knows how it goes on after the last day of the record.
  expect(await inARow(says, weekly, 9)).toEqual({ waited: 3, promised: 1, passed: 1, open: true });
  expect(await inARow(says, weekly, 2)).toBe(null);
  expect(await inARow(says, { ...weekly, from: FAR + 2 }, 60)).toBe(null);
});

const refilled = (since: number, others: Day["others"], ago = 1): Day => ({ putIn: 500, usdt: 20, ago, since, waited: 7 + since, others, could: 1 });

it("looks first at those whom the app told to go as long ago as people wait", () => {
  // One was told to go today as well, one three days ago, one is long past it and one had the money for certain.
  const others = [[1, 0], [1, 3], [1, 40]] as Day["others"];
  expect(right(refilled(0, others), 0, 0)).toBe(1 / 2);
  expect(right(refilled(5, others), 1, 10)).toBe(1 / 2);
  expect(right(refilled(5, others), 0, 0)).toBe(0);
  expect(right(refilled(5, []), 1, 10)).toBe(1);
  // Whoever hardly had the money comes later.
  expect(right(refilled(5, [[0.5, 3]]), 1, 10)).toBe(1);
});

it("counts every day of the record the same, and leaves out the refills on which the app said wait", () => {
  const l = [refilled(1, []), refilled(2, [[1, 1]]), refilled(3, [[1, 1]], 2), refilled(4, null, 3), refilled(12, [], 4)];
  expect(onAverage(l, 1, 10)).toEqual({ cases: 3, right: (0.75 + 0.5) / 2, waited: 9, still: 3 / 4 });
});

it("gives the same numbers for the same record", async () => {
  const once = () => attack(record, { person: 7, days: 1 / 24, putIn: 50 });
  const cases = await once();
  expect(cases.map((c) => c.usdt)).toEqual(REFILLS.filter((r) => r < 50));
  expect(cases[0]).toMatchObject({ clock: 1, shown: 1, named: true });
  expect(await once()).toEqual(cases);
});

const sold = (from: string, usdt: number, time = NOW) => ({ from, asset: PP_USDT, shares: BigInt(Math.round((usdt / priceAt(time)) * 1e6)) * 10n ** 12n, time, commitment: from, takenBack: false });
it("tells a round sum put in from any other by the price of a share on that day", () => {
  expect(roundOnes([sold("fifty", 50), sold("thousand", 1_000, NOW - 40 * 24 * HOUR), sold("near", 499.8), sold("odd", 487.36), sold("ten", 10), sold("more", 1_050)])).toEqual(new Set(["fifty", "thousand"]));
  // Of the 53 wallets few have put in such a sum, up to 1,000 USDT.
  expect(roundOnes(record.deposits.filter((d) => d.asset === PP_USDT.toLowerCase() || d.asset === PP_USDT)).size).toBe(8);
});

it("draws the sum that the page names evenly from its range, and never a round one", () => {
  for (const [from, to] of Object.values(NAMED)) {
    const l = Array.from({ length: 500 }, (_, person) => named({ person, days: 7 }, [from, to]));
    expect(l.every((x) => x > from && x < to + 1 && Math.round(x * 100) % 10 > 0)).toBe(true);
    expect([Math.min(...l) - from, to + 1 - Math.max(...l)].every((x) => x < (to - from) / 50)).toBe(true);
    expect(l.reduce((a, b) => a + b, 0) / l.length / (from + to)).toBeCloseTo(0.5, 1);
  }
  expect(named({ person: 3, days: 7 }, NAMED.now)).toBe(named({ person: 3, days: 7 }, NAMED.now));
});

it("tells who has put in a sum that the page could have named", () => {
  expect(within([sold("low", 399.5), sold("first", 400.51), sold("some", 487.36), sold("round", 500), sold("last", 989.99), sold("high", 990.5)], NAMED.now)).toEqual(new Set(["first", "some", "last"]));
});

it("finds the deposit that a refill and what went home later add up to, but for the rest that always stays", () => {
  const [a, b, late] = [sold("a", 500), sold("b", 300), sold("c", 60)];
  const n = (d: typeof a) => Number(d.shares) / 1e18;
  expect(fits([a, b, late], 20, [7, n(a) - 20 - 1.5])).toEqual(new Set(["a"]));
  for (const rest of [0.5, 2.5, 100]) expect(fits([a, b, late], 20, [n(a) - 20 - rest]).has("a")).toBe(false);
});

it("names our own person once everything has gone home, and by a round sum put in, but not by a part of it or by another sum", async () => {
  const usdt = record.deposits.filter((d) => d.asset.toLowerCase() === PP_USDT.toLowerCase());
  const only = { ...record, deposits: usdt, spends: record.spends.filter((s) => s.asset.toLowerCase() === PP_USDT.toLowerCase()), ragequits: record.ragequits.filter((s) => s.asset.toLowerCase() === PP_USDT.toLowerCase()) };
  const people = [10, 30, 50].map((person) => ({ person, days: 14, putIn: 500 }));
  const [even, odd] = await Promise.all([false, true].map(async (odd) => (await Promise.all(people.map((p) => once(only, p, { odd })))).flat().filter((x) => x.go)));
  expect(even!.length).toBeGreaterThan(3);
  expect(even!.every((x) => x.round === 1 && x.home === 1)).toBe(true);
  // Without either of the two the rules alone leave more than one.
  expect(even!.some((x) => x.rules > 1)).toBe(true);
  expect(odd!.every((x) => x.round >= x.rules)).toBe(true);
  expect(even!.some((x) => x.part > 1)).toBe(true);
  // Whoever also knows from which range the page names a sum finds them no later than by the rules alone.
  const told = (await Promise.all(people.map((p) => once(only, p, { range: NAMED.before })))).flat().filter((x) => x.go);
  expect(told.length).toBeGreaterThan(3);
  expect(told.every((x) => x.named <= x.rules)).toBe(true);
  // Two small wallets of one person fit the rules both times, whether the sums were equal or not.
  const pairs = (await Promise.all([1, 9, 17, 25].map((person) => twice(only, person, 40, 1_000, 30)))).flat();
  for (const equal of [true, false]) expect(pairs.some((x) => x.equal === equal && x.at === 1)).toBe(true);
  // When the second refill was somebody else's, the same first person still fits both.
  const others = (await Promise.all([1, 9, 17, 25].map((person) => twice(only, person, 40, 1_000, 30, true)))).flat();
  expect(others.length).toBeGreaterThan(0);
  expect(others.some((x) => x.at === 1)).toBe(true);
}, 60_000);

it("starts from the savings wallet as well: which later payments could be the refill out of this deposit", async () => {
  const usdt = onlyUsdt(record);
  const mine = deposit(500, NOW - 9 * 24 * HOUR);
  const paid = (sum: number, time: number) => ({ ...usdt.spends[0]!, ...refill(sum, time) });
  const stranger = { ...deposit(300, NOW - 48 * HOUR), from: "a stranger", commitment: "a stranger" };
  const [early, twenty, odd, large] = [paid(20, mine.time - HOUR), paid(20, NOW), paid(23.45, NOW), paid(505, NOW)];
  const empties = { ...paid(300, NOW - HOUR), shares: stranger.shares };
  // Not what came before the deposit or is larger, and not what somebody else visibly paid.
  expect(later({ ...usdt, deposits: [stranger], spends: [early, twenty, odd, large, empties] }, mine)).toEqual({ any: [twenty, odd], round: [twenty] });
  // Whoever knows the app also leaves out a payment on which it would have said wait.
  const plan = { person: 50, days: 14, putIn: 500 };
  const { time, mine: ours } = lived(plan, endOf(usdt));
  expect((await attack(record, plan)).find((c) => c.usdt === 20)!.shown).toBeGreaterThanOrEqual(FAR);
  expect((await goes(usdt, ours, time))(refill(20, time))).toBe(true);
  expect((await goes(usdt, ours, ours.time + HOUR))(refill(20, ours.time + HOUR))).toBe(false);
});

it("tells in which time zones a refill was made by day, and suspects those less who paid in at night there", async () => {
  const at = Date.parse("2026-12-20T10:05:00Z") / 1000;
  expect(zones(at, [10, 10.25])).toEqual([0]);
  expect(zones(at, [9, 21])).toEqual([-1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const l = (await Promise.all([4, 10, 30, 50].map((person) => daytime(onlyUsdt(record), { person, days: 14, putIn: 500 })))).flat();
  const places = (kind: "ten" | "day", by: "rules" | "zone") => l.filter((x) => x.kind === kind).reduce((a, x) => a + x[by], 0);
  for (const kind of ["ten", "day"] as const) expect(places(kind, "zone")).toBeLessThan(places(kind, "rules"));
}, 60_000);

it("looks at all small wallets at once, each with an owner of its own", async () => {
  // The second one can only be the second person's, so the first one is the first person's.
  expect(paired([[1, 5], [0, 1]], dice(1))[0]).toBeGreaterThan(0.999);
  // Two ways to share them out, one twice as likely as the other.
  expect(paired([[2, 1], [1, 1]], dice(1))[0]).toBeCloseTo(2 / 3, 1);
  const l = await Promise.all([10, 30, 50].map((person) => together(onlyUsdt(record), person, 25, 0)));
  const cases = (await Promise.all([10, 30, 50].map((person) => attack(record, { person, days: 7, putIn: 500, more: 25 })))).flat().filter((c) => c.usdt === 20);
  // Alone it is the attacker of the simulation.
  l.forEach((x, i) => expect(Math.abs(x.alone - cases[i]!.waited)).toBeLessThanOrEqual(3));
  expect(l.reduce((a, x) => a + x.all, 0)).toBeLessThan(l.reduce((a, x) => a + x.alone, 0));
}, 60_000);
