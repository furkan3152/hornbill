/** What this device writes down around a move, when things go wrong in the middle of it. */
import { type Address, type Hex, parseEther } from "viem";
import { beforeEach, expect, it, vi } from "vitest";
import type { Plan } from "../src/core/plan.ts";
import type { Attempt, Offer } from "../src/core/spend.ts";
import { fakeStorage } from "./fixtures/storage.ts";

const relayOffer = vi.fn();
const settleAttempt = vi.fn();
const takenBack = vi.fn();
const settleOrder = vi.fn();
vi.mock("../src/core/spend.ts", () => ({ relayOffer, settleAttempt }));
vi.mock("../src/core/flows.ts", () => ({ takenBack }));
vi.mock("../src/core/exit.ts", () => ({ settleOrder }));
const chain = { getTransactionReceipt: vi.fn(), getTransactionCount: vi.fn(), getTransaction: vi.fn(), getBlockNumber: vi.fn() };
vi.mock("../src/wallet.ts", () => ({ chain, nestChain: {} }));

const { fly, forget, lookAfter, now, openMove } = await import("../src/moves.ts");
const { accountStore } = await import("../src/store.ts");
const P = await import("../src/core/plan.ts");
const { newPlan } = P;

const NEST: Address = "0x00000000000000000000000000000000000000E1";
const HASH = `0x${"ab".repeat(32)}` as Hex;
const note = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
const pool = { session: {}, address: NEST } as never;
const size = parseEther("50");
const attempt = (inputs = [note(7)]): Attempt => ({ kind: "buy", asset: "btcb", to: NEST, shares: String(size), inputs, minimum: "1", at: now(), outputs: [note(9)] });
const offer = { kind: "buy", asset: "btcb", to: NEST, shares: size, inputs: [note(7)] } as unknown as Offer;
const disk = fakeStorage();
let store: ReturnType<typeof accountStore>;
const plan = (): Plan => store.plan.get()!;
const flight = { kind: "ready", asset: "btcb", shares: size, fall: 0 } as never;
type Save = { save: (a: Attempt | null) => void };

beforeEach(() => {
  for (const f of Object.values(chain)) f.mockReset().mockRejectedValue(new Error("not found"));
  disk.clear();
  disk.full = false;
  vi.stubGlobal("localStorage", disk);
  vi.stubGlobal("navigator", { locks: { request: (_: string, __: object, f: (l: object) => unknown) => f({}) } });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  for (const f of [relayOffer, settleAttempt, takenBack]) f.mockReset();
  store = accountStore(`0x${"11".repeat(32)}`);
  store.plan.save(newPlan({ shape: "aggressive", size: 50, every: "week", buys: 2, dip: false }, NEST, [parseEther("500")], now()));
});

it("keeps a landed flight once in the plan and once in the list of buys", async () => {
  relayOffer.mockImplementation(async ({ save }: Save) => {
    save(attempt());
    save(null);
    return { state: "done", txHash: HASH, received: 5n };
  });
  await fly({ pool, store, offer, flight });
  expect(plan().runs.map((r) => r.state)).toEqual(["done"]);
  expect(store.buysInto(NEST)).toHaveLength(1);
  expect(openMove(store)).toBeNull();
});

it("frees the flight when nothing was handed over", async () => {
  relayOffer.mockImplementation(async ({ save }: Save) => {
    save(attempt());
    save(null);
    throw new Error("no proof");
  });
  await expect(fly({ pool, store, offer, flight })).rejects.toThrow("no proof");
  expect(plan().runs.filter((r) => r.state === "sent")).toEqual([]);
  expect(openMove(store)).toBeNull();
});

