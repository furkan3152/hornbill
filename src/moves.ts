/** Moves that spend money, tied to what this device writes down about them. One at a time, over all tabs. */
import type { Address } from "viem";
import type { NestFile } from "./core/backup.ts";
import { type Settled, settleOrder } from "./core/exit.ts";
import { takenBack } from "./core/flows.ts";
import { type Due, type Plan, begin, due, sameNotes, settle } from "./core/plan.ts";
import type { Pool } from "./core/pool.ts";
import { type Attempt, type Offer, type Relayed, type SpendStage, relayOffer, settleAttempt } from "./core/spend.ts";
import { type AccountStore, openOrder, withLock } from "./store.ts";
import { chain, nestChain } from "./wallet.ts";

export const now = () => Math.floor(Date.now() / 1000);
const chance = () => crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32;
const flightOf = (p: Plan | null) => p?.runs.find((r) => r.state === "sent") ?? null;
const same = (a: Attempt, b: Attempt) => sameNotes(a.inputs, b.inputs);

/** A plan that cannot be read must not keep its move open for good. */
function settlePlan(store: AccountStore, a: Attempt, how: "done" | "void") {
  let plan: Plan | null;
  try {
    plan = store.plan.get();
  } catch (e) {
    console.warn(e);
    return;
  }
  const run = flightOf(plan);
  if (run && same(run.attempt, a)) store.plan.save(settle(plan!, how, now(), chance(), how === "done" ? a.txHash : undefined));
}
/** Writes down that a move has landed. Safe to repeat. */
function landed(store: AccountStore, a: Attempt) {
  try {
    if (a.kind === "buy") store.addBuy(a.to, { time: a.at, shares: BigInt(a.shares) });
  } catch (e) {
    // That list only serves the privacy checks. The move itself has landed all the same.
    console.warn(e);
  }
  settlePlan(store, a, "done");
  const open = store.attempt.get();
  if (open && same(open, a)) store.attempt.save(null);
}
/** Writes down that a move can never happen any more. */
function cancelled(store: AccountStore, a: Attempt) {
  settlePlan(store, a, "void");
  const open = store.attempt.get();
  if (open && same(open, a)) store.attempt.save(null);
}

/** The move that is under way, from whichever note of it survived. */
export const openMove = (store: AccountStore): Attempt | null => store.attempt.get() ?? flightOf(store.plan.get())?.attempt ?? null;

/**
 * Sends one offer out of the pool. `flight`: it is the plan's, as it was due when
 * the user pressed. `retry`: it repeats the open move with the same notes.
 */
export function fly(o: { pool: Pool; store: AccountStore; offer: Offer; flight?: Due; retry?: boolean; onStage?: (s: SpendStage) => void }): Promise<Relayed> {
  const { pool, store, offer } = o;
  return withLock("spend", async () => {
    const open = openMove(store);
    if (open && !o.retry) throw new Error("The last move out of the pool is still open. Nothing else leaves until it is confirmed.");
    if (o.retry && !open) throw new Error("That move is no longer open. Look at your balances before you go on.");
    const plan = store.plan.get();
    const planned = o.flight ?? (flightOf(plan) ? due(plan!, { now: now(), notes: [], prices: null, median30: {} }) : null);
    let last: Attempt | null = null;
    /** On record, and possibly in the relayer's hands. */
    let out: Attempt | null = null;
    /**
     * Nothing leaves before it is written down, together with what tells it from
     * every other move. After that, a full disk must not hide that it left.
     */
    const save = (a: Attempt | null) => {
      const write = () => {
        if (a && planned) store.plan.save(begin(store.plan.get()!, planned, a, now()));
        store.attempt.save(a);
      };
      if (a) last = a;
      if (out && (!a || a.outputs?.length === out.outputs?.length)) {
        try {
          write();
        } catch (e) {
          console.warn(e);
          if (!a) return;
        }
      } else write();
      out = a;
    };
    let r: Relayed;
    try {
      r = await relayOffer({
        session: pool.session,
        client: chain,
        offer,
        onStage: o.onStage,
        ...(open && { retryOf: open }),
        save,
      });
    } catch (e) {
      // Void only when it says that nothing was handed over, and no older try is open.
      if (!open && last && !out) cancelled(store, last);
      throw e;
    }
    if (r.state === "done") landed(store, { ...last!, txHash: r.txHash });
    return r;
  });
}

