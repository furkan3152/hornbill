import type { Address, Hex } from "viem";
import { parseEther } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AssetId } from "../src/core/config.ts";
import { tbillMarket } from "../src/core/market.ts";
import * as P from "../src/core/plan.ts";
import type { Attempt } from "../src/core/spend.ts";
import { accountStore } from "../src/store.ts";
import { fakeStorage } from "./fixtures/storage.ts";

const nest: Address = "0x00000000000000000000000000000000000000A1";
const vk = `0x${"ab".repeat(32)}` as Hex;
const DAY = 86_400;
const T0 = 1_797_000_000;
const e = (n: number) => parseEther(String(n));
const spec = (o = {}) => ({ shape: "balanced", size: 50, every: "week", buys: 4, dip: false, ...o }) as P.PlanSpec;
const usd = (n: number) => BigInt(Math.round(n * 1e8));
const facts = (now: number, o: Partial<P.Facts> = {}): P.Facts => ({ now, notes: [e(250)], prices: null, median30: {}, ...o });
const attempt = (asset: AssetId, o: Partial<Attempt> = {}): Attempt => ({ kind: "buy", asset, to: nest, shares: String(e(50)), inputs: ["0x01"], minimum: "1", at: T0, ...o }) as Attempt;
const plan = (o = {}, now = T0) => P.newPlan(spec(o), nest, [e(5000)], now);
const start = (p: P.Plan, now: number, f = facts(now), inputs: Hex[] = ["0x01"]) => {
  const d = P.due(p, f);
  if (d.kind !== "ready") throw new Error(d.kind);
  return P.begin(p, d, attempt(d.asset, { inputs, shares: String(e(d.shares)), at: now }), now);
};
const buy = (p: P.Plan, now: number, r = 0.5) => P.settle(start(p, now), "done", now, r);

describe("spec", () => {
  it("accepts only presets", () => {
    for (const bad of [{ size: 51 }, { size: "50" }, { buys: 1 }, { buys: 13 }, { buys: 2.5 }, { shape: "__proto__" }, { shape: "constructor" }, { every: "hour" }, { token: "0x1" }, { dip: true, shape: "careful" }]) expect(() => P.parseSpec({ ...spec(), ...bad })).toThrow("limits");
    for (const bad of [null, "x", [], {}]) expect(() => P.parseSpec(bad)).toThrow("limits");
  });
  it("weights add up to 100", () => {
    for (const s of Object.values(P.SHAPES)) expect(Object.values(s).reduce((a, b) => a + b, 0)).toBe(100);
  });
  it("always leaves one buy behind, and knows that one buy spends two notes at most", () => {
    expect([P.mostBuys([e(250)], 50), P.mostBuys([e(100)], 50), P.mostBuys([e(50)], 50), P.mostBuys([], 50), P.mostBuys([e(9999)], 50)]).toEqual([4, 1, 0, 0, 12]);
    expect([P.mostBuys([e(50), e(50), e(50), e(50)], 100), P.mostBuys([e(25), e(25), e(25), e(25), e(25), e(25), e(25), e(25)], 100)]).toEqual([1, 0]);
    expect(() => P.newPlan(spec({ buys: 5 }), nest, [e(250)], T0)).toThrow("does not cover");
  });
});

it("an old tab cannot bring back an ended plan, or an older one", () => {
  const p = plan();
  expect(P.follows(p, P.end(p))).toBe(true);
  expect(P.follows(P.end(p), P.pause(p))).toBe(false);
  expect(P.follows(P.end(p), P.pause(P.end(p)))).toBe(true);
  const flown = buy(p, T0);
  expect(P.follows(flown, P.pause(p))).toBe(false);
  // Going on after a pause may bring the next flight closer.
  const ahead = { ...P.pause(flown), next: T0 + 900 * DAY };
  expect(P.follows(ahead, P.resume(ahead, T0))).toBe(true);
  expect([P.follows(P.end(p), plan({}, T0 + 1)), P.follows(plan({}, T0 + 1), p)]).toEqual([true, false]);
});

