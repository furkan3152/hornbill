/** The limits as numbers. Everywhere else they are imported, so a slip here would change the tests along with the app. */
import { parseEther } from "viem";
import { afterEach, expect, it, vi } from "vitest";
import { FAR, LEAST_IN, LEFT_IN, LOST_AFTER, MOST_IN, PUBLIC_NODES, REFILLS, TEST_IN, firstRefill, isOpen, mostIn, mostHome, mostOut } from "../src/core/config.ts";

const notes = (...shares: number[]) => shares.map((s) => ({ shares: parseEther(String(s)) }));
const ONE = 10n ** 18n;
afterEach(() => void vi.unstubAllGlobals());

it("are the ones that the page and the docs name", () => {
  expect([REFILLS, LEAST_IN, MOST_IN, LEFT_IN, FAR, LOST_AFTER]).toEqual([[5, 10, 20, 50, 100], 12, 1000, ONE, 4, 600]);
  expect(PUBLIC_NODES.length).toBeGreaterThan(1);
});
it("take one note at a time, and leave a little of it", () => {
  expect(mostOut(notes(30, 50, 40))).toBe(parseEther("49"));
  expect([mostOut([]), mostOut(notes(0.5))]).toEqual([0n, 0n]);
  expect([mostHome(notes(30, 50), ONE), mostHome(notes(1.5), ONE), mostHome(notes(1), ONE), mostHome([], ONE)]).toEqual([48, 0, 0, 0]);
  expect(mostHome(notes(101.06), 2n * ONE)).toBe(200);
});
it("choose 20 USDT for the first refill, or the largest that there is money for", () => {
  for (const [has, first] of [[[], 5], [[3], 5], [[11.059], 5], [[11.06], 10], [[21.059], 10], [[21.06], 20], [[500], 20], [[12, 12], 10]] as [number[], number][]) expect([has, firstRefill(notes(...has), ONE)]).toEqual([has, first]);
});
it("offer nothing that the relayer's fee would make too large, which was 0.047826 shares for a refill with BNB on 25 December 2026", () => {
  expect(mostHome(notes(21.047), ONE)).toBe(19);
  expect(firstRefill(notes(21.047), ONE)).toBe(10);
});
it("let nobody put in more than 20 USDT before the page is open for everyone, whatever its address says", () => {
  expect(TEST_IN).toBe(20);
  for (const hash of ["", "#test", "#tests"]) {
    vi.stubGlobal("location", { hash, search: "" });
    expect(mostIn()).toBe(20);
  }
  vi.stubGlobal("location", { hash: "", search: "?testnet" });
  expect(mostIn()).toBe(1000);
});
it("keep the way in shut for everybody but the one who walks it first", () => {
  expect(isOpen()).toBe(false);
  for (const [hash, open] of [["", false], ["#tests", false], ["#test", true]] as const) {
    vi.stubGlobal("location", { hash });
    expect(isOpen()).toBe(open);
  }
});
