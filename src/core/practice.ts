/**
 * The refill wallet with play money, behind the same commands as the real one.
 * It asks nobody anything and keeps nothing. Only the people in the pool are
 * real: they are counted in the pool's public record, as if the money had gone
 * in as many days ago as were skipped here.
 */
import { type Address, parseEther } from "viem";
import { FEE_SHARES, LEFT_IN, MOST_IN, PLAY, PP_USDT } from "./config.ts";
import { deal } from "./crowd.ts";
import { filled, withDay } from "./day.ts";
import type { PoolNote, PoolNotes } from "./flows.ts";
import { counts } from "./guess.ts";
import type { Job, Keeper, View } from "./keeper.ts";
import type { PublicRecord } from "./record.ts";

export interface Practice extends Keeper {
  /** The big wallet pays. */
  give(): void;
  /** Lets days pass. */
  skip(days: number): Promise<void>;
}

/** Twelve words that wallets use, in an order that no wallet takes. */
const WORDS = "this game will never hold any real coin you only practice first";

const e = (n: number) => parseEther(String(n));
const ONE = e(1);
const GIVEN = { usdt: e(500), bnb: e(0.001) };
/** USDT for one share of the pool, about as it was in December 2026. */
const RATE = e(1.007);
const BNB_ALONG = e(0.00003);
const NONE: PoolNotes = { ready: [], waiting: [], refused: [] };
const EMPTY: View = { address: null, damaged: false, small: [], holds: null, loose: null, pool: null, doubt: false, sealed: true, payments: null, unread: false, counts: null, rate: RATE, sent: null, step: null, open: null, job: null, trouble: null, by: null, most: MOST_IN };