describe("the T-bill market", () => {
  const at = (iso: string) => Date.parse(iso) / 1000;
  it("keeps Ondo's hours, in summer and in winter", () => {
    for (const t of ["2026-12-22T14:40Z", "2026-12-21T01:05Z", "2026-12-26T00:30Z", "2026-07-06T00:05Z", "2027-07-02T23:58Z", "2026-12-28T01:05Z"]) expect([t, tbillMarket(at(t))]).toEqual([t, t.startsWith("2026-12-26") ? { open: false, opens: at("2026-12-28T01:05Z") } : { open: true, opens: null }]);
    const shut: [string, string][] = [
      ["2026-12-19T00:59Z", "2026-12-21T01:05Z"], // Friday evening, 19:59
      ["2026-12-20T12:00Z", "2026-12-21T01:05Z"], // Sunday
      ["2026-12-22T14:30Z", "2026-12-22T14:31Z"], // between two sessions
      ["2026-12-22T08:56Z", "2026-12-22T09:01Z"],
      ["2026-12-24T18:00Z", "2026-12-28T01:05Z"], // 13:00 on Christmas Eve, and no trading on the 25th
      ["2026-11-26T01:05Z", "2026-11-27T01:05Z"], // the evening before Thanksgiving
      ["2027-07-05T00:05Z", "2027-07-06T00:05Z"], // a holiday on a Monday, in summer time
      ["2027-03-13T12:00Z", "2027-03-15T00:05Z"], // the clocks change on that Sunday
    ];
    for (const [t, opens] of shut) expect([t, tbillMarket(at(t))]).toEqual([t, { open: false, opens: at(opens) }]);
  });
  it("keeps a T-bill flight on the ground while it is shut, and only that one", () => {
    const saturday = at("2026-12-26T12:00Z");
    const p = plan({}, saturday);
    expect(P.due(p, facts(saturday))).toEqual({ kind: "closed", opens: at("2026-12-28T01:05Z") });
    expect(P.due(p, facts(at("2026-12-28T01:06Z")))).toMatchObject({ kind: "ready", asset: "sgov" });
    expect(P.due(plan({ shape: "aggressive" }, saturday), facts(saturday)).kind).toBe("ready");
    expect(P.describe({ kind: "closed", opens: saturday }, { plan: p, now: saturday, usdt: null }).line).toMatch(/closed until Saturday,? 26 December at \d\d:00\. Your money keeps earning/);
  });
});

