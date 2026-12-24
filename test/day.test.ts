/** Nobody should know on which day somebody refills, so a lot decides. */
import { expect, it } from "vitest";
import { DRAWN_FROM, drawDay, filled, startOf, stays, withDay } from "../src/core/day.ts";

const DAY = 86_400;
const seconds = (d: Date) => d.getTime() / 1000;

it("draws one of the days that follow, and starts with the day, by the clock of the device", () => {
  const from = seconds(new Date(2026, 11, 29, 17, 45));
  expect(drawDay(from, 10, () => 0)).toBe(seconds(new Date(2026, 11, 30)));
  expect(drawDay(from, 10, () => 0.999)).toBe(seconds(new Date(2027, 0, 8)));
  // Not later because the night was near, or because the clocks change.
  expect(drawDay(seconds(new Date(2026, 11, 29, 23, 59)), 10, () => 0)).toBe(seconds(new Date(2026, 11, 30)));
});

it("takes every one of these days about as often", () => {
  const from = seconds(new Date(2026, 11, 29, 12));
  const found = new Map<number, number>();
  for (let i = 0; i < 1_000 * DRAWN_FROM.first; i++) {
    const day = drawDay(from, DRAWN_FROM.first);
    found.set(day, (found.get(day) ?? 0) + 1);
  }
  expect(found.size).toBe(DRAWN_FROM.first);
  for (const n of found.values()) expect(Math.abs(n - 1_000)).toBeLessThan(200);
});

it("keeps a day that has not come, unless the first go came so much earlier that it is no longer one of its days", () => {
  const now = seconds(new Date(2026, 11, 29, 12));
  const small = withDay({ day: 0 }, now + 9 * DAY, now, true);
  expect(small.day).toBeGreaterThan(now + 9 * DAY);
  // Asked again two days later: the best of many lots would be no lot.
  expect(withDay(small, now + 9.5 * DAY, now + 2 * DAY, true)).toBe(small);
  expect(stays(small.day, now + 9.5 * DAY, now + 2 * DAY, true)).toBe(true);
  // The app says go today, and this day may be three weeks away.
  const far = { day: seconds(new Date(2027, 0, 20)) };
  expect(stays(far.day, now, now, true)).toBe(false);
  expect(withDay(far, now, now, true).day).toBeLessThanOrEqual(seconds(new Date(2027, 0, 8)));
  expect(withDay({ day: now - 1 }, now, now, true).day).toBeGreaterThan(now);
  expect(stays(undefined, now, now, true)).toBe(false);
});

it("starts today once enough others are in, and halfway to the day that is named for that before", () => {
  expect(startOf(null, 1_000)).toBe(1_000);
  expect(startOf(1_000 + 8 * DAY, 1_000)).toBe(1_000 + 4 * DAY);
  expect(startOf(Infinity, 1_000)).toBeNull();
});

it("knows whether there is a pocket to pay from meanwhile", () => {
  const small = [{ at: "0xAa" }, { at: "0xBb" }];
  const to = (to: string, days: number) => ({ to, time: 100 * DAY - days * DAY });
  expect(filled([to("0xaa", 3)], small, 100 * DAY)).toBe(true);
  // What went home fills no pocket, and one that was filled long ago is empty by now.
  expect(filled([to("0xcc", 3)], small, 100 * DAY)).toBe(false);
  expect(filled([to("0xaa", 31)], small, 100 * DAY)).toBe(false);
  expect(filled(null, small, 100 * DAY)).toBe(false);
});
