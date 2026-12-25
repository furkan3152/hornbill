import type { Address, Hex } from "viem";
import { describe, expect, it } from "vitest";
import { LINKED, MOST_IN, REFILLS } from "../src/core/config.ts";
import type { Count } from "../src/core/guess.ts";
import { EMPTY, type View } from "../src/core/keeper.ts";
import { type Act, type Moment, type Now, firstSize, gaveElsewhere, read, sayNow, toFill } from "../src/ui/now.ts";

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
const paidOut = (to: Address | null, days = 3, usdt = 20) => ({ to, time: T - days * DAY, usdt: e(usdt), shares: e(usdt), hash: HASH }) as unknown as NonNullable<View["payments"]>[number];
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
    ["what did not fit in", { loose: loose(10) }, "back"],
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
  it("does not advise to pay in again what 0xbow has just refused", () => {
    const back = { ...pool({}), denied: [e(50)] };
    const n = say({ pool: back, loose: loose(50.3) });
    expect(n).toMatchObject({ title: "0xbow may refuse this money", next: "back", also: expect.arrayContaining(["fill"]) });
    // Money of the same size may be other money, so it is no more than a guess.
    expect(n.text).toContain("If it is the same money");
    const more = say({ pool: { ...pool({ ready: 300 }), denied: [e(50)] }, loose: loose(50.3) });
    expect(more.asides).toMatchObject([{ act: "back" }]);
    // So there is a way in for it as well, unless it could not go in anyway.
    expect(more.also).toContain("fill");
    expect(say({ pool: { ...pool({ ready: MOST_IN }), denied: [e(50)] }, loose: loose(50.3) }).also).not.toContain("fill");
    expect(say({ sealed: false, pool: { ...pool({ ready: 300 }), denied: [e(50)] }, loose: loose(50.3) }).also).not.toContain("fill");
    // Other money, or more of it.
    for (const usdt of [20, 80]) expect(say({ pool: back, loose: loose(usdt) })).toMatchObject({ title: "Not in the pool yet", next: "fill" });
    // Refused again, or others refused before it: the last one is still known, and the last few together.
    for (const usdt of [50, 70, 80, 150]) expect(say({ pool: { ...pool({}), denied: [e(50), e(20), e(80)] }, loose: loose(usdt) }), String(usdt)).toMatchObject({ next: "back" });
  });
  it("opens the page for paying in by itself for somebody new, and not for money that 0xbow has refused", () => {
    const none = { ready: [], waiting: [], refused: [] };
    const starts = (p: Partial<View>) => toFill(view(p));
    expect(starts({ pool: none })).toBe(true);
    expect(starts({ pool: none, loose: loose(30) })).toBe(true);
    // The first deposit, refused and taken out again.
    expect(starts({ pool: { ...none, denied: [e(30)] }, loose: loose(30) })).toBe(false);
    expect(say({ pool: { ...none, denied: [e(30)] }, loose: loose(30) }).next).toBe("back");
    // Once that has gone home, somebody may begin anew.
    expect(starts({ pool: { ...none, denied: [e(30)] } })).toBe(true);
    // Money that has only come halfway out has to be finished first.
    expect(starts({ pool: none, loose: loose(0, 60) })).toBe(false);
    expect(say({ pool: none, loose: loose(0, 60) })).toMatchObject({ title: "One step is left", next: "back" });
    for (const p of [{ pool: pool({ ready: 30 }) }, { pool: none, sealed: false }, { pool: none, payments: null }, { pool: none, payments: [paidOut(SMALL)] }, { pool: none, sent: { hash: HASH, count: 1, commitment: HASH, at: T - 60 } }] as Partial<View>[]) expect(starts(p)).toBe(false);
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
  // One that BNB Chain has turned down does not come any more by itself.
  const failed = say({ open: { ...attempt, failed: true, txHash: HASH } });
  expect(failed).toMatchObject({ title: "The payment failed", next: "retry", tx: HASH });
  expect(failed.text).toBe("BNB Chain turned it down, so nothing was paid. Your money is still in the pool. Try it again later, or take a new small wallet instead: only one of the two can go through.");
  expect(failed.also).toContain("small");
  const home = say({ open: { ...attempt, home: true, failed: true } });
  expect(home).toMatchObject({ title: "The payment failed", next: "out" });
  expect(home.text).toContain("Try it again later: it can go through only once.");
  expect(home.also).not.toContain("small");
  // The page was closed before anything was handed over, so nothing has to be waited for.
  const { outputs, ...kept } = attempt;
  expect(say({ open: kept })).toMatchObject({ title: "Good to go", next: "pay" });
  expect(say({ open: kept, trouble: LINKED, by: "command" }).next).toBe("small");
});

