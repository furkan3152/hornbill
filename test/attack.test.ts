/** The attack on made-up users, among the real people of the pool's record of 23 December 2026. */
import { expect, it } from "vitest";
import { attack, byClock, bySize, rank, traces, waits } from "../scripts/attack.ts";
import { PP_USDT } from "../src/core/config.ts";
import { deal, matches } from "../src/core/crowd.ts";
import { parsePublicRecord } from "../src/core/record.ts";
import snapshot from "./fixtures/record.json";

const record = parsePublicRecord(snapshot);
const E = 10n ** 18n;
const HOUR = 3_600;
const NOW = Date.parse("2026-12-23T12:00:00Z") / 1000;
const clock = byClock(waits(matches(record.deposits, record.spends, PP_USDT)));

/** Who could have paid 20 shares now, if "me" put in 100 at each of these times. */
async function ask(...times: number[]) {
  const mine = times.map((time) => ({ from: "me", asset: PP_USDT, shares: 100n * E, time, commitment: `mine ${time}`, takenBack: false }));
  return traces(await deal({ ...record, deposits: [...record.deposits, ...mine], asset: PP_USDT, own: [] }), [{ time: NOW, shares: 20n * E }]);
}
const names = (l: ReturnType<typeof rank>) => l.flatMap((t) => t.who);
const first = () => 0;
const some = (who: string, could: number, left: number) => ({ who: [who], could, left, wait: HOUR, ours: true });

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
  const around = async (more: number) => (await attack(record, { people: 3, days: [7], more })).filter((c) => c.usdt === 20);
  const [now, then] = [await around(0), await around(25)];
  expect(then.map((c) => c.putIn)).toEqual(now.map((c) => c.putIn));
  // Some of the 25 came in too late or have spent what they had.
  then.forEach((c, i) => {
    expect(c.alike - now[i]!.alike).toBeGreaterThan(5);
    expect(c.alike - now[i]!.alike).toBeLessThanOrEqual(25);
    expect(c.shown).toBeGreaterThan(now[i]!.shown);
  });
  const places = (l: typeof now, list: "size" | "timed") => l.reduce((a, c) => a + c[list], 0);
  expect(places(then, "size")).toBeGreaterThan(places(now, "size"));
  // Whoever knows how long they all wait has fewer of them to choose from.
  expect(places(then, "timed")).toBeLessThan(places(then, "size"));
});

it("gives the same numbers for the same record", async () => {
  const once = () => attack(record, { people: 1, days: [1 / 24, 5] });
  const cases = await once();
  expect(cases.map((c) => [c.days, c.usdt])).toEqual([[1 / 24, 10], [1 / 24, 20], [5, 10], [5, 20]]);
  expect(cases[0]).toMatchObject({ clock: 1, putIn: 50, named: true });
  expect(await once()).toEqual(cases);
});
