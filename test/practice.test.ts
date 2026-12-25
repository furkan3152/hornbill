/** The practice run: the same commands with play money, on the pool's real crowd, and not a word to anybody. */
import { validateMnemonic } from "@scure/bip39";
import { formatEther, parseEther } from "viem";
import { english } from "viem/accounts";
import { beforeEach, expect, it, vi } from "vitest";
import { FAR, PLAY, PP_USDT, playSmall } from "../src/core/config.ts";
import { deal } from "../src/core/crowd.ts";
import { DRAWN_FROM } from "../src/core/day.ts";
import { counts } from "../src/core/guess.ts";
import { type Practice, createPractice } from "../src/core/practice.ts";
import { parsePublicRecord } from "../src/core/record.ts";
import snapshot from "./fixtures/record.json";

const record = parsePublicRecord(snapshot);
const e = (n: number) => parseEther(String(n));
const usdt = (wei: bigint) => Math.round(Number(formatEther(wei)) * 100) / 100;
const NOW = Date.parse("2026-12-23T22:10:00Z") / 1000;
const DAY = 86_400;

let p: Practice;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW * 1000 });
  p = createPractice({ record, wait: async () => {} });
  return () => (p.stop(), vi.useRealTimers());
});
/** Up to the money lying in the pool, approved. */
async function filled() {
  await p.keep(p.make());
  await p.use(PLAY.small);
  p.give();
  expect(await p.start()).toBe(true);
  await vi.waitFor(() => expect(p.view().pool!.ready).toHaveLength(1));
}
const inPool = () => usdt((p.view().pool!.ready.reduce((s, n) => s + n.shares, 0n) * p.view().rate!) / e(1));

it("goes the whole way with play money and asks nobody", async () => {
  const fetched = vi.spyOn(globalThis, "fetch");
  expect(p.view()).toMatchObject({ address: null, small: [], pool: null, counts: null });
  await p.keep(p.make());
  expect(p.view()).toMatchObject({ address: PLAY.refill, loose: { usdt: 0n } });
  expect(await p.check(PLAY.small)).toEqual({ link: "new", needsGas: true });
  expect(await p.use(PLAY.small)).toBe(true);
  p.give();
  expect(p.view().loose).toMatchObject({ usdt: e(500), bnb: e(0.001) });

  const steps: string[] = [];
  p.watch(() => p.view().job && steps.push(p.view().job!.step));
  expect(await p.start()).toBe(true);
  expect([...new Set(steps)]).toEqual(["open", "register", "proof", "allow", "deposit", "look"]);
  await vi.waitFor(() => expect(p.view().pool!.ready).toHaveLength(1));
  expect(inPool()).toBe(500);
  expect(p.view().loose!.usdt).toBe(0n);

  steps.length = 0;
  const before = p.view().counts;
  let old = 0;
  p.watch(() => (old += Number(!p.view().job && p.view().counts === before)));
  expect(await p.refill(20)).toBe(true);
  expect([...new Set(steps)]).toEqual(["open", "check", "quote", "prove", "send", "wait", "look"]);
  // Not a moment in which the button could be pressed again next to the old number.
  expect(old).toBe(0);
  expect(p.view()).toMatchObject({ holds: { usdt: e(20), bnb: 30_000_000_000_000n }, payments: [{ to: PLAY.small, usdt: e(20) }], job: null, trouble: null });
  expect(inPool()).toBe(479.95);
  expect(fetched).not.toHaveBeenCalled();
});

it("shows words that no wallet takes, so nobody can put real money on them", () => {
  const words = p.make().split(" ");
  expect(words).toHaveLength(12);
  expect(words.every((w) => english.includes(w))).toBe(true);
  expect(validateMnemonic(words.join(" "), english)).toBe(false);
});

it("stops at the small wallet that the big one filled before", async () => {
  await p.keep(p.make());
  expect(await p.check(PLAY.old)).toEqual({ link: "linked", by: PLAY.big, needsGas: false });
});

it("counts the people who really came in, as if the money had gone in that many days ago", async () => {
  await filled();
  await vi.waitFor(() => expect(p.view().counts).not.toBeNull());
  // Whoever pays out right after putting in is the first suspect.
  expect(p.view().counts![20]).toMatchObject({ after: 0, place: 1 });
  await p.skip(5);
  const dealt = await deal({ ...record, asset: PP_USDT, own: [] });
  const poolShares = 4_430n * e(1);
  expect(p.view().counts).toEqual(counts(dealt, { rate: p.view().rate!, now: NOW, paid: [], me: PLAY.refill, poolShares, since: NOW - 5 * DAY, put: p.view().pool!.ready[0]!.shares }));
  // The page leads through it once, so five days have to be enough there.
  expect(p.view().counts![20]!.place).toBeGreaterThanOrEqual(FAR);
}, 60_000);