it("offers another small wallet when this one is tied to the person", () => {
  const tied = { trouble: `Everyone can see that they belong together. ${LINKED}`, by: "command" } as const;
  expect(say(tied).next).toBe("small");
  // To try the same one again would fail in the same way.
  expect(say({ ...tied, open: attempt })).toMatchObject({ title: "Tied to your other wallets", next: "small" });
});

it("goes on with a new small wallet while a payment to the older one is open, and says that only one of the two goes through", () => {
  const p = { small: [{ at: OLD, since: 1 }, { at: SMALL, since: 2, day: T - DAY }], open: { ...attempt, to: OLD } };
  expect(say(p)).toMatchObject({ title: "Good to go", next: "pay", asides: [{ text: "Your last payment has not shown up. The next one takes its place, so only one of the two goes through" }] });
  expect(say({ ...p, pool: pool({ ready: 4 }) })).toMatchObject({ title: "Still on its way", next: "out", asides: [] });
  // One that goes home belongs to no small wallet.
  expect(say({ ...p, open: { ...attempt, to: OLD, home: true } })).toMatchObject({ title: "Still on its way", next: "out" });
});

it("says that a step of the refill wallet is not confirmed yet, and offers no second one meanwhile", () => {
  const step = (at: number) => ({ step: { hash: HASH, count: 4, at } });
  for (const at of [T - 60, T - 700]) {
    expect(say(step(at))).toMatchObject({ title: "Good to go", asides: [{ text: "Your last step is not confirmed yet" }] });
    expect(say({ ...step(at), pool: pool({}), payments: [paidOut(SMALL)] })).toMatchObject({ title: "Still on its way", asides: [] });
  }
  // What it moves may still be seen where it was. After a while it seems lost, and then another one may take its place.
  const lies = { pool: pool({}), loose: loose(100) };
  expect(acts(say({ ...lies, ...step(T - 60) }))).toEqual(["out"]);
  expect(acts(say({ ...lies, ...step(T - 700) }))).toEqual(expect.arrayContaining(["fill"]));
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
  // Nobody can say then that nothing is left either.
  expect(say({ pool: pool({}), counts: null, payments: null, unread: true })).toMatchObject({ title: "Your money could not be counted", next: "out" });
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

it("names the fee that was really paid, and none when nobody can read it", () => {
  const came = { came: { usdt: 20 } };
  const paid = (fee: number, to = SMALL) => [paidOut(SMALL, 9), { ...paidOut(to, 0), shares: (e(20 + fee) * 1000n) / 1006n + 1n }] as View["payments"];
  const text = (p: Partial<View>) => say({ rate: e(1.006), ...p }, came).text;
  expect(text({ payments: paid(0.0479) })).toBe("Whoever looks one step back now finds the pool, not your savings. The fee was 0.05 USDT.");
  expect(text({ payments: paid(0.499) })).toContain("The fee was 0.50 USDT.");
  for (const payments of [null, paid(0.05, OLD), []]) expect(text({ payments })).toBe("Whoever looks one step back now finds the pool, not your savings.");
});

it("names the small wallet that was paid when it is not the one in use", () => {
  const two = { small: [{ at: OLD, since: 1 }, { at: SMALL, since: 2 }] };
  expect(say({ ...two, payments: [paidOut(OLD, 0)] }, { came: { usdt: 20 } }).text).toContain("It went to your older small wallet 0x3333…3333.");
  for (const p of [{ ...two, payments: [paidOut(OLD), paidOut(SMALL, 0)] }, { ...two, payments: [paidOut(null, 0)] }, { ...two, payments: null }]) expect(say(p, { came: { usdt: 20 } }).text).not.toContain("older");
});

describe("a deposit that 0xbow asks about", () => {
  /** The way that is open for it has to stand there, for nothing else on the page leads to it. */
  const ASKS = "0xbow wants to know more, so write to support@0xbow.io";
  const asked = (usdt: number) => ({ ...note(usdt), asks: true as const });
  it("is no longer one that only has to be waited for", () => {
    const n = say({ pool: { ...pool({}), waiting: [asked(50)] } });
    expect(n).toMatchObject({ title: "0xbow wants to know more", next: "refused", asides: [] });
    expect(n.text).not.toContain("7 days");
    expect(n.text).toContain("Write to support@0xbow.io, or take the money out in public.");
    // Nor does a smaller refill, or a larger one, wait for it.
    expect(say({ pool: { ...pool({ ready: 15 }), waiting: [asked(100)] } })).toMatchObject({ title: "Not enough for this one", asides: [{ text: ASKS, sum: e(100) }] });
  });
  it("hides neither the refill of money that is ready nor another one that is being checked", () => {
    expect(say({ pool: { ...pool({ ready: 300 }), waiting: [asked(50)] } })).toMatchObject({ title: "Good to go", next: "pay", asides: [{ text: ASKS, sum: e(50) }] });
    expect(say({ pool: { ...pool({}), waiting: [note(70), asked(50)] } })).toMatchObject({ title: "0xbow checks your money", asides: [{ sum: e(50) }] });
    expect(say({ pool: { ...pool({ ready: 300 }), waiting: [note(70), asked(50)] } }).asides.map((a) => [a.text, a.sum])).toEqual([["0xbow still checks", e(70)], [ASKS, e(50)]]);
  });
});

it("promises no second refill a week later from a small wallet that is good for one", () => {
  const one = Object.fromEntries(REFILLS.map((r) => [r, { ...count(8), lasts: 1 }])) as View["counts"];
  for (const p of [{}, { payments: [paidOut(SMALL)] }]) {
    expect(say({ counts: one, ...p }).text).toBe("In a week this small wallet may no longer hide you. So take what you need for some weeks, then a new one.");
    expect(say(p).text).toContain("good for about 5");
  }
});

describe("the words fit the state", () => {
  const some = (place: Partial<Record<5 | 10 | 20 | 50 | 100, number>>, enough: number | null = null) => ({ ...counts(1, enough), ...Object.fromEntries(Object.entries(place).map(([r, p]) => [r, count(p, null)])) }) as View["counts"];
  const paid = { payments: [paidOut(SMALL)] };
  it.each<[string, Partial<View>, Partial<Moment>, Partial<Now>]>([
    ["days go by", {}, { skipping: true }, { title: "Days go by" }],
    ["a refill is under way", { job: { what: "refill", step: "prove" } }, {}, { title: "On its way" }],
    ["nobody knows yet how it ended", {}, { paying: true }, { title: "On its way" }],
    ["a refill has come in", {}, { came: { usdt: 20 } }, { title: "20 USDT arrived", next: "see" }],
    ["money has gone home, which is no refill", {}, { came: { usdt: 70, home: true } }, { title: "70 USDT are out", next: "on" }],
    ["nothing is left", { pool: pool({}), ...paid }, {}, { title: "Your refill wallet is empty", next: "fill" }],
    ["too little is left", { pool: pool({ ready: 4 }), ...paid }, {}, { title: "Too little for another refill" }],
    ["there is enough for a smaller one only", { pool: pool({ ready: 15 }) }, {}, { title: "Not enough for this one", next: "instead" }],
    ["0xbow still checks what is missing", { pool: pool({ ready: 15, waiting: 100 }) }, {}, { title: "0xbow checks your money", also: ["instead", "out"] }],
    ["nobody can name a better day", { counts: some({}, Infinity) }, {}, { title: "Too easy to pick out", next: "anyway", plain: true }],
    ["it gets better by itself", { counts: some({}, T + 6 * DAY), small: [{ at: SMALL, since: T - DAY, day: T + 9 * DAY }] }, {}, { title: expect.stringContaining("Come back on") }],
    ["a smaller one hides", { counts: some({ 5: 9, 10: 9 }) }, {}, { title: "Too easy to pick out", text: "A refill of 10 USDT hides better.", next: "instead", also: ["anyway", "out"] }],
    ["this small wallet is used up", { counts: some({ 5: 9, 10: 9 }), ...paid }, {}, { title: "Time for a new small wallet", next: "small" }],
    ["the day has not come", early, {}, { title: expect.stringContaining("Come back on"), next: "remind" }],
    ["the day has not come, but it was only for the first refill", { ...early, ...paid }, {}, { title: "Good to go", next: "pay" }],
    ["all is well", {}, {}, { title: "Good to go", next: "pay" }],
  ])("when %s", (_, p, m, n) => expect(say(p, m)).toMatchObject(n));

  it("never calls a refill good that does not hide, that has no money, or whose day has not come", () => {
    let n = 0;
    for (const ready of [4, 8, 15, 300]) for (const place of [0, 1, 3, 4, 8]) for (const smaller of [1, 8]) for (const enough of [null, T + 6 * DAY]) for (const day of [undefined, T - DAY, T + 5 * DAY]) for (const payments of [[], [paidOut(SMALL)], [paidOut(OLD)]]) for (const size of [5, 10, 20, 100] as const) for (const play of [false, true]) for (const waiting of [0, 50]) {
      const p = { pool: pool({ ready, waiting }), small: [{ at: OLD, since: 1 }, { at: SMALL, since: 2, ...(day && { day }) }], payments, counts: { ...counts(smaller, enough), [size]: count(place, place >= 4 ? null : enough) } as View["counts"] };
      const [said, r] = [say(p, { size, play }), read(view(p), { size, now: T, play })];
      const good = place >= 4 && ready > size + 1 && (!!payments.some((x) => x.to === SMALL) || !!(day && day <= T));
      const why = JSON.stringify({ ready, waiting, place, smaller, enough, day, to: payments[0]?.to, size, play, title: said.title });
      if ((said.title === "Good to go") !== good) expect(said.title, why).toBe(good ? "Good to go" : "a warning");
      // What can be paid at all: with a warning, but never what is not there, and never before a day was drawn.
      if (r.payable && (r.draw || ready <= size + 1)) expect(r.payable, why).toBe(false);
      n++;
    }
    expect(n).toBeGreaterThan(5000);
  });
  it("offers a smaller refill only when that one hides, or when there is no money for this one", () => {
    const at = (p: Partial<View>, size: 5 | 10 | 20 | 50 | 100 = 20) => read(view(p), { size, now: T }).smaller;
    expect([at({}), at({ counts: some({}) }), at({ counts: some({ 5: 9 }) }), at({ counts: some({ 5: 9, 10: 9, 50: 9 }) }), at({ counts: some({ 5: 3 }) })]).toEqual([10, undefined, 5, 10, undefined]);
    expect([at({ counts: some({}), pool: pool({ ready: 15 }) }), at({ counts: null, pool: pool({ ready: 15 }) }), at({ pool: pool({ ready: 4 }) })]).toEqual([10, 10, undefined]);
    expect(at({ rate: 10n ** 18n / 2n, pool: pool({ ready: 15 }) })).toBe(5);
  });
  it("lets nobody pay before the count is there, nor while something is going on, nor twice", () => {
    const r = (p: Partial<View>, m: Partial<Moment> = {}) => { const { payable, draw, busy } = read(view(p), { size: 20, now: T, ...m }); return { payable, draw, busy }; };
    expect(r({})).toEqual({ payable: true, draw: false, busy: false });
    expect(r({ counts: null })).toEqual({ payable: false, draw: false, busy: false });
    const undrawn = { small: [{ at: SMALL, since: T }] };
    expect(r(undrawn)).toEqual({ payable: false, draw: true, busy: false });
    for (const p of [{}, undrawn]) for (const [q, m] of [[{ job: { what: "refill", step: "prove" } }, {}], [{}, { skipping: true }], [{}, { paying: true }]] as [Partial<View>, Partial<Moment>][]) expect(r({ ...p, ...q }, m)).toEqual({ payable: false, draw: false, busy: true });
  });
  it("names an older small wallet to pay from only when there is one that was filled of late, and this one was not", () => {
    const both = [{ at: OLD, since: 1 }, { at: SMALL, since: 2 }];
    const m = (p: Partial<View>) => read(view({ small: both, ...p }), { size: 20, now: T }).meanwhile;
    expect([m({}), m({ payments: [paidOut(OLD)] }), m({ payments: [paidOut(OLD, 31)] }), m({ payments: [paidOut(OLD), paidOut(SMALL)] })]).toEqual([false, true, false, false]);
  });
});

it("leads to the transaction that has not been seen yet, whether it is what the page is about or a line of it", () => {
  const sent = (at: number) => ({ sent: { hash: HASH, count: 1, commitment: HASH, at } as const });
  for (const at of [T - 60, T - 700]) {
    expect(say({ ...sent(at), pool: pool({}) })).toMatchObject({ title: "Still on its way", tx: HASH, asides: [] });
    expect(say(sent(at))).toMatchObject({ title: "Good to go", asides: [{ tx: HASH }] });
  }
  expect(say({ open: { ...attempt, txHash: HASH } })).toMatchObject({ title: "Still on its way", tx: HASH });
  // The relayer has not said which one it is.
  expect(say({ open: attempt }).tx).toBeUndefined();
  const step = { step: { hash: HASH, count: 1, at: T } as const };
  expect(say({ ...step, pool: pool({}), payments: [paidOut(SMALL)] })).toMatchObject({ title: "Still on its way", tx: HASH });
  expect(say(step)).toMatchObject({ title: "Good to go", asides: [{ tx: HASH }] });
  expect(say({ small: [{ at: OLD, since: 1 }, { at: SMALL, since: 2, day: T - DAY }], open: { ...attempt, to: OLD, txHash: HASH } }).asides).toMatchObject([{ tx: HASH }]);
});

it("says what stays behind when a refill is more than there is", () => {
  expect(say({ pool: pool({ ready: 15 }) }).text).toBe("Too little is left for 20 USDT. The fee comes on top, and 1 to 2 USDT of each deposit stay behind.");
});

describe("a payment that is open and whose deposit 0xbow has refused meanwhile", () => {
  const open = { ...attempt, input: `0x${"cd".repeat(32)}` as Hex };
  const refused = { ...note(50), commitment: open.input };
  it.each<[string, Partial<View>]>([
    ["for this small wallet", { open }],
    ["for an older one", { open: { ...open, to: OLD } }],
    ["for the savings", { open: { ...open, home: true } }],
  ])("%s: only taking the deposit out helps", (_, p) => {
    for (const ready of [0, 300]) {
      const n = say({ ...p, pool: { ...pool({ ready }), refused: [refused] } });
      expect(n).toMatchObject({ title: "0xbow refused this deposit", next: "refused", tx: (p.open as { txHash?: Hex }).txHash });
      expect(acts(n)).not.toContain("retry");
      expect(acts(n)).not.toContain("pay");
    }
  });
  it("is still on its way when another deposit was refused", () => expect(say({ open, pool: pool({ ready: 300, refused: 50 }) })).toMatchObject({ title: "Still on its way", next: "retry" }));
});

it("asks what others see only once this small wallet has had a refill", () => {
  const home = { came: { usdt: 498, home: true } };
  expect(acts(say({}, home))).not.toContain("see");
  expect(acts(say({}, { came: { usdt: 20 } }))).toContain("see");
  expect(acts(say({ payments: [paidOut(SMALL)] }, home))).toContain("see");
});

describe("a sum that another wallet of the same person got", () => {
  const second = { small: [{ at: OLD, since: 1 }, { at: SMALL, since: 2 }] };
  const chosen = (ready: number, ...paid: NonNullable<View["payments"]>) => firstSize(view({ ...second, pool: pool({ ready }), payments: paid }));
  it("is not the one that is chosen for the next", () => {
    expect([chosen(300), chosen(15)]).toEqual([20, 10]);
    const old = (usdt: number) => paidOut(OLD, 30, usdt);
    expect([chosen(300, old(20)), chosen(300, old(50)), chosen(300, old(20), old(10)), chosen(300, old(20), old(10), old(5)), chosen(15, old(10))]).toEqual([10, 20, 5, 50, 5]);
    // Nor when nobody knows whom it went to, or when it went home.
    expect([chosen(300, paidOut(null)), chosen(300, paidOut("0x5555555555555555555555555555555555555555"))]).toEqual([10, 10]);
    // There is no other one.
    expect([chosen(8, old(5)), chosen(1000, ...REFILLS.map(old))]).toEqual([5, 20]);
  });
  it("may be the one that this small wallet had before", () => expect(chosen(300, paidOut(SMALL))).toBe(20));
  it("is told from others to the cent, for the pool counts in shares", () => {
    const v = view({ ...second, payments: [{ ...paidOut(OLD), usdt: e(20) - 3n }] });
    expect(REFILLS.filter((r) => gaveElsewhere(v, r))).toEqual([20]);
    expect(REFILLS.some((r) => gaveElsewhere(view({ payments: null }), r))).toBe(false);
  });
});

it("says why there is not enough for a refill: one payment never takes from two deposits", () => {
  const two = { ready: [note(30), note(45)], waiting: [], refused: [] };
  expect(say({ pool: two }, { size: 50 })).toMatchObject({ title: "Not enough for this one", text: expect.stringContaining("never takes from two") });
  const text = say({ pool: pool({ ready: 45 }) }, { size: 50 }).text;
  expect(text).toContain("Too little is left for 50 USDT.");
  expect(text).not.toContain("two of them");
  // Each of these has more than 20, but not enough for the fee and for what stays behind.
  const close = say({ pool: { ready: [note(20.5), note(20.5)], waiting: [], refused: [] } }).text;
  expect(close).toContain("None of your deposits is enough for 20 USDT and the fee");
});

it("does not wait for a step that a wrong clock has put into the future", () => {
  const lying = (at: number) => say({ pool: pool({}), loose: loose(500), step: { hash: HASH, count: 1, at } });
  expect(lying(T - 60).title).not.toBe("Not in the pool yet");
  expect(lying(T + 30)).toEqual(lying(T - 60));
  expect(lying(T + 3 * DAY)).toEqual(lying(T - 3 * DAY));
});

it("does not say that 0xbow is late while nobody can tell whether it has answered", () => {
  const late = { ...pool({ ready: 0 }), waiting: [{ ...note(50), time: T - 8 * DAY, since: T - 8 * DAY }] };
  expect(say({ pool: late }).text).toContain("that has passed");
  expect(say({ pool: late, doubt: true })).toMatchObject({ title: "0xbow checks your money", text: "Often under an hour, at most 7 days. You can close this page meanwhile." });
});

it("says that 0xbow takes longer than it promises, and what can be done", () => {
  const since = (days: number) => say({ pool: { ...pool({}), waiting: [{ ...note(50), time: T - days * DAY, since: T - days * DAY }] } });
  expect(since(6)).toMatchObject({ title: "0xbow checks your money", text: "Often under an hour, at most 7 days. You can close this page meanwhile." });
  expect(since(8)).toMatchObject({ title: "0xbow checks your money", text: "It promises an answer within 7 days, and that has passed. Write to support@0xbow.io, or take the money out in public.", next: "refused" });
  // Beside money that is ready it is one line.
  const beside = { ...pool({ ready: 300 }), waiting: [{ ...note(50), time: T - 8 * DAY, since: T - 8 * DAY }] };
  expect(say({ pool: beside })).toMatchObject({ title: "Good to go", asides: [{ text: "0xbow still checks, longer than it promises", sum: e(50) }] });
});

describe("advice that can be followed", () => {
  const picked = { counts: Object.fromEntries(REFILLS.map((r) => [r, count(1, Infinity)])) as View["counts"] };
  it("to put in more leads to the address, and is not given when no more may go in", () => {
    const n = say({ ...picked, pool: pool({ ready: 100 }) }, { size: 5 });
    expect(n.text).toContain("More money in the pool helps.");
    expect(n.also[0]).toBe("fill");
    for (const p of [{ pool: pool({ ready: 995 }) }, { pool: pool({ ready: 100 }), sealed: false }]) {
      const none = say({ ...picked, ...p }, { size: 5 });
      expect(none.text).toBe("Waiting alone may not change that: few people come in and stay.");
      expect(acts(none)).not.toContain("fill");
    }
    // Not twice when money lies there already.
    expect(acts(say({ ...picked, pool: pool({ ready: 100 }), loose: loose(50) }, { size: 5 })).filter((a) => a === "fill")).toHaveLength(1);
  });
});

it("names the BNB that is left when nothing else is", () => {
  const none = { pool: pool({}), payments: [paidOut(SMALL)] };
  expect(say(none)).toMatchObject({ title: "Your refill wallet is empty", text: "Nothing of yours is in the pool now. 0.00100 BNB for fees are still here.", also: ["back", "see", "out"] });
  // The last fee leaves so little behind that sending it would cost as much.
  expect(say({ ...none, loose: { usdt: 0n, bnb: e(0.000009), shares: 0n } })).toMatchObject({ text: "Nothing of yours is in the pool now.", also: ["see", "out"] });
});

it("says of a payment that BNB Chain has turned down that it failed, also when the next one goes to another wallet", () => {
  const open = { ...attempt, to: OLD, failed: true };
  const line = (o: object) => say({ open: o as never, small: [{ at: OLD, since: T - 40 * DAY, day: T - DAY }, { at: SMALL, since: T - 30 * DAY, day: T - DAY }] }).asides[0]!.text;
  expect(line(open)).toMatch(/^Your last payment failed\. The next one takes its place/);
  expect(line({ ...open, failed: undefined })).toMatch(/^Your last payment has not shown up\. The next one takes its place/);
});

describe("money that has just been taken out in public", () => {
  const none = pool({});
  const out = (p: Partial<View> = {}, m: Partial<Moment> = {}) => say({ pool: none, payments: [paidOut(SMALL)], loose: loose(479.95), ...p }, { taken: true, ...m });
  it("goes home next, and can still go in again", () => {
    expect(out()).toMatchObject({ title: "Out of the pool", text: "479.95 USDT lie in your refill wallet. One step is left: send them home.", next: "back" });
    expect(out().also).toContain("fill");
    expect(out({ loose: loose(8) })).toMatchObject({ title: "Out of the pool", next: "back" });
    expect(out({ loose: loose(8) }).also).not.toContain("fill");
  });
  it("is what it was once the page no longer knows, or has it that 0xbow refused it", () => {
    expect(out({}, { taken: false })).toMatchObject({ title: "Not in the pool yet", next: "fill" });
    expect(out({ pool: { ...none, denied: [e(480)] } as never })).toMatchObject({ title: "0xbow may refuse this money", next: "back" });
  });
  it("is no longer the matter when something is still in the pool", () => expect(out({ pool: pool({ ready: 300 }) }).title).toBe("Good to go"));
});

it("does not call a refill hidden that was made against the warning", () => {
  const came = (easy?: number) => say({ payments: [paidOut(SMALL, 0)] }, { came: { usdt: 20, easy } }).text!;
  expect(came()).toContain("Whoever looks one step back now finds the pool, not your savings.");
  expect(came(1)).toContain("Whoever looks one step back finds the pool. But whoever looks closely gets to you at once: nobody else would be suspected before you.");
  expect(came(3)).toContain("gets to you soon: only 2 others would be suspected before you.");
});