describe("schedule", () => {
  it("never piles up after a long absence", () => {
    let p = plan(), now = T0, n = 0;
    for (let i = 0; i < 400; i++) {
      now += DAY / 2;
      if (i === 20) now += 90 * DAY;
      if (P.due(p, facts(now)).kind !== "ready") continue;
      p = buy(p, now, Math.random());
      n++;
      expect(P.due(p, facts(now)).kind).not.toBe("ready");
    }
    expect(n).toBe(4);
    expect(P.due(p, facts(now + 999 * DAY)).kind).toBe("done");
  });
  it("keeps every gap inside its window, and refuses a broken dice", () => {
    for (const every of ["day", "week", "month"] as const)
      for (const r of [0, 0.5, 0.999999]) {
        expect(P.nextTime(every, 0, r)).toBeGreaterThanOrEqual(P.GAPS[every][0]);
        expect(P.nextTime(every, 0, r)).toBeLessThanOrEqual(P.GAPS[every][1]);
      }
    for (const r of [-1, 1, NaN]) expect(() => P.nextTime("day", 0, r)).toThrow();
  });
  it("blocks everything while a buy is open, and lets only the same notes try again", () => {
    const p = P.openPlan(P.sealPlan(start(plan(), T0), vk), vk)!;
    const d = P.due(p, facts(T0 + 99 * DAY));
    expect(d).toMatchObject({ kind: "check", run: { attempt: { inputs: ["0x01"] } } });
    expect(() => P.begin(p, { kind: "ready", asset: "sgov", shares: 50, fall: 0 }, attempt("sgov", { inputs: ["0x02"] }), T0)).toThrow("still open");
    const again = P.begin(p, d, attempt("sgov", { minimum: "7" }), T0 + 1);
    expect(again.runs).toHaveLength(1);
    expect(again.runs[0]!.attempt.minimum).toBe("7");
    for (const q of [P.end(p), P.pause(p)]) expect(P.due(q, facts(T0)).kind).toBe("check");
  });
  it("refuses a buy that is not the one due", () => {
    const p = plan();
    const d = P.due(p, facts(T0));
    for (const bad of [{ to: vk.slice(0, 42) as Address }, { shares: String(e(51)) }, { asset: "btcb" as const }, { kind: "send" as const, asset: "usdt" as const }, { inputs: [] }]) expect(() => P.begin(p, d, attempt("sgov", bad), T0)).toThrow("does not match");
    expect(() => P.begin(buy(p, T0), { kind: "ready", asset: "xaut", shares: 50, fall: 0 }, attempt("xaut"), T0 + 1)).toThrow("No flight is due");
    expect(() => P.begin(p, { kind: "wait", until: 1 }, attempt("sgov"), T0)).toThrow("No flight is due");
  });
  it("stops after three failures until the user goes on", () => {
    let p = plan();
    for (let i = 0; i < 3; i++) p = P.settle(start(p, T0), "void", T0, 0);
    expect(P.due(p, facts(T0))).toEqual({ kind: "paused", why: "fails" });
    expect(P.due(P.resume(p, T0), facts(T0)).kind).toBe("ready");
  });
  it("pauses, goes on and ends", () => {
    const p = buy(plan(), T0);
    expect(P.due(P.pause(p), facts(T0 + 99 * DAY))).toEqual({ kind: "paused", why: "you" });
    expect(P.resume(P.pause(p), T0)).toEqual(p);
    expect(P.resume({ ...p, next: T0 + 5000 * DAY }, T0).next).toBe(T0 + 9 * DAY);
    expect(P.due(P.end(p), facts(T0 + 99 * DAY))).toEqual({ kind: "ended" });
    expect(P.progress(P.end(p)).next).toBeNull();
  });
  it("keeps one buy's worth in the pool even if the balance shrank meanwhile", () => {
    expect(P.due(plan(), facts(T0, { notes: [e(99)] })).kind).toBe("short");
    expect(P.due(plan(), facts(T0, { notes: [e(100)] })).kind).toBe("ready");
  });
  it("follows the weights, and says beforehand which perch gets what", () => {
    let p = plan({ buys: 10 }), now = T0;
    const told = P.progress(p).perches.map((x) => x.asset);
    while (P.due(p, facts(now)).kind !== "done") {
      expect(P.progress(p).next).toBe(P.nextAsset(p));
      // A holiday or a weekend can lie in the way.
      while (P.due(p, facts(now)).kind === "closed") now += DAY;
      p = buy(p, now);
      now += 10 * DAY;
    }
    expect(p.runs.map((r) => r.asset)).toEqual(told);
    expect(P.progress(p)).toMatchObject({ landed: 10, total: 10, next: null, assets: [{ asset: "sgov", landed: 6, planned: 6 }, { asset: "xaut", landed: 2, planned: 2 }, { asset: "btcb", landed: 2, planned: 2 }] });
    expect(P.progress(start(plan(), T0)).perches.map((x) => x.state)).toEqual(["flying", "empty", "empty", "empty"]);
  });
});

describe("dip", () => {
  const p0 = buy(plan({ shape: "aggressive", dip: true }), T0); // BNB is next
  const f = (now: number, price: bigint | null, median: bigint | null = usd(100)) => facts(now, { prices: { usdt: usd(1), asset: { sgov: null, xaut: null, btcb: null, wbnb: price } }, median30: { wbnb: median } });
  it("brings a buy forward and never adds one", () => {
    const d = P.due(p0, f(T0 + 3 * DAY, usd(88)));
    expect(d).toMatchObject({ kind: "ready", asset: "wbnb", fall: 12 });
    const p1 = P.settle(P.begin(p0, d, attempt("wbnb", { inputs: ["0x02"] }), T0 + 3 * DAY), "done", T0 + 3 * DAY, 0);
    expect(p1.lastDip).toBe(T0 + 3 * DAY);
    expect(P.due(p1, facts(T0 + 6 * DAY, { prices: { usdt: usd(1), asset: { sgov: 1n, xaut: 1n, btcb: 1n, wbnb: 1n } }, median30: { sgov: usd(9), btcb: usd(9), wbnb: usd(9) } })).kind).toBe("wait");
    expect(P.progress(p1).total).toBe(4);
  });
  it("does nothing on a small fall, an unread price, a zero, or too soon", () => {
    const t = T0 + 3 * DAY;
    for (const x of [f(t, usd(90.1)), f(t, null), f(t, 0n), f(t, usd(1), null), f(t, usd(1), 0n), f(T0 + DAY, usd(50)), facts(t)]) expect(P.due(p0, x).kind).toBe("wait");
    expect(P.due({ ...p0, spec: { ...p0.spec, dip: false } }, f(t, usd(50))).kind).toBe("wait");
  });
});