/** What this device writes down about things under way. */
export type Entry = "move" | "deposit" | "order" | "plan";
/** Lines for the user, whether the open move has taken nothing so far and may be repeated, and the entries that cannot be read. */
export interface News {
  line: string | null;
  unspent: boolean;
  unreadable: Entry[];
}
export const ORDER_ENDED: Record<Exclude<Settled["state"], "open">, string> = {
  done: "Your vault’s order went through.",
  failed: "Your vault’s last order did not go through. Nothing moved.",
  expired: "Your vault’s last order ran out before it was sent. Nothing moved.",
  settled: "Your vault’s last order has ended. Look at what is in the vault.",
};

/** Throws away an entry that cannot be read, once the user has said so. What it was about may still land. */
export function forget(store: AccountStore, nest: Address | null, what: Entry): void {
  if (what !== "order") return { move: store.attempt, deposit: store.deposit, plan: store.plan }[what].forget();
  if (nest) openOrder(nest).forget();
}

/** Blocks after which a transaction stays where it is. */
const SETTLED = 64n;
/** Asks the chain about everything that is still open on this device. What cannot be read stays open. */
export async function lookAfter({ pool, store, nest }: { pool: Pool; store: AccountStore; nest: NestFile | null }): Promise<News> {
  const news: News = { line: null, unspent: false, unreadable: [] };
  /** One entry that cannot be read must not hide the others, or the balances. */
  const read = <T>(what: Entry, get: () => T | null): T | null => {
    try {
      return get();
    } catch (e) {
      console.warn(e);
      news.unreadable.push(what);
      return null;
    }
  };
  const move = read("move", store.attempt.get);
  const flight = flightOf(read("plan", store.plan.get));
  const deposit = read("deposit", store.deposit.get);
  const order = nest && read("order", openOrder(nest.nest).get);
  const quietly = (what: string, f: () => Promise<void>) => withLock(what, f).catch((e) => console.warn(e));
  await Promise.all([
    !news.unreadable.includes("move") &&
      (move ?? flight) &&
      quietly("spend", async () => {
        const a = openMove(store);
        if (!a) return;
        if (!a.outputs?.length) {
          // The page closed while the proof was made: they are written down before a proof leaves. No tab is at it, as this one has the lock.
          cancelled(store, a);
          news.line = "Your last move stopped before anything was sent. Your money did not move.";
          return;
        }
        const state = await settleAttempt({ session: pool.session, client: chain, attempt: a });
        if (state === "done") {
          landed(store, a);
          news.line = a.kind === "buy" ? "Your last purchase is in the vault." : "Your last payment has arrived.";
        } else if (state === "lost") {
          cancelled(store, a);
          news.line = "Your last move did not happen. Another tab or device used that money for something else. Look at your balances and your vault.";
        } else if (state === "unspent") {
          // Taken back in public, so the open move can never spend it.
          if (await takenBack(pool.session, a.inputs)) cancelled(store, a);
          else news.unspent = true;
        }
      }),
    deposit &&
      quietly("deposit", async () => {
        const sent = store.deposit.get();
        if (!sent) return;
        const { hash } = sent;
        const receipt = await chain.getTransactionReceipt({ hash }).catch(() => null);
        if (!receipt) {
          // Sped up or cancelled in the wallet: another transaction took its place a while ago, and this one can never land.
          const blockNumber = (await chain.getBlockNumber()) - SETTLED;
          const [count, tx] = await Promise.all([chain.getTransactionCount({ address: pool.address, blockNumber }), chain.getTransaction({ hash }).catch((e) => ((e as Error).name === "TransactionNotFoundError" ? null : Promise.reject(e)))]);
          // Its real place in the wallet's row: something else may have gone out before it.
          if (tx && tx.nonce !== sent.count) store.deposit.save({ hash, count: tx.nonce });
          if (tx || count <= sent.count) return;
          store.deposit.save(null);
          news.line = "BNB Chain does not know your last deposit, and your wallet has sent something else since. Look at the activity in your wallet before you put in again.";
          return;
        }
        store.deposit.save(null);
        news.line = receipt.status === "success" ? "Your deposit is confirmed." : "Your deposit failed on BNB Chain. The USDT is still in your wallet.";
      }),
    nest &&
      order &&
      quietly("nest", async () => {
        const order = openOrder(nest.nest).get();
        if (!order) return;
        const { state } = await settleOrder({ client: nestChain, order });
        if (state === "open") return;
        openOrder(nest.nest).save(null);
        news.line = ORDER_ENDED[state];
      }),
  ]);
  return news;
}