it("keeps the flight open when the disk fills up after the relayer has the proof", async () => {
  relayOffer.mockImplementation(async ({ save }: Save) => {
    save(attempt());
    disk.full = true;
    save({ ...attempt(), txHash: HASH });
    throw new Error("the page broke");
  });
  await expect(fly({ pool, store, offer, flight })).rejects.toThrow("the page broke");
  disk.full = false;
  expect(openMove(store)?.inputs).toEqual([note(7)]);
  expect(plan().runs.map((r) => r.state)).toEqual(["sent"]);
  await expect(fly({ pool, store, offer, flight })).rejects.toThrow("still open");
  expect(relayOffer).toHaveBeenCalledTimes(1);
});

it("sends nothing when the first note of it cannot be written", async () => {
  let sent = false;
  relayOffer.mockImplementation(async ({ save }: Save) => {
    save(attempt());
    sent = true;
  });
  disk.full = true;
  await expect(fly({ pool, store, offer, flight })).rejects.toThrow();
  expect(sent).toBe(false);
});

it("voids an open flight only when its deposit was taken back in public", async () => {
  relayOffer.mockImplementation(async ({ save }: Save) => {
    save(attempt());
    return { state: "open", attempt: attempt() };
  });
  await fly({ pool, store, offer, flight });
  settleAttempt.mockResolvedValue("unspent");
  takenBack.mockResolvedValue(false);
  expect(await lookAfter({ pool, store, nest: null })).toEqual({ line: null, unspent: true, unreadable: [] });
  expect(openMove(store)).not.toBeNull();
  takenBack.mockResolvedValue(true);
  await lookAfter({ pool, store, nest: null });
  expect(openMove(store)).toBeNull();
  expect(store.buysInto(NEST)).toEqual([]);
});

it("repeats an open flight with the same deposits and counts it once", async () => {
  relayOffer.mockImplementationOnce(async ({ save }: Save) => {
    save(attempt());
    return { state: "open", attempt: attempt() };
  });
  await fly({ pool, store, offer, flight });
  relayOffer.mockImplementationOnce(async ({ save, retryOf }: Save & { retryOf: Attempt }) => {
    expect(retryOf.inputs).toEqual([note(7)]);
    save(attempt());
    save(null);
    return { state: "done", txHash: HASH, received: 5n };
  });
  await fly({ pool, store, offer, retry: true });
  expect(plan().runs.map((r) => r.state)).toEqual(["done"]);
  expect(store.buysInto(NEST)).toHaveLength(1);
});

const open = () => {
  store.plan.save(P.begin(plan(), flight, attempt(), now()));
  store.attempt.save(attempt());
};
it("ends a move whose money was used elsewhere, and says so", async () => {
  open();
  settleAttempt.mockResolvedValue("lost");
  expect((await lookAfter({ pool, store, nest: null })).line).toContain("did not happen");
  expect(openMove(store)).toBeNull();
  expect(plan().runs.map((r) => r.state)).toEqual(["void"]);
  expect(store.buysInto(NEST)).toEqual([]);
});

it("settles a move although the plan cannot be read", async () => {
  store.attempt.save(attempt());
  for (const i of [...Array(disk.length).keys()]) if (disk.key(i)!.includes("plan")) disk.setItem(disk.key(i)!, "x");
  settleAttempt.mockResolvedValue("done");
  expect(await lookAfter({ pool, store, nest: null })).toEqual({ line: expect.stringContaining("is in the vault"), unspent: false, unreadable: ["plan"] });
  expect(store.attempt.get()).toBeNull();
});

it("lets go of a move that stopped before any proof left", async () => {
  const cut = { ...attempt(), outputs: undefined };
  store.plan.save(P.begin(plan(), flight, cut, now()));
  store.attempt.save(cut);
  expect((await lookAfter({ pool, store, nest: null })).line).toContain("before anything was sent");
  expect(settleAttempt).not.toHaveBeenCalled();
  expect(openMove(store)).toBeNull();
  expect(plan().runs.map((r) => r.state)).toEqual(["void"]);
});

