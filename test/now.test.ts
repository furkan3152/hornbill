import type { Address, Hex } from "viem";
import { describe, expect, it } from "vitest";
import { LINKED, MOST_IN, REFILLS } from "../src/core/config.ts";
import type { Count } from "../src/core/guess.ts";
import { EMPTY, type View } from "../src/core/keeper.ts";
import { type Act, type Moment, type Now, read, sayNow } from "../src/ui/now.ts";

const e = (n: number) => BigInt(Math.round(n * 1e6)) * 10n ** 12n;
const T = 1_798_000_000;
const DAY = 86_400;
const SMALL: Address = "0x2222222222222222222222222222222222222222";
const OLD: Address = "0x3333333333333333333333333333333333333333";
const HASH = `0x${"ab".repeat(32)}` as Hex;
const note = (usdt: number) => ({ commitment: HASH, label: HASH, shares: e(usdt), time: T - DAY, since: T - DAY });
const count = (place: number, enough: number | null = place >= 4 ? null : T + 6 * DAY) => ({ place, others: 20, enough, lasts: place >= 4 ? 5 : 0 }) as unknown as Count;
const counts = (place: number, enough?: number | null): View["counts"] => Object.fromEntries(REFILLS.map((r) => [r, count(place, enough)])) as View["counts"];
const pool = (o: { ready?: number; waiting?: number; refused?: number }) => ({ ready: o.ready ? [note(o.ready)] : [], waiting: o.waiting ? [note(o.waiting)] : [], refused: o.refused ? [note(o.refused)] : [] });
const loose = (usdt = 0, shares = 0) => ({ usdt: e(usdt), bnb: e(0.001), shares: e(shares) });
const paidOut = (to: Address, days = 3) => ({ to, time: T - days * DAY, usdt: e(20), shares: e(20), hash: HASH }) as unknown as NonNullable<View["payments"]>[number];
const attempt = { to: SMALL, usdt: String(e(20)), shares: String(e(20)), input: HASH, at: T - 100, outputs: [HASH] };

/** 300 USDT ready, enough others, the day has come. */
const view = (p: Partial<View> = {}): View => ({ ...EMPTY, address: OLD, small: [{ at: SMALL, since: T - 30 * DAY, day: T - DAY }], holds: { usdt: 0n, bnb: 0n }, loose: loose(), pool: pool({ ready: 300 }), sealed: true, payments: [], counts: counts(8), rate: e(1), ...p });
const say = (p: Partial<View> = {}, m: Partial<Moment> = {}) => sayNow(view(p), { size: 20, now: T, ...m });
const acts = (n: Now): Act[] => [...(n.next ? [n.next] : []), ...n.also, ...n.asides.flatMap((a) => a.act ?? [])];
const early = { small: [{ at: SMALL, since: T - DAY, day: T + 5 * DAY }] };

describe("what else happens never hides the refill of money that is ready", () => {
  const usual = say();
  it("says so when a refill is good", () => expect(usual).toMatchObject({ title: "Good to go", next: "pay", asides: [] }));

  it.each<[string, Partial<View>, Act | undefined]>([
    ["a refused deposit", { pool: pool({ ready: 300, refused: 50 }) }, "refused"],
    ["a deposit that nobody has seen land", { sent: { hash: HASH, count: 1, commitment: HASH, at: T - 60 } }, undefined],
    ["a deposit that seems lost", { sent: { hash: HASH, count: 1, commitment: HASH, at: T - 700 } }, "again"],
    ["shares that a way out has left behind", { loose: loose(0, 30) }, "back"],
    ["more money in the refill wallet", { loose: loose(20) }, "fill"],
    ["more money than may go in", { pool: pool({ ready: MOST_IN }), loose: loose(100) }, "back"],
    ["more money, and what is inside is not sealed", { sealed: false, loose: loose(20) }, "back"],
  ])("%s", (_, p, act) => {
    const n = say(p);
    expect(n).toMatchObject({ title: usual.title, next: "pay" });
    expect(n.asides).toHaveLength(1);
    expect(n.asides[0]!.act).toBe(act);
    // Nor the day that was drawn, nor a small wallet that is used up.
    expect(say({ ...p, ...early })).toMatchObject({ title: expect.stringContaining("Come back on"), next: "remind", also: expect.arrayContaining(["anyway"]) });
    expect(say({ ...p, counts: counts(2), payments: [paidOut(SMALL)] })).toMatchObject({ next: "small", also: expect.arrayContaining(["anyway"]) });
  });
});

