import { expect, it } from "vitest";
import { reminder } from "../src/remind.ts";

const lines = (at: Date, roll?: () => number) => reminder(at, "https://example.org/", roll).split("\r\n");

it("reminds at some minute of the day after the moment, by the clock of the device, and not always at the same one", () => {
  expect(lines(new Date(2026, 11, 30, 3, 20), () => 0)).toContain("DTSTART:20261230T090000");
  expect(lines(new Date(2026, 11, 30), () => 0.9999)).toContain("DTSTART:20261230T205900");
  expect(lines(new Date(2026, 11, 31, 10, 1), () => 0)).toContain("DTSTART:20270101T090000");
  const some = Array.from({ length: 50 }, () => lines(new Date(2026, 11, 30)).find((x) => x.startsWith("DTSTART")));
  expect(new Set(some).size).toBeGreaterThan(20);
});

it("tells a calendar in the cloud no more than where to look", () => {
  const l = lines(new Date(2026, 11, 30));
  expect([l[0], l.at(-2), l.at(-1)]).toEqual(["BEGIN:VCALENDAR", "END:VCALENDAR", ""]);
  expect(l).toContain("URL:https://example.org/");
  expect(l.join(" ")).not.toMatch(/wallet|refill|usdt|pool|0x/i);
});

it("gives every entry a name of its own", () => {
  const uid = () => lines(new Date(2026, 11, 30)).find((x) => x.startsWith("UID:"));
  expect(uid()).not.toBe(uid());
});