const DAY = 86_400;
const STEP_MS = 1_000;
/** How long the pool's check takes here. */
const CHECK_MS = 6_000;
const seconds = () => Math.floor(Date.now() / 1000);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function createPractice({ record, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }: { record: PublicRecord; wait?: (ms: number) => Promise<void> }): Practice {
  let view = EMPTY;
  const watchers = new Set<() => void>();
  const patch = (p: Partial<View>) => {
    view = { ...view, ...p };
    for (const fn of watchers) fn();
  };
  /** Changes when everything starts over, so that nothing from before comes in late. */
  let life = 0;
  /** When the money went in. */
  let since = 0;
  let made = 0;
  const note = (shares: bigint): PoolNote => ({ commitment: `0x${++made}`, label: "0x1", shares, time: seconds(), since });

  const dealt = deal({ ...record, asset: PP_USDT, own: [] });
  const sum = (l: readonly { asset: string; shares: bigint }[]) => l.reduce((s, x) => s + (same(x.asset, PP_USDT) ? x.shares : 0n), 0n);
  const poolShares = sum(record.deposits) - sum(record.spends) - sum(record.ragequits);
  async function recount() {
    const my = life;
    const d = await dealt;
    if (my !== life) return;
    const { pool, payments, small } = view;
    if (!pool || pool.ready.length + pool.waiting.length === 0) return patch({ counts: null });
    const paid = payments!.filter((p) => p.to === small.at(-1)?.at);
    const put = [...pool.ready, ...pool.waiting, ...payments!].reduce((s, x) => s + x.shares, 0n);
    patch({ counts: counts(d, { rate: RATE, now: seconds(), paid, me: PLAY.refill, poolShares, since, put, has: [...pool.ready, ...pool.waiting] }) });
  }

  const approve = () => {
    const { ready, waiting } = view.pool ?? NONE;
    if (waiting.length) patch({ pool: { ...NONE, ready: [...ready, ...waiting] } });
  };
  async function run<W extends Job["what"]>(what: W, work: (step: (s: Extract<Job, { what: W }>["step"]) => Promise<void>) => Promise<void>): Promise<boolean> {
    if (view.job) return false;
    const my = life;
    const show = (step: string) => {
      if (my !== life) throw new Error("This practice run is over.");
      patch({ job: { what, step } as Job });
    };
    show("open");
    let trouble: string | null = null;
    try {
      await work(async (s) => {
        show(s);
        await wait(STEP_MS);
        show(s);
      });
    } catch (e) {
      trouble = (e as Error).message;
    }
    if (my !== life) return false;
    if (trouble) patch({ job: null, trouble, by: "command" });
    else show("look");
    await recount();
    if (my === life && !trouble) patch({ job: null, trouble, by: null });
    return !trouble;
  }

  /** One note pays, and what is left of it is a new one. */
  async function pay(to: Address, usdt: number, step: (s: "quote" | "prove" | "send" | "wait") => Promise<void>, home?: true) {
    const shares = (e(usdt) * ONE) / RATE + FEE_SHARES;
    const { ready, waiting } = view.pool!;
    const from = ready.find((n) => n.shares >= shares + LEFT_IN);
    if (!from) throw new Error("Not enough approved money in the pool for this amount.");
    // The page goes by the open payment when it tells that money has come home.
    if (home) patch({ open: { to, usdt: String(e(usdt)), shares: String(shares), input: from.commitment, home, at: seconds(), outputs: [] } });
    for (const s of ["quote", "prove", "send", "wait"] as const) await step(s);
    patch({ open: null, pool: { ...NONE, waiting, ready: [...ready.filter((n) => n !== from), note(from.shares - shares)] }, payments: [...view.payments!, { to, usdt: e(usdt), shares, time: seconds(), hash: `0x${made}` }] });
  }

  return {
    view: () => view,
    watch(fn) {
      watchers.add(fn);
      return () => void watchers.delete(fn);
    },
    make: () => WORDS,
    words: async () => WORDS,
    quiz: () => [],
    async keep() {
      patch({ ...EMPTY, address: PLAY.refill, loose: { usdt: 0n, bnb: 0n, shares: 0n }, pool: NONE, payments: [] });
      return true;
    },
    async forget() {
      life++;
      patch(EMPTY);
      return true;
    },
    check: async (at) => (same(at, PLAY.old) ? { link: "linked", by: PLAY.big, needsGas: false } : { link: "new", needsGas: true }),
    async use(at) {
      patch({ small: [...view.small.filter((s) => s.at !== at), { at: at as Address, since: seconds() }], holds: { usdt: 0n, bnb: 0n } });
      void recount();
      return true;
    },
    async plan(from) {
      patch({ small: [...view.small.slice(0, -1), ...view.small.slice(-1).map((s) => withDay(s, from, seconds(), !filled(view.payments, view.small, seconds())))] });
      return true;
    },
    give: () => patch({ loose: { ...view.loose!, usdt: view.loose!.usdt + GIVEN.usdt, bnb: view.loose!.bnb + GIVEN.bnb } }),

    start: () =>
      run("start", async (step) => {
        for (const s of ["register", "proof", "allow", "deposit"] as const) await step(s);
        since = seconds();
        patch({ loose: { usdt: 0n, bnb: view.loose!.bnb - e(0.00007), shares: 0n }, pool: { ...view.pool!, waiting: [note((view.loose!.usdt * ONE) / RATE + 1n)] } });
        const my = life;
        void wait(CHECK_MS).then(() => my === life && approve());
      }),
    refill: (usdt) =>
      run("refill", async (step) => {
        await step("check");
        await pay(view.small.at(-1)!.at, usdt, step);
        const { usdt: has, bnb } = view.holds!;
        patch({ holds: { usdt: has + e(usdt), bnb: bnb < BNB_ALONG ? bnb + BNB_ALONG : bnb } });
      }),
    home: (to, usdt) => run("home", (step) => pay(to as Address, usdt, step, true)),
    back: () => run("back", async () => patch({ loose: { usdt: 0n, bnb: 0n, shares: 0n } })),
    exit: () =>
      run("exit", async (step) => {
        for (const s of ["proof", "leave", "redeem"] as const) await step(s);
        const { ready, waiting } = view.pool!;
        const shares = [...ready, ...waiting].reduce((s, n) => s + n.shares, 0n);
        patch({ pool: NONE, loose: { ...view.loose!, usdt: view.loose!.usdt + (shares * RATE) / ONE } });
      }),

    async skip(days) {
      const back = <T extends { time: number }>(l: readonly T[]) => l.map((x) => ({ ...x, time: x.time - days * DAY }));
      since -= days * DAY;
      const { ready, waiting } = view.pool ?? NONE;
      patch({ pool: { ...NONE, ready: back([...ready, ...waiting]).map((n) => ({ ...n, since })) }, payments: back(view.payments ?? []), small: view.small.map((s) => (s.day ? { ...s, day: s.day - days * DAY } : s)), counts: null });
      await recount();
    },
    look: recount,
    hush: () => patch({ trouble: null, by: null }),
    stop() {
      life++;
      watchers.clear();
    },
  };
}