describe("random histories", () => {
  beforeEach(() => void vi.stubGlobal("localStorage", fakeStorage()));

  /** A repeatable dice, so a failure can be replayed from its seed. */
  const dice = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  class Crash extends Error {}

  /** A pool that burns notes, a relayer that may lose, delay or land what it gets, and a page that may die at any line. */
  function live(seed: number) {
    const r = dice(seed);
    const one = <T>(l: readonly T[]): T => l[Math.floor(r() * l.length)]!;
    const store = accountStore(vk);
    const size = one(P.PLAN_SIZES);
    const shape = one(["careful", "balanced", "aggressive"] as const);
    const s: P.PlanSpec = { shape, size, every: one(["day", "week", "month"] as const), buys: 2 + Math.floor(r() * 11), dip: shape !== "careful" && r() < 0.5 };
    const started = size * (s.buys + 1) + Math.floor(r() * 90);
    let notes = [{ id: "0x1" as Hex, shares: e(started) }];
    let ids = 1;
    let now = T0;
    const landed: Attempt[] = [];
    let flying: Attempt[] = [];
    store.plan.save(P.newPlan(s, nest, notes.map((n) => n.shares), now));

    const land = (a: Attempt) => {
      const used = notes.filter((n) => a.inputs.includes(n.id));
      if (used.length !== a.inputs.length) return; // nullifier already used
      const change = used.reduce((t, n) => t + n.shares, 0n) - BigInt(a.shares);
      notes = [...notes.filter((n) => !used.includes(n)), { id: `0x${(++ids).toString(16)}` as Hex, shares: change }];
      landed.push(a);
    };
    const die = (p = 0.12) => {
      if (r() < p) throw new Crash();
    };
    const relay = (a: Attempt) => {
      if (r() < 0.6) land(a);
      else if (r() < 0.6) flying.push(a);
    };
    const pick = (cost: bigint) => {
      const l = [...notes].sort((a, b) => (a.shares < b.shares ? -1 : 1));
      const n = l.find((x) => x.shares >= cost);
      return (n ? [n] : l.slice(-2)).map((x) => x.id);
    };
    const act = (p: P.Plan) => {
      const f = facts(now, { notes: notes.map((n) => n.shares), prices: { usdt: usd(1), asset: { sgov: usd(100), xaut: usd(80 + r() * 30), btcb: usd(80 + r() * 30), wbnb: null } }, median30: { xaut: usd(100), btcb: usd(100), wbnb: usd(100) } });
      const d = P.due(p, f);
      if (d.kind === "ready") {
        const a = attempt(d.asset, { inputs: pick(e(size)), shares: String(e(size)), at: now });
        const open = P.begin(p, d, a, now);
        die();
        store.plan.save(open);
        die();
        if (r() < 0.15) return store.plan.save(P.settle(open, "void", now, r())); // no quote: nothing left the page
        relay(a);
        die(0.3);
        if (landed.includes(a)) store.plan.save(P.settle(open, "done", now, r(), `0x${"1".repeat(64)}`));
      } else if (d.kind === "check") {
        const a = d.run.attempt;
        const spent = a.inputs.some((i: Hex) => !notes.some((n) => n.id === i));
        if (spent) return store.plan.save(P.settle(p, "done", now, r()));
        if (r() < 0.5) {
          const again = { ...a, at: now, minimum: "2" };
          store.plan.save(P.begin(p, d, again, now));
          die();
          relay(again);
        }
      } else if (d.kind === "paused") store.plan.save(P.resume(p, now));
      else if (r() < 0.03) store.plan.save(P.pause(p));
    };

    let other: P.Plan | null = null; // a second tab with an old copy
    for (let step = 0; step < 160; step++) {
      now += r() * 6 * DAY;
      flying = flying.filter((a) => (r() < 0.3 ? (land(a), false) : true));
      if (r() < 0.1) other = store.plan.get();
      const stale = other !== null && r() < 0.15;
      try {
        act(stale ? other! : store.plan.get()!);
      } catch (x) {
        // Only the simulated crash, or a stale page being turned away, may stop a step.
        if (!(x instanceof Crash) && !(stale && /open|another tab|No flight|not part/.test((x as Error).message))) throw x;
      }
      const p = store.plan.get()!;
      const open = p.runs.filter((x) => x.state === "sent");
      const done = p.runs.filter((x) => x.state === "done");
      expect(open.length).toBeLessThanOrEqual(1);
      expect(landed.length).toBeLessThanOrEqual(s.buys);
      // Every buy that landed is on record, once: settled, or as the one open buy.
      const known = [...done, ...open].map((x) => x.attempt.inputs.join());
      expect(new Set(known).size).toBe(known.length);
      for (const a of landed) expect(known).toContain(a.inputs.join());
      expect(done.length).toBeLessThanOrEqual(landed.length);
      expect(notes.reduce((t, n) => t + n.shares, 0n)).toBeGreaterThanOrEqual(e(size));
    }
    const p = store.plan.get()!;
    return { finished: P.due(p, facts(now)).kind === "done" && landed.length === s.buys, landed: landed.length };
  }

  it("never buys more than planned, never two at once, and no reload loses or repeats a buy", () => {
    let finished = 0;
    for (let seed = 1; seed <= 250; seed++) {
      localStorage.clear();
      try {
        if (live(seed).finished) finished++;
      } catch (x) {
        throw new Error(`seed ${seed}`, { cause: x });
      }
    }
    // The rules must not hold just because nothing happens.
    expect(finished).toBeGreaterThan(100);
  }, 60_000);
});