it("draws a day for the refill, and the days that are skipped bring it closer", async () => {
  await filled();
  await p.plan(NOW + 2 * DAY);
  const { day } = p.view().small[0]!;
  expect(day).toBeGreaterThan(NOW + 2 * DAY);
  await p.plan(NOW + 2 * DAY);
  expect(p.view().small[0]!.day).toBe(day);
  await p.skip(2);
  expect(p.view().small[0]!.day).toBe(day! - 2 * DAY);
  const before = p.view().counts;
  let old = 0;
  p.watch(() => (old += Number(p.view().small[0]!.day! <= NOW && p.view().counts === before)));
  await p.skip(DRAWN_FROM.first);
  // The day has come, but the others were counted for another one.
  expect(old).toBe(0);
  expect(p.view().small[0]!.day).toBeLessThanOrEqual(NOW);
  expect(await p.refill(20)).toBe(true);
}, 60_000);

it("ties all refills of one small wallet together, and moves them back with the days", async () => {
  await filled();
  await p.skip(5);
  const before = p.view().counts![20]!;
  expect(await p.refill(20)).toBe(true);
  await p.skip(3);
  expect(p.view().payments![0]!.time).toBe(NOW - 3 * DAY);
  const after = p.view().counts![20]!;
  expect(after.likely).toBeLessThan(before.likely + 1);
  expect(after.most).toBeLessThanOrEqual(before.most);
}, 60_000);

it("says how many refills one small wallet can take from the money that is still there", async () => {
  await filled();
  await p.skip(5);
  expect(p.view().counts![20]!.lasts).toBeGreaterThan(0);
  expect(await p.home(PLAY.big, 480)).toBe(true);
  expect(p.view().counts![20]).toMatchObject({ lasts: 0, enough: null });
}, 60_000);

it.each([5, 20, 50] as const)("keeps its word: as many refills of %i as it says go through, one a week", async (usdt) => {
  await filled();
  await p.skip(14);
  const { lasts } = p.view().counts![usdt]!;
  expect(lasts).toBeGreaterThan(0);
  for (let i = 0; i < lasts; i++) {
    expect(p.view().counts![usdt]!.place).toBeGreaterThanOrEqual(FAR);
    expect(await p.refill(usdt)).toBe(true);
    await p.skip(7);
  }
}, 60_000);

it("lets a deposit in at once when days are skipped", async () => {
  p = createPractice({ record, wait: (ms) => (ms > 3_000 ? new Promise(() => {}) : Promise.resolve()) });
  await p.keep(p.make());
  await p.use(PLAY.small);
  p.give();
  await p.start();
  expect(p.view().pool).toMatchObject({ ready: [], waiting: [{}] });
  await p.skip(1);
  expect(p.view().pool).toMatchObject({ ready: [{}], waiting: [] });
});

it("takes the money home in private, or out in public and then back, and loses none of it", async () => {
  await filled();
  expect(await p.home(PLAY.big, 460)).toBe(true);
  expect(p.view().payments).toMatchObject([{ to: PLAY.big, usdt: e(460) }]);
  expect(inPool()).toBe(39.95);
  expect(await p.refill(50)).toBe(false);
  expect(p.view().trouble).toContain("Not enough");
  expect(await p.exit("all")).toBe(true);
  expect(p.view().pool).toMatchObject({ ready: [], waiting: [] });
  expect(usdt(p.view().loose!.usdt)).toBe(39.95);
  expect(await p.back(PLAY.big)).toBe(true);
  expect(p.view().loose).toMatchObject({ usdt: 0n, bnb: 0n });
});

it("adds what the big wallet pays to what is left in the refill wallet", async () => {
  await filled();
  expect(await p.home(PLAY.home, 480)).toBe(true);
  expect(await p.exit("all")).toBe(true);
  const { usdt, bnb } = p.view().loose!;
  expect([usdt, bnb].every((x) => x > 0n)).toBe(true);
  p.give();
  expect(p.view().loose).toMatchObject({ usdt: usdt + e(500), bnb: bnb + e(0.001) });
});

it("has a payment home open until it has arrived, so that the page can tell the end of it as with real money", async () => {
  await filled();
  const seen: [string | undefined, boolean, number][] = [];
  p.watch(() => seen.push([p.view().open?.usdt, !!p.view().open?.home, p.view().payments!.length]));
  expect(await p.home(PLAY.home, 70)).toBe(true);
  expect(seen).toContainEqual([String(e(70)), true, 0]);
  // Never open and paid at the same moment.
  expect(seen.filter(([open, , paid]) => !!open && paid > 0)).toEqual([]);
  expect(p.view()).toMatchObject({ open: null, payments: [{ to: PLAY.home, usdt: e(70) }] });
});

it("has another address for each new small wallet", () => {
  const all = [PLAY.old, PLAY.big, PLAY.refill, PLAY.home, ...Array.from({ length: 300 }, (_, n) => playSmall(n))];
  expect(new Set(all).size).toBe(all.length);
  expect(all.every((a) => /^0x[0-9a-f]{40}$/.test(a))).toBe(true);
});

it("leaves nothing when it is over", async () => {
  await filled();
  expect(await p.forget()).toBe(true);
  expect(p.view()).toMatchObject({ address: null, small: [], holds: null, loose: null, pool: null, payments: null, counts: null });
});