describe("the same becomes the next step when nothing can be paid out", () => {
  const none = pool({});
  it.each<[string, Partial<View>, Act | undefined]>([
    ["a refused deposit", { pool: pool({ refused: 50 }) }, "refused"],
    ["one that 0xbow checks", { pool: pool({ waiting: 50 }) }, undefined],
    ["a deposit on its way", { pool: none, sent: { hash: HASH, count: 1, commitment: HASH, at: T - 60 } }, undefined],
    ["a deposit that seems lost", { pool: none, sent: { hash: HASH, count: 1, commitment: HASH, at: T - 700 } }, "again"],
    ["shares that a way out has left behind", { pool: none, loose: loose(0, 30) }, "back"],
    ["money in the refill wallet", { pool: none, payments: [paidOut(SMALL)], loose: loose(490) }, "fill"],
    ["too little of it to go in", { pool: none, payments: [paidOut(SMALL)], loose: loose(8) }, "fill"],
    ["nothing at all", { pool: none, payments: [paidOut(SMALL)] }, "fill"],
    ["too little left in the pool", { pool: pool({ ready: 4 }), payments: [paidOut(SMALL)] }, "fill"],
    ["too little left, and it is not sealed", { sealed: false, pool: pool({ ready: 4 }), payments: [paidOut(SMALL)] }, "out"],
    ["money that came for an account that is not sealed", { sealed: false, pool: none, loose: loose(50) }, "back"],
  ])("%s", (_, p, act) => expect(say(p).next).toBe(act));

  it("names the money that lies in the refill wallet, and both ways for it", () => {
    for (const usdt of [490, 8]) {
      const n = say({ pool: none, payments: [paidOut(SMALL)], loose: loose(usdt) });
      expect(`${n.title} ${n.text}`).toContain(`${usdt}.00 USDT`);
      expect(n.also).toContain("back");
    }
  });
  it("counts no deposit twice while it is on its way", () => {
    const sent = { hash: HASH, count: 1, commitment: HASH, at: T - 60 } as const;
    for (const p of [none, pool({ ready: 300 })]) expect(acts(say({ pool: p, sent, loose: loose(200) }))).not.toContain("fill");
  });
});

it("a payment that has not shown up can be tried again, for it may never have left this device", () => {
  expect(say({ open: attempt })).toMatchObject({ title: "Still on its way", next: "retry" });
  // Money for home goes the way it went before.
  expect(say({ open: { ...attempt, home: true } }).next).toBe("out");
  // The page was closed before anything was handed over, so nothing has to be waited for.
  const { outputs, ...kept } = attempt;
  expect(say({ open: kept })).toMatchObject({ title: "Good to go", next: "pay" });
  expect(say({ open: kept, trouble: LINKED, by: "command" }).next).toBe("small");
});

it("offers another small wallet when this one is tied to the person", () => {
  expect(say({ trouble: `Everyone can see that they belong together. ${LINKED}`, by: "command" }).next).toBe("small");
});

it("pays nothing before a day was drawn, whatever else has gone wrong", () => {
  const m = { size: 20, now: T } as const;
  const undrawn: Partial<View> = { small: [{ at: SMALL, since: T }], trouble: "BNB Chain has not confirmed it yet.", by: "command" };
  expect(read(view(undrawn), m)).toMatchObject({ draw: true, payable: false });
  // It is asked for anew once other people have come in, and not for a small wallet that was filled before.
  expect(read(view({ ...undrawn, payments: [paidOut(SMALL)] }), m)).toMatchObject({ draw: false, payable: true });
});

it("lets days go by in the practice run as long as there is money to wait with", () => {
  const paid = { payments: [paidOut(SMALL)] };
  for (const p of [{}, paid, early, { ...paid, counts: counts(2) }, { counts: { ...counts(2)!, 10: count(8) } as View["counts"] }]) {
    const n = say(p, { play: true });
    if (n.title !== "Good to go" || "payments" in p) expect(acts(n), n.title).toContain("pass");
    expect(acts(n)).not.toContain("anyway");
  }
});

it("says when the counting cannot begin", () => {
  expect(say({ counts: null, payments: null, unread: true }).text).toContain("could not be read");
  expect(say({ counts: null, payments: null }).text).toBeUndefined();
});

it("in every state there is a way to the money, and one to pay as long as there is enough", () => {
  const some = <T,>(...l: T[]) => l;
  let n = 0;
  for (const ready of some(0, 4, 8, 300, MOST_IN))
    for (const waiting of some(0, 50))
      for (const refused of some(0, 50))
        for (const [usdt, shares] of some([0, 0], [8, 0], [100, 0], [0, 30]))
          for (const at of some(0, T - 60, T - 700))
            for (const place of some(0, 1, 8))
              for (const day of some(undefined, T - DAY, T + 5 * DAY))
                for (const payments of some(null, [], [paidOut(SMALL)], [paidOut(OLD)]))
                  for (const sealed of some(true, false))
                    for (const size of some(5, 20, 100) as (5 | 20 | 100)[])
                      for (const play of some(false, true)) {
                        const v = view({ pool: pool({ ready, waiting, refused }), loose: loose(usdt, shares), sent: at ? { hash: HASH, count: 1, commitment: HASH, at } : null, small: [{ at: OLD, since: 1 }, { at: SMALL, since: 2, ...(day && { day }) }], counts: place && payments ? counts(place) : null, payments, sealed });
                        const m = { size, now: T, play };
                        const said = sayNow(v, m);
                        const r = read(v, m);
                        const all = acts(said);
                        const why = JSON.stringify({ ready, waiting, refused, usdt, shares, at, place, day, payments: payments?.length, sealed, size, play, title: said.title });
                        if (!all.includes("out")) expect(all, why).toEqual(expect.arrayContaining(["out"]));
                        if (new Set(all).size !== all.length) expect(all, why).toEqual([...new Set(all)]);
                        // Enough for a refill of this size: it can be paid, now or against advice.
                        if (ready >= 300 && !all.some((a) => a === "pay" || a === "anyway" || (play && a === "pass"))) expect(all, why).toContain("pay");
                        if (ready === 8 && size > 5 && !waiting && !all.includes("instead")) expect(all, why).toContain("instead");
                        // The button that pays at once is free only for a small wallet that was filled before, or whose day has come.
                        if (r.payable && !r.high && !r.early && !r.paid && !(day && day <= T)) expect(why).toBe("a day");
                        n++;
                      }
  expect(n).toBe(5 * 2 * 2 * 4 * 3 * 3 * 3 * 4 * 2 * 3 * 2);
});