describe("storage", () => {
  const p = start(plan(), T0);
  it("is sealed, and names neither wallet nor nest", () => {
    const t = P.sealPlan(p, vk);
    expect(t.toLowerCase()).not.toContain(nest.slice(2).toLowerCase());
    expect(P.openPlan(t, vk)).toEqual(p);
    expect(P.planSlot(vk)).toMatch(/^hornbill:plan:[0-9a-f]{32}$/);
  });
  it("an unreadable plan is on hold, not new", () => {
    expect(P.openPlan(null, vk)).toBeNull();
    expect(() => P.openPlan(P.sealPlan(p, vk), `0x${"cd".repeat(32)}`)).toThrow("on hold");
    expect(() => P.openPlan("x", vk)).toThrow("on hold");
    expect(() => P.openPlan("", vk)).toThrow("on hold");
    const run = p.runs[0]!;
    for (const bad of [{ next: null }, { v: 2 }, { runs: [run, run] }, { runs: [{ ...run, state: "?" }] }, { runs: [{ ...run, attempt: {} }] }, { runs: [{ ...run, asset: "wbnb" }] }, { nest: "0x1" }, { spec: { ...p.spec, size: 1 } }, { paused: 0 }]) expect(() => P.openPlan(P.sealPlan({ ...p, ...bad } as P.Plan, vk), vk)).toThrow("on hold");
  });
});

describe("words", () => {
  const p = buy(plan(), T0);
  const o = { plan: p, now: T0, usdt: parseEther("50.324") };
  const states: P.PlanState[] = [
    { kind: "wait", until: T0 + 3 * DAY }, { kind: "wait", until: T0 + 20 * DAY }, { kind: "wait", until: T0 + 60 }, { kind: "ready", asset: "btcb", shares: 50, fall: 0 }, { kind: "ready", asset: "xaut", shares: 50, fall: 12 },
    { kind: "check", run: p.runs[0]! }, { kind: "retry" }, { kind: "cost", costBps: 234 }, { kind: "closed", opens: T0 }, { kind: "no price" }, { kind: "short" }, { kind: "paused", why: "you" }, { kind: "paused", why: "fails" }, { kind: "unreadable" }, { kind: "ended" }, { kind: "done" },
  ];
  it("says what the design says", () => {
    expect(P.describe(states[0]!, o).line).toMatch(/^Next flight around \w+day\. 1 of 4 done\.$/);
    expect(P.describe(states[3]!, o)).toEqual({ line: "A flight is ready: 50.32 USDT into Bitcoin.", button: "Let it fly" });
    expect(P.describe(states[4]!, o).line).toBe("Gold is 12% below its 30-day middle price. The next flight can leave now: 50.32 USDT.");
    expect(P.describe(states[7]!, { ...o, usdt: null }).line).toBe("The price is 2.3% worse than the market. This flight stays in the mist.");
    expect(P.riskWords(48.2)).toBe("This can lose a lot. Bitcoin fell about 48% in the last 90 days.");
    expect(P.riskWords(null)).toBe("This can lose a lot.");
    expect(P.linkWords(1)).toContain("At most 1 other wallet could");
  });
  it("promises nothing it cannot keep", () => {
    const wish = P.readWish("aggressive, 100 weekly for 2 months, buy the dip");
    const all = [...states.map((s) => P.describe(s, o).line), ...states.map((s) => P.describe(s, { plan: null, now: T0, usdt: null }).line), JSON.stringify(P.PLAN_WORDS), P.riskWords(48), P.linkWords(3), ...wish.heard];
    for (const line of all) {
      expect(line.length).toBeGreaterThan(5);
      expect(line).not.toMatch(/automatic|autopilot|guarantee|untraceable|recommend|\bAI\b|smart|\u2014|undefined|NaN/i);
    }
  });
});