it("takes a new plan after one that was made while the clock was ahead", () => {
  const spec = { shape: "aggressive", size: 50, every: "week", buys: 2, dip: false } as const;
  const late = newPlan(spec, NEST, [parseEther("500")], now() + 365 * 86_400, plan());
  store.plan.save(late);
  store.plan.save(P.end(late));
  const next = newPlan(spec, NEST, [parseEther("500")], now(), plan());
  store.plan.save(next);
  expect(plan()).toEqual(next);
  expect(next.next).toBeLessThanOrEqual(now());
});

it("hands nothing over when the marks of the proof cannot be written", async () => {
  let sent = false;
  relayOffer.mockImplementation(async ({ save }: Save) => {
    save(attempt());
    disk.full = true;
    save({ ...attempt(), outputs: [note(9), note(10)] });
    sent = true;
  });
  await expect(fly({ pool, store, offer, flight })).rejects.toThrow("could not save");
  expect(sent).toBe(false);
});

it("one entry that cannot be read does not hide the others, and only that one can be forgotten", async () => {
  open();
  store.deposit.save({ hash: HASH, count: 3 });
  const slots = [...Array(disk.length).keys()].map((i) => disk.key(i)!);
  for (const [what, gone] of [["move", () => store.attempt.get()], ["deposit", () => store.deposit.get()], ["plan", () => store.plan.get()]] as const) {
    const key = slots.find((k) => {
      const kept = disk.getItem(k)!;
      disk.setItem(k, "x");
      try {
        gone();
        disk.setItem(k, kept);
        return false;
      } catch {
        return true;
      }
    })!;
    expect((await lookAfter({ pool, store, nest: null })).unreadable).toEqual([what]);
    expect(settleAttempt).toHaveBeenCalledTimes(what === "deposit" ? 1 : 0);
    settleAttempt.mockClear();
    forget(store, null, what);
    expect(disk.getItem(key)).toBeNull();
  }
  store.deposit.save({ hash: HASH, count: 3 });
  expect(() => forget(store, null, "deposit")).toThrow("can be read");
});

it("forgets a deposit that the wallet replaced, and no other", async () => {
  const gone = Object.assign(new Error("gone"), { name: "TransactionNotFoundError" });
  const look = async (count: number, tx: () => Promise<unknown>) => {
    store.deposit.save({ hash: HASH, count: 3 });
    chain.getBlockNumber.mockResolvedValue(1000n);
    chain.getTransactionCount.mockImplementation(async (o: { blockNumber: bigint }) => (o.blockNumber === 936n ? count : 99));
    chain.getTransaction.mockImplementation(tx);
    const { line } = await lookAfter({ pool, store, nest: null });
    return [store.deposit.get() === null, line];
  };
  expect((await look(3, () => Promise.reject(gone)))[0]).toBe(false);
  expect((await look(4, async () => ({ nonce: 5 })))[0]).toBe(false);
  // Something else went out before it, so its place is a later one.
  expect(store.deposit.get()).toEqual({ hash: HASH, count: 5 });
  expect((await look(4, () => Promise.reject(new Error("node down"))))[0]).toBe(false);
  expect(await look(4, () => Promise.reject(gone))).toEqual([true, expect.stringContaining("does not know your last deposit")]);
});

it("closes an order that ended without a trace", async () => {
  const { openOrder } = await import("../src/store.ts");
  const order = { factory: NEST, nest: NEST, id: "0x01", root: "0x02", leaf: 0, since: "1", sig: "0x03", order: { gas: "1", deadline: "1", calls: [{ to: NEST, value: "0", data: "0x" }], gains: [] } };
  openOrder(NEST).save(order as never);
  settleOrder.mockResolvedValue({ state: "settled" });
  expect((await lookAfter({ pool, store, nest: { nest: NEST } as never })).line).toBe("Your vault’s last order has ended. Look at what is in the vault.");
  expect(openOrder(NEST).get()).toBeNull();
  disk.setItem(`hornbill:order:${NEST.toLowerCase()}`, "x");
  expect((await lookAfter({ pool, store, nest: { nest: NEST } as never })).unreadable).toEqual(["order"]);
  forget(store, NEST, "order");
  expect(openOrder(NEST).get()).toBeNull();
});