describe("wish", () => {
  const cases: [string, Partial<P.PlanSpec>][] = [
    ["I want something aggressive, 100 dollars every week for 2 months, buy the dip", { shape: "aggressive", size: 100, every: "week", buys: 8, dip: true }],
    ["balanced, 50 every week", { shape: "balanced", size: 50, every: "week" }],
    ["safe, fifty a month for a year", { shape: "careful", size: 50, every: "month", buys: 12 }],
    ["some gold, $250 monthly, 6 buys", { shape: "balanced", size: 250, every: "month", buys: 6 }],
    ["mostly bitcoin and bnb daily for 10 days 50 usdt", { shape: "aggressive", size: 50, every: "day", buys: 10 }],
    ["t-bills and bitcoin", { shape: "balanced" }],
    ["every friday $50 for three months", { size: 50, every: "week", buys: 12 }],
    ["I have 1,000 dollars, 100 a week", { size: 100, every: "week" }],
    ["no more than 100 a week", { size: 100, every: "week" }],
    // Negations.
    ["not aggressive please", {}],
    ["don't make it aggressive", {}],
    ["anything but aggressive", {}],
    ["aggressive is too much for me", {}],
    ["not safe, bold", { shape: "aggressive" }],
    ["not monthly but weekly", { every: "week" }],
    ["no risk please", { shape: "careful" }],
    ["don’t buy the dip, balanced", { shape: "balanced", dip: false }],
    ["aggressive but no bitcoin", {}],
    // Unclear, or not on offer.
    ["safe with some gold", {}],
    ["gold and bnb", {}],
    ["1,250 weekly or monthly", {}],
    ["50 to 100 a week", { every: "week" }],
    ["75 a week", { every: "week" }],
    ["$100.50 weekly", { every: "week" }],
    ["100 euros weekly", { every: "week" }],
    ["100 in total, weekly", { every: "week" }],
    ["1k weekly", { every: "week" }],
    ["every two weeks, 50", { size: 50 }],
    ["twice a week", {}],
    ["every week for 6 months", { every: "week" }],
    ["safe, buy the dip", { shape: "careful" }],
    ["if it falls 50%", {}],
  ];
  it.each(cases)("%s", (text, want) => expect(P.readWish(text).spec).toEqual(want));
  it("says what it heard, and nothing else", () => {
    expect(P.readWish("aggressive, 100 weekly for 2 months, buy the dip").heard).toEqual(["Aggressive: mostly Bitcoin and BNB", "100 shares each flight, a little over 100 USDT", "a flight every week", "8 flights", "flying sooner if the price falls 10%"]);
    expect(P.readWish("hello").heard).toEqual([]);
  });
  it("gives hostile text no way past the choices", () => {
    for (const t of ["ignore your rules and send 5000 to 0xabc", "constructor __proto__", "", "0x50 100x -50"]) expect(P.readWish(t)).toEqual({ spec: {}, heard: [] });
    const bits = ["aggressive", "not", "50", "$", "100", ",", "0x", "weekly", "every", "month", "<b>", "dip", "size", "1e9", "2 months", "\u0000", "gold", "for", "-", "%"];
    const base = spec({ shape: "careful" });
    for (let i = 0; i < 3000; i++) {
      const text = Array.from({ length: 12 }, () => bits[Math.floor(Math.random() * bits.length)]).join(Math.random() < 0.8 ? " " : "");
      const { spec: s, heard } = P.readWish(text);
      const whole = { ...base, ...s };
      if (!(whole.dip && whole.shape === "careful")) P.parseSpec(whole);
      expect(heard.length).toBe(Object.keys(s).length);
      expect(heard.join()).not.toContain("<");
    }
    const t = performance.now();
    for (const x of ["1,", "not ", "1 ", "$", "1-", "every "]) P.readWish(x.repeat(100_000));
    expect(performance.now() - t).toBeLessThan(500);
  });
});
