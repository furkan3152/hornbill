/** The refill wallet's keeper: what it does by itself, what it refuses, and what it never does twice. The pool and the chain are played here. */
import { PoseidonHashService } from "@0xbow/privacy-pools-v2-sdk";
import { type Address, type Hex, decodeFunctionData, erc20Abi, getAddress, parseEther, toHex } from "viem";
import { beforeEach, expect, it, vi } from "vitest";
import { POOL, USDT } from "../src/core/config.ts";
import { DRAWN_FROM } from "../src/core/day.ts";
import * as flows from "../src/core/flows.ts";
import { type Keeper, type Tools, createKeeper } from "../src/core/keeper.ts";
import { type Mark, NotYet, ways } from "../src/core/nodes.ts";
import type { Partners } from "../src/core/pocket.ts";
import * as pools from "../src/core/pool.ts";
import type { PublicRecord, Screening } from "../src/core/record.ts";
import * as spend from "../src/core/spend.ts";
import { Unconfirmed } from "../src/core/tx.ts";
import { accountOf } from "../src/core/words.ts";
import type { Shelf } from "../src/shelf.ts";
import { type Kept, storeOn } from "../src/store.ts";
import type { Far } from "../src/threads/wire.ts";

vi.mock("../src/core/flows.ts", { spy: true });
vi.mock("../src/core/pool.ts", { spy: true });
vi.mock("../src/core/spend.ts", { spy: true });

const WORDS = "test test test test test test test test test test test junk";
const D = accountOf(WORDS).address;
const BIG = getAddress("0x00000000000000000000000000000000000a11ce");
const SMALL = getAddress("0x00000000000000000000000000000000000b0b02");
const OTHER = getAddress("0x00000000000000000000000000000000000b0b03");
const ROUTER = getAddress("0x00000000000000000000000000000000000c0de1");
const HASH = toHex(77, { size: 32 });
const NOTE = toHex(7, { size: 32 });
const e = (n: number) => parseEther(String(n));
const SILENT = new Error("The pool's public index did not answer. Your money has not moved. Try again in a minute.");
/** The pool's relayer, through our own server and asked straight. */
const THROUGH_US = { url: "http://ours/relayer" };
const STRAIGHT = { url: "http://relayer" };

let kept: Kept | null;
/** What happens between the page's reading and the arrival of its answer. */
let meanwhile: (() => void | Promise<void>) | null;
const written = () => kept && JSON.stringify({ version: 1, ...kept });
/** Storage lies in the page, and every question to it takes a moment. */
const shelf: Far<Shelf> = {
  async read() {
    const text = written();
    await meanwhile?.();
    return text;
  },
  async swap(was, next) {
    if (written() !== was) return false;
    kept = next === null ? null : (({ version: _, ...k }) => k)(JSON.parse(next));
    return true;
  },
};
let usdt: bigint;
let bnb: bigint;
let shares: bigint;
let registered: boolean;
let notes: { commitment: Hex; label: Hex; tokenId: string; value: string; status: string; createdAtBlock: Hex; txHash: Hex }[];
let partners: Record<string, Partners>;
let record: PublicRecord;
/** The deposits that the pool has refused. Null when nobody could say. */
let lists: Screening | null;
let sent: { to: string; data?: string; value?: string | bigint }[];
let receipts: Record<Hex, "success" | "reverted">;
let nonce: number;
let opened: { exitOnly?: boolean }[];
/** Who does not answer. "ours": only our own server does not reach the relayer. */
let down: "relayer" | "ours" | "index" | null;
/** How often the relayer was asked straight. It sees the IP address then. */
let straight: number;
/** The account is opened without the pool's lists, as scripts/recover.ts does until somebody wants a payment in private. */
let onlyOut: boolean;
/** What stands on the chain does not lead to this account's payments. */
let sealed: boolean;
/** The last look got no new list from the index. */
let missed: Error | null;
let marks: { home: Mark[]; away: Mark[]; open: boolean };
/** Questions without a name go to the public nodes right now. */
let near: number;
/** Whose payments our own server was asked for. */
let looked: Address[];
/** Nobody says whether an address holds a contract. */
let mute: boolean;
/** Counting the people starts, and goes on when this is done. */
let counting: (() => Promise<void>) | null;
let k: Keeper;

const transfer = (from: Address, value: bigint) => ({ args: { from, to: D, value } });
const note = (shares: bigint, status = "ACTIVE", commitment = NOTE) => ({ commitment, label: "0x9" as Hex, tokenId: "0x6C17bE9c864254CA4b2d36223f31AdE94B4d64c2", value: String(shares), status, createdAtBlock: "0x64" as Hex, txHash: HASH });
const session = { exportAccount: async () => ({ notes }), discoverNotes: vi.fn(async () => {}) };
let incoming: ReturnType<typeof transfer>[];
/** How often a node was asked for the payments that came in. */
let listed: number;
/** Whose transactions were counted. */
let asked: Address[];

function tools(): Tools {
  const w = ways("http://ours", ["http://node"]);
  const client = {
    getBalance: async ({ address }: { address: Address }) => (address === D ? bnb : 0n),
    getGasPrice: async () => 50_000_000n,
    getBlockNumber: async () => 100_000n,
    getTransactionCount: async ({ address }: { address: Address }) => (asked.push(address), address === D ? nonce : address === OTHER ? 1_000_000 : 12),
    getCode: async ({ address }: { address: Address }) => (mute ? Promise.reject(new Error("no answer")) : address === ROUTER ? "0x6080" : address === BIG ? `0xef0100${"11".repeat(20)}` : undefined),
    getTransactionReceipt: async ({ hash }: { hash: Hex }) => {
      if (!receipts[hash]) throw new Error("not found");
      return { status: receipts[hash] };
    },
    getLogs: async () => (listed++, incoming),
    estimateGas: async () => 21_000n,
    readContract: async ({ address, functionName, args }: { address: Address; functionName: string; args: any[] }) => {
      if (args[0] === POOL.poolVault) await counting?.();
      if (functionName === "balanceOf") return args[0] !== D ? e(4000) : address === USDT ? usdt : shares;
      if (functionName === "nullifyingKeys") return registered ? 5n : 0n;
      if (functionName === "viewingKeys") return registered ? 6n : 0n;
      return (args[0] * 1006n) / 1000n;
    },
  };
  return {
    client: client as never,
    ways: {
      ...w,
      home: (...m) => (marks.home.push(...m), w.home(...m)),
      away: (...m) => (marks.away.push(...m), w.away(...m)),
      atHome: (work) => w.atHome(() => (near++, work().finally(() => near--))),
      inPublic: () => ((marks.open = true), w.inPublic()),
    },
    store: { ...storeOn(shelf), withLock: async (_, f) => f() },
    open: async (_, o = {}) => {
      opened.push(o);
      if (down === "index" && !o.exitOnly) throw SILENT;
      const pays = !o.exitOnly && !onlyOut;
      return { session, relayer: pays && !down ? THROUGH_US : null, home: pays ? async () => (straight++, down === "relayer" ? null : STRAIGHT) : null, address: D, chain: client, keys: { viewingPublicKey: "0x99" }, sealed, latest: () => record, screening: () => (o.exitOnly ? null : lists), missed: () => missed } as never;
    },
    send: () => async (tx, onSent) => (sent.push(tx), onSent?.(HASH, nonce), HASH),
    pause: async () => {},
    partners: async (of) => (looked.push(of), partners[of] ?? { with: [], complete: true }),
    receivers: async () => [],
  };
}
const start = async (o: Partial<Kept> | null = {}) => {
  kept = o && { words: WORDS, small: [], payers: [], ...o };
  k = createKeeper(tools());
  await k.look();
};
beforeEach(() => {
  [usdt, bnb, shares, registered, nonce, down, missed] = [0n, 0n, 0n, false, 3, null, null];
  [notes, sent, opened, incoming, asked] = [[], [], [], [], []];
  [partners, receipts, marks] = [{}, {}, { home: [], away: [], open: false }];
  [near, looked, mute, counting, lists, sealed, meanwhile, listed, straight, onlyOut] = [0, [], false, null, null, true, null, 0, 0, false];
  record = { toBlock: 1n, stateLeaves: {} as never, keystoreLeaves: {} as never, deposits: [], ragequits: [], spends: [] };
  vi.clearAllMocks();
  vi.mocked(pools.registerKeystore).mockImplementation(async () => void (registered = true));
  vi.mocked(flows.shield).mockImplementation(async (_, amount, o) => {
    await o?.onSent?.(HASH, nonce, NOTE);
    usdt -= amount;
    notes.push(note(amount, "PENDING"));
    receipts[HASH] = "success";
    return HASH;
  });
  vi.mocked(spend.payOut).mockImplementation(async ({ to, usdt, save }) => {
    await save({ to, usdt: String(usdt), shares: "1", input: NOTE, at: 1, outputs: [toHex(8, { size: 32 })] });
    await save(null);
    return { state: "done", txHash: HASH, received: usdt };
  });
  vi.mocked(spend.payments).mockResolvedValue([]);
  return () => k?.stop();
});

it("keeps nothing and asks nobody anything until there is a refill wallet", async () => {
  await start(null);
  expect(k.view()).toMatchObject({ address: null, loose: null, pool: null });
  expect(await k.keep("test test")).toBe(false);
  expect(k.view().trouble).toContain("There should be 12");
  expect(await k.keep(WORDS.toUpperCase())).toBe(true);
  expect(kept).toEqual({ words: WORDS, small: [], payers: [] });
  await k.look();
  expect(k.view()).toMatchObject({ address: D, loose: { usdt: 0n, bnb: 0n }, pool: { ready: [], waiting: [], refused: [] }, trouble: null });
  expect(opened).toEqual([]);
});

it("knows a refused deposit by the pool's own list, and lets it out in public also when nobody can read that list any more", async () => {
  const out = vi.mocked(flows.takeOutInPublic).mockResolvedValue(HASH);
  const [refused, other] = [{ ...note(e(20), "PENDING", toHex(8, { size: 32 })), label: "0x8" as Hex }, note(e(50))];
  [registered, bnb, notes] = [true, e(0.001), [refused, other]];
  lists = { refused: new Set([BigInt((await PoseidonHashService.create()).hash(["0x8"]))]), asks: new Set() };
  await start();
  expect(k.view().pool).toMatchObject({ ready: [{ commitment: NOTE }], waiting: [], refused: [{ commitment: refused.commitment }] });
  // The page shows it as refused. Then the index goes down, and the way out reads the chain alone.
  vi.spyOn(session, "exportAccount").mockRejectedValueOnce(SILENT);
  expect(await k.exit("refused"), k.view().trouble ?? "").toBe(true);
  expect(opened).toContainEqual({ exitOnly: true });
  expect(out.mock.calls.map((c) => c[1])).toEqual([refused.commitment]);
});

it("opens an account that another app has made, and lets its money out, but puts no more in: it is not sealed", async () => {
  [registered, bnb, usdt, notes, sealed] = [true, e(0.01), e(50), [note(e(50))], false];
  await start({ small: [{ at: SMALL, since: 1 }] });
  expect(k.view()).toMatchObject({ sealed: false, trouble: null, pool: { ready: [{ commitment: NOTE }] } });
  expect(await k.start()).toBe(false);
  expect(k.view().trouble).toContain("not sealed");
  expect([sent, vi.mocked(pools.registerKeystore).mock.calls, vi.mocked(flows.shield).mock.calls]).toEqual([[], [], []]);
  expect(await k.refill(20), k.view().trouble ?? "").toBe(true);
  // One of our own.
  sealed = true;
  await start();
  expect(k.view().sealed).toBe(true);
  expect(await k.start(), k.view().trouble ?? "").toBe(true);
});

it("shows its words again, for somebody who wants them on paper after all", async () => {
  await start();
  expect(await k.words()).toBe(WORDS);
  await k.forget();
  expect(await k.words()).toBe(null);
});

it("remembers who filled the refill wallet, but no company that fills thousands, no contract and no dust", async () => {
  usdt = e(100);
  incoming = [transfer(BIG, e(100)), transfer(OTHER, e(50)), transfer(ROUTER, e(20)), transfer(getAddress("0x00000000000000000000000000000000000d0057"), 5n)];
  await start();
  expect(kept!.payers).toEqual([BIG]);
});

it("asks again who filled the refill wallet while a node's list is behind the balance, but not for ever", async () => {
  usdt = e(100);
  await start();
  expect(kept!.payers).toEqual([]);
  incoming = [transfer(BIG, e(100))];
  await k.look();
  expect(kept!.payers).toEqual([BIG]);
  await k.look();
  expect(listed).toBe(2);
  // Older than any list that a public node still gives.
  usdt = e(300);
  for (let i = 0; i < 6; i++) await k.look();
  expect(listed).toBe(5);
});

it("asks again who filled the refill wallet when a node did not say what kind of address it was", async () => {
  [usdt, incoming, mute] = [e(100), [transfer(BIG, e(100))], true];
  await start();
  expect(kept!.payers).toEqual([]);
  mute = false;
  await k.look();
  expect(kept!.payers).toEqual([BIG]);
});

it("asks no node about a wallet that it knows already", async () => {
  incoming = [transfer(BIG, e(100)), transfer(SMALL, e(5))];
  usdt = e(105);
  await start({ payers: [BIG], small: [{ at: SMALL, since: 1 }] });
  expect(asked).not.toContain(BIG);
  expect(asked).not.toContain(SMALL);
  expect(kept!.payers).toEqual([BIG]);
});

it("puts money in only when told to, once, and writes the deposit down before it goes out", async () => {
  [usdt, bnb] = [e(100), e(0.001)];
  await start();
  expect(flows.shield).not.toHaveBeenCalled();
  let noted: Kept["deposit"];
  vi.mocked(flows.shield).mockImplementationOnce(async (_, amount, o) => {
    expect(amount).toBe(e(100));
    await o!.onSent!(HASH, 3, NOTE);
    noted = kept!.deposit;
    expect(k.view().job).toMatchObject({ what: "start" });
    [usdt, receipts[HASH]] = [10n, "success"];
    notes.push(note(e(99), "PENDING"));
    return HASH;
  });
  expect(await k.start()).toBe(true);
  expect(noted).toEqual({ hash: HASH, count: 3, commitment: NOTE, at: expect.any(Number) });
  expect(marks.home).toEqual(expect.arrayContaining([D, HASH, NOTE]));
  expect(kept!.deposit).toBeUndefined();
  await k.look();
  expect(k.view().pool!.waiting).toHaveLength(1);
  expect(await k.start()).toBe(false);
  expect(k.view().trouble).toContain("at least 12 USDT");
  expect(flows.shield).toHaveBeenCalledOnce();
});

it("puts in at most 1000 USDT, and nothing without BNB for the fees", async () => {
  [usdt, bnb] = [e(1400), e(0.0001)];
  await start();
  expect(await k.start()).toBe(false);
  expect(k.view().trouble).toContain("BNB");
  expect(pools.registerKeystore).not.toHaveBeenCalled();
  bnb = e(0.001);
  expect(await k.start()).toBe(true);
  expect(vi.mocked(flows.shield).mock.calls[0]![1]).toBe(e(1000));
});

it("after a deposit that nobody has seen land, waits for what became of it", async () => {
  [usdt, bnb] = [e(100), e(0.001)];
  const now = Math.floor(Date.now() / 1000);
  const deposit = { hash: HASH, count: 3, commitment: NOTE, at: now };
  await start({ deposit });
  expect(await k.start()).toBe(false);
  expect(k.view().trouble).toContain("on its way");
  expect(k.view().sent).toEqual(deposit);
  // It failed: the money is still here, and may go in now.
  receipts[HASH] = "reverted";
  await k.look();
  expect(k.view().sent).toBeNull();
  expect(kept!.deposit).toBeUndefined();
  // Another transaction took its place, so it can never land.
  receipts = {};
  await start({ deposit: { ...deposit, count: 2 } });
  expect(kept!.deposit).toBeUndefined();
  expect(flows.shield).not.toHaveBeenCalled();
  // Lost on its way: ten minutes later it may go again. It has the same number then, so only one of the two can land.
  await start({ deposit: { ...deposit, at: now - 601 } });
  expect(k.view().sent).not.toBeNull();
  expect(await k.start()).toBe(true);
  expect(kept!.deposit).toBeUndefined();
});

it("lets the money go back when a deposit seems lost, and no sooner", async () => {
  [usdt, bnb] = [e(100), e(0.001)];
  const now = Math.floor(Date.now() / 1000);
  const deposit = { hash: HASH, count: 3, commitment: NOTE, at: now - 500 };
  await start({ deposit });
  expect(await k.back(BIG)).toBe(false);
  expect(k.view().trouble).toContain("on its way");
  expect(sent).toEqual([]);
  // The transfer has the same number as the lost deposit, so only one of the two can land.
  await start({ deposit: { ...deposit, at: now - 601 } });
  expect(await k.back(BIG), k.view().trouble ?? "").toBe(true);
  expect(sent[0]!.to).toBe(USDT);
});

it("keeps at most 1000 USDT in the pool, whatever comes in later", async () => {
  [usdt, bnb, registered] = [e(100), e(0.001), true];
  notes = [note(e(900)), note(e(20), "PENDING", toHex(9, { size: 32 })), note(e(500), "SPENT", toHex(10, { size: 32 }))];
  await start();
  expect(await k.start()).toBe(true);
  // 920 shares are worth 925.52 USDT.
  expect(vi.mocked(flows.shield).mock.calls[0]![1]).toBe(e(1000) - e(925.52));
  notes = [note(e(990))];
  usdt = e(100);
  expect(await k.start()).toBe(false);
  expect(k.view().trouble).toContain("at most 1000 USDT");
  // What 0xbow refused lies in the pool as well.
  notes = [note(e(500)), note(e(490), "REJECTED", toHex(9, { size: 32 }))];
  expect(await k.start()).toBe(false);
  expect(flows.shield).toHaveBeenCalledOnce();
});

const ready = async (o: Partial<Kept> = {}) => {
  registered = true;
  bnb = e(0.001);
  notes = [note(e(100))];
  await start({ small: [{ at: SMALL, since: 1 }], payers: [BIG], ...o });
};

it("pays a refill to the small wallet, with BNB when it has none", async () => {
  await ready();
  expect(await k.refill(20)).toBe(true);
  expect(vi.mocked(spend.payOut).mock.calls[0]![0]).toMatchObject({ to: SMALL, usdt: e(20), gas: true, repeats: undefined, relayer: THROUGH_US });
  expect(straight).toBe(0);
  expect(marks.away).toEqual(expect.arrayContaining([SMALL, toHex(8, { size: 32 })]));
  expect(marks.home).not.toContain(SMALL);
  expect(kept!.attempt).toBeUndefined();
});

it("stops before a refill when the small wallet had a payment with a wallet of the same person", async () => {
  const older = { at: OTHER, since: 0 };
  for (const [by, o] of [[D, {}], [BIG, {}], [OTHER, { small: [older, { at: SMALL, since: 1 }] }], [OTHER, { small: [{ at: SMALL, since: 1, big: OTHER }] }]] as [Address, Partial<Kept>][]) {
    partners[SMALL] = { with: [by.toLowerCase()], complete: false };
    await ready(o);
    expect(await k.refill(20)).toBe(false);
    expect(k.view().trouble).toContain("everyone can see that they belong together");
  }
  partners[SMALL] = { with: [], complete: false };
  await ready();
  expect(await k.refill(20)).toBe(false);
  expect(k.view().trouble).toContain("could not read");
  expect(await k.refill(20, true)).toBe(true);
  expect(spend.payOut).toHaveBeenCalledOnce();
});

it("knows a small wallet by what it gives away, and never takes the refill wallet for one", async () => {
  await ready({ small: [] });
  expect(await k.refill(20)).toBe(false);
  expect(k.view().trouble).toContain("small wallet");
  await expect(k.check(D)).rejects.toThrow("your refill wallet");
  await expect(k.check("0x12")).rejects.toThrow("not an address");
  await expect(k.check(USDT)).rejects.toThrow("belongs to a contract");
  expect(marks.away).not.toContain(D);
  expect(await k.check(SMALL.toLowerCase())).toEqual({ link: "new", needsGas: true });
  partners[OTHER] = { with: [BIG.toLowerCase()], complete: true };
  expect(await k.check(OTHER)).toMatchObject({ link: "linked", by: BIG });
  expect(await k.use(SMALL.toLowerCase(), BIG)).toBe(true);
  expect(kept!.small).toEqual([{ at: SMALL, since: expect.any(Number), big: BIG }]);
  await k.use(OTHER);
  await k.use(SMALL);
  expect(kept!.small.map((s) => s.at)).toEqual([OTHER, SMALL]);
});

it("an open payment is only ever tried again as it was, and never after it has gone through", async () => {
  const attempt = { to: SMALL, usdt: String(e(20)), shares: "1", input: NOTE, at: 1, outputs: [HASH] };
  const state = vi.mocked(spend.settleAttempt);
  state.mockResolvedValue("open");
  await ready({ attempt });
  expect(k.view().open).toEqual(attempt);
  expect(await k.refill(20)).toBe(false);
  expect(k.view().trouble).toContain("still open");
  expect(spend.payOut).not.toHaveBeenCalled();

  state.mockResolvedValue("unspent");
  expect(await k.refill(20)).toBe(true);
  expect(vi.mocked(spend.payOut).mock.calls[0]![0].repeats).toEqual(attempt);

  state.mockResolvedValue("done");
  kept!.attempt = attempt;
  expect(await k.refill(20)).toBe(false);
  expect(k.view().trouble).toContain("went through after all");
  expect(kept!.attempt).toBeUndefined();
  expect(spend.payOut).toHaveBeenCalledOnce();

  // It went through between the look at the screen and the press of the button.
  state.mockResolvedValue("open");
  await ready({ attempt });
  state.mockResolvedValue("done");
  const looked = k.look();
  const pressed = k.refill(20);
  await looked;
  expect(await pressed).toBe(false);
  expect(k.view().trouble).toContain("went through after all");
  expect(spend.payOut).toHaveBeenCalledOnce();

  // The same when this page has heard of it already, and the screen has not shown it yet.
  state.mockResolvedValue("done");
  await ready({ attempt });
  expect(k.view().open).toBeNull();
  expect(await k.refill(20, false, attempt)).toBe(false);
  expect(k.view().trouble).toContain("went through after all");
  expect(await k.home(BIG, 20, false, attempt)).toBe(false);
  expect(spend.payOut).toHaveBeenCalledOnce();

  // What a command said about it goes once it is known.
  state.mockResolvedValue("open");
  await ready({ attempt });
  expect(await k.refill(20)).toBe(false);
  expect(k.view().trouble).toContain("still open");
  await k.look();
  expect(k.view().trouble).toContain("still open");
  state.mockResolvedValue("done");
  await k.look();
  expect(k.view()).toMatchObject({ open: null, trouble: null, by: null });

  // By itself it finds out what became of one.
  for (const s of ["done", "lost"] as const) {
    state.mockResolvedValue(s);
    await ready({ attempt });
    expect(kept!.attempt).toBeUndefined();
    expect(k.view().open).toBeNull();
  }
});

it("lets nobody pay between the moment a late payment has arrived and the moment the screen can say so", async () => {
  const attempt = { to: SMALL, usdt: String(e(20)), shares: "1", input: NOTE, at: 1, outputs: [HASH] };
  const state = vi.mocked(spend.settleAttempt);
  state.mockResolvedValue("open");
  await ready({ attempt });
  expect(await k.refill(20)).toBe(false);
  state.mockResolvedValue("done");
  // Our server takes its time to say who was paid.
  let answer = (_: never[]) => {};
  vi.mocked(spend.payments).mockReturnValueOnce(new Promise((r) => (answer = r)));
  const looked = k.look();
  await vi.waitFor(() => expect(k.view().open).toBeNull());
  expect(k.view()).toMatchObject({ payments: null, counts: null, trouble: expect.stringContaining("still open") });
  answer([]);
  await looked;
  expect(k.view()).toMatchObject({ payments: [], trouble: null });
});

it("knows a payment that never left this device from one that did", async () => {
  const never = { to: SMALL, usdt: String(e(20)), shares: "1", input: NOTE, at: 1 };
  vi.mocked(spend.settleAttempt).mockResolvedValue("unspent");
  await ready({ attempt: { ...never, outputs: [HASH] } });
  expect(await k.forget()).toBe(false);
  await ready({ attempt: never });
  // Another tab may be busy with it, and has finished before this press got its turn.
  delete kept!.attempt;
  expect(await k.refill(20)).toBe(false);
  expect(k.view().trouble).toContain("went through after all");
  await ready({ attempt: never });
  expect(await k.forget()).toBe(true);
});

it("keeps what a command ran into when a deposit is settled, unless it was about that", async () => {
  [usdt, bnb] = [e(100), e(0.001)];
  await start();
  const shield = vi.mocked(flows.shield);
  const failing = (then: "success" | "reverted" | null, error: Error) => shield.mockImplementationOnce(async (_, __, o) => {
    await o?.onSent?.(HASH, nonce, NOTE);
    if (then) receipts[HASH] = then;
    throw error;
  });
  failing("reverted", new Error("This step failed on BNB Chain. Your money has not moved."));
  expect(await k.start()).toBe(false);
  expect(k.view()).toMatchObject({ sent: null, trouble: expect.stringContaining("This step failed") });
  // Nobody has seen it, and then it lands, or fails.
  for (const [end, said] of [["success", null], ["reverted", expect.stringContaining("failed on BNB Chain")]] as const) {
    receipts = {};
    failing(null, new Unconfirmed(HASH));
    expect(await k.start()).toBe(false);
    expect(k.view()).toMatchObject({ sent: { hash: HASH }, trouble: expect.stringContaining("not confirmed") });
    receipts[HASH] = end;
    await k.look();
    expect(k.view()).toMatchObject({ sent: null, trouble: said });
  }
});

it("waits for nothing after a payment that was turned away: any other may go next, home as well, with the same note", async () => {
  vi.mocked(spend.settleAttempt).mockResolvedValue("unspent");
  await ready();
  const attempt = { to: SMALL, usdt: String(e(20)), shares: "1", input: NOTE, at: 1, outputs: [HASH], turnedAway: true as const };
  const refuse: typeof spend.payOut = async ({ save }) => {
    await save(attempt);
    throw new Error("The payment was turned away, so nothing was sent.");
  };
  vi.mocked(spend.payOut).mockImplementationOnce(refuse);
  expect(await k.refill(20)).toBe(false);
  expect(k.view()).toMatchObject({ open: null, trouble: "The payment was turned away, so nothing was sent." });
  await ready({ attempt });
  expect(k.view().open).toBeNull();
  expect(await k.home(BIG, 50), k.view().trouble ?? "").toBe(true);
  expect(vi.mocked(spend.payOut).mock.calls.at(-1)![0]).toMatchObject({ to: BIG, repeats: attempt, relayer: STRAIGHT });
  await ready({ attempt });
  expect(await k.forget()).toBe(true);
});

const CHANGE = toHex(8, { size: 32 });
const paidTo = (to: Address, time = 1): spend.Payment => ({ to, usdt: e(20), shares: e(20.1), time, hash: HASH });

it("brings money home in private to any other wallet, but not to a small one", async () => {
  await ready({ payers: [] });
  expect(await k.home(SMALL, 50)).toBe(false);
  expect(k.view().trouble).toContain("small wallet");
  let asked = 0;
  vi.mocked(spend.payOut).mockImplementationOnce(async ({ to, usdt, save }) => {
    asked = near;
    const attempt = { to, usdt: String(usdt), shares: "1", input: NOTE, at: 1, outputs: [CHANGE], home: true as const };
    await save(attempt);
    expect(kept).toMatchObject({ attempt, homes: [BIG] });
    await save({ ...attempt, txHash: HASH });
    await save(null);
    return { state: "done", txHash: HASH, received: usdt };
  });
  expect(await k.home(BIG, 50)).toBe(true);
  expect(vi.mocked(spend.payOut).mock.calls[0]![0]).toMatchObject({ to: BIG, usdt: e(50), gas: false, home: true, relayer: STRAIGHT });
  // All of it belongs to the big wallet's side, which our own server never hears of: the address, the change, the transaction and the exact sums.
  expect(marks.home).toEqual(expect.arrayContaining([BIG, CHANGE, HASH]));
  for (const m of [BIG, CHANGE, HASH]) expect(marks.away).not.toContain(m);
  expect(asked).toBe(1);
});

it("asks the relayer straight only for a payment home, and only when nothing else stands in its way", async () => {
  const attempt = { to: BIG, usdt: String(e(50)), shares: "1", input: NOTE, at: 1, outputs: [CHANGE], home: true as const };
  const state = vi.mocked(spend.settleAttempt);
  state.mockResolvedValue("open");
  await ready({ attempt });
  expect(await k.home(BIG, 50)).toBe(false);
  expect(k.view().trouble).toContain("still open");
  expect([opened.length, straight]).toEqual([1, 0]);
  state.mockResolvedValue("lost");
  // Its answer from our server is not needed for that.
  down = "ours";
  await ready();
  expect(await k.home(BIG, 50), k.view().trouble ?? "").toBe(true);
  expect(straight).toBe(1);
  expect(await k.refill(20)).toBe(false);
  expect(k.view().trouble).toContain("The relayer did not answer, so nothing was sent.");
  expect([straight, vi.mocked(spend.payOut).mock.calls.length]).toEqual([1, 1]);
});
it("opens the account again for a payment home when it was opened only to take money out in public", async () => {
  onlyOut = true;
  await ready();
  onlyOut = false;
  expect(await k.home(BIG, 50), k.view().trouble ?? "").toBe(true);
  expect(opened).toHaveLength(2);
  expect(vi.mocked(spend.payOut).mock.calls[0]![0].relayer).toEqual(STRAIGHT);
  // After that it stays open.
  expect(await k.home(BIG, 20)).toBe(true);
  expect(opened).toHaveLength(2);
});

it("a payment home that is still open stays on the big wallet's side after a reload", async () => {
  vi.mocked(spend.settleAttempt).mockResolvedValue("open");
  await ready({ payers: [], attempt: { to: BIG, usdt: String(e(20)), shares: "1", input: NOTE, at: 1, outputs: [CHANGE], home: true, txHash: HASH } });
  expect(marks.home).toEqual(expect.arrayContaining([BIG, CHANGE, HASH]));
  for (const m of [BIG, CHANGE, HASH]) expect(marks.away).not.toContain(m);
});

it("knows the big wallet again after money went home to it", async () => {
  vi.mocked(spend.payments).mockResolvedValue([paidTo(SMALL), paidTo(BIG), paidTo(OTHER)]);
  await ready({ payers: [], homes: [BIG] });
  expect(marks.home).toContain(BIG);
  expect(marks.away).not.toContain(BIG);
  expect(marks.away).toEqual(expect.arrayContaining([SMALL, OTHER]));
  usdt = e(30);
  expect(await k.back(BIG)).toBe(true);
  expect(sent).toHaveLength(1);
  // It is no small wallet, and nobody is asked about it.
  looked = [];
  await expect(k.check(BIG)).rejects.toThrow("your savings wallet");
  expect(await k.use(BIG)).toBe(false);
  expect(looked).toEqual([]);
});

it("on another device it cannot know what an address is that the pool has paid before, so nothing goes there", async () => {
  vi.mocked(spend.payments).mockResolvedValue([paidTo(OTHER)]);
  await ready({ small: [], payers: [] });
  usdt = e(30);
  for (const go of [() => k.back(OTHER), () => k.home(OTHER, 20)]) {
    expect(await go()).toBe(false);
    expect(k.view().trouble).toContain("The pool has paid this address for you before, so it may be one of your small wallets");
  }
  expect(sent).toEqual([]);
  expect(spend.payOut).not.toHaveBeenCalled();
  expect(marks.home).not.toContain(OTHER);
  expect(await k.back(BIG)).toBe(true);
  expect(kept!.homes).toEqual([BIG]);
  // The person can know better.
  expect(await k.back(OTHER, true)).toBe(true);
  expect(kept!.homes).toEqual([BIG, OTHER]);
});

it("sends nothing home as long as it could not read whom the pool has paid, unless the person knows the address", async () => {
  vi.mocked(spend.payments).mockRejectedValue(new Error("Your earlier payments could not be read in full."));
  await ready({ payers: [BIG] });
  usdt = e(30);
  for (const go of [() => k.back(OTHER), () => k.home(OTHER, 20)]) {
    expect(await go()).toBe(false);
    expect(k.view().trouble).toContain("could not be read, so this may be one of your small wallets");
  }
  expect(sent).toEqual([]);
  // The wallet that filled this one is known, and one of the small ones stays one, whatever the person says.
  expect(await k.back(BIG)).toBe(true);
  expect(await k.back(SMALL, true)).toBe(false);
  expect(k.view().trouble).toContain("This is one of your small wallets");
  expect(await k.back(OTHER, true)).toBe(true);
});

it("sends no money to a contract, whatever the person says: perhaps nobody could take it out again", async () => {
  await ready();
  usdt = e(30);
  for (const go of [() => k.back(ROUTER, true), () => k.home(ROUTER, 20, true)]) {
    expect(await go()).toBe(false);
    expect(k.view().trouble).toContain("There is a contract at this address");
  }
  await expect(k.check(ROUTER)).rejects.toThrow("There is a contract at this address");
  mute = true;
  for (const go of [() => k.back(OTHER), () => k.home(OTHER, 20), () => k.refill(20)]) {
    expect(await go()).toBe(false);
    expect(k.view().trouble).toContain("BNB Chain did not answer, so nothing was sent");
  }
  // The questions about a way home go to the big wallet's side.
  expect(marks.home).toEqual(expect.arrayContaining([ROUTER, OTHER]));
  expect(kept!.homes).toBeUndefined();
  mute = false;
  await ready({ small: [{ at: ROUTER, since: 1 }] });
  expect(await k.refill(20)).toBe(false);
  expect(k.view().trouble).toContain("There is a contract at this address");
  expect(sent).toEqual([]);
  expect(spend.payOut).not.toHaveBeenCalled();
});

it("sends loose money back in the open, never to a small wallet, and keeps the BNB while the pool holds money", async () => {
  await ready();
  usdt = e(30);
  for (const to of [SMALL, D]) expect(await k.back(to)).toBe(false);
  expect(sent).toEqual([]);
  expect(await k.back(BIG)).toBe(true);
  expect(sent.map((t) => t.to)).toEqual([USDT]);
  expect(decodeFunctionData({ abi: erc20Abi, data: sent[0]!.data as Hex })).toEqual({ functionName: "transfer", args: [BIG, e(30)] });
  [notes, sent] = [[note(e(100), "SPENT"), note(0n)], []];
  expect(await k.back(BIG)).toBe(true);
  expect(sent.map((t) => t.to)).toEqual([USDT, BIG]);
  expect(BigInt(sent[1]!.value!)).toBeGreaterThan(e(0.00098));
  expect(BigInt(sent[1]!.value!)).toBeLessThan(e(0.001));
});

it("takes a deposit out in public only on demand, also when the pool's index is down", async () => {
  const asking: number[] = [];
  const out = vi.mocked(flows.takeOutInPublic).mockImplementation(async (_, c) => (asking.push(near), (notes = notes.map((n) => (n.commitment === c ? { ...n, status: "EXITED" } : n))), HASH));
  notes = [note(e(20), "REJECTED"), note(e(50), "ACTIVE", toHex(9, { size: 32 }))];
  [registered, bnb] = [true, e(0.001)];
  await start();
  expect(marks.open).toBe(false);
  expect(await k.exit("refused")).toBe(true);
  expect(marks.open).toBe(true);
  expect(out.mock.calls.map((c) => c[1])).toEqual([NOTE]);
  expect(asking).toEqual([1]);
  k.stop();

  [out.mock.calls.length, opened] = [0, []];
  notes = [note(e(20)), note(0n, "ACTIVE", toHex(9, { size: 32 }))];
  down = "index";
  await start();
  // A look moves nothing, so it does not say that nothing was moved: it may come right after a way out that has worked.
  const silent = { pool: null, trouble: "The pool's public index did not answer. Try again in a minute.", by: "look" };
  expect(k.view()).toMatchObject(silent);
  // The whole history of the pool is read once, whatever comes between, and the page says that it takes a while.
  const steps: unknown[] = [];
  k.watch(() => steps.push(k.view().job?.step));
  out.mockRejectedValueOnce(new Error("Something came between."));
  expect(await k.exit("all")).toBe(false);
  expect(k.view()).toMatchObject({ trouble: expect.stringContaining("Something came between"), by: "command" });
  expect(await k.exit("all")).toBe(true);
  expect(k.view()).toMatchObject(silent);
  expect(opened.filter((o) => o.exitOnly)).toEqual([{ exitOnly: true }]);
  expect(steps).toContain("read");
  expect(out.mock.calls.map((c) => c[1])).toEqual([NOTE, NOTE]);
});

it("shows the money while the relayer is down, lets it out in public at once, and pays again as soon as the relayer is back", async () => {
  vi.mocked(flows.takeOutInPublic).mockResolvedValue(HASH);
  down = "relayer";
  await ready();
  usdt = e(50);
  expect(k.view()).toMatchObject({ pool: { ready: [{ shares: e(100) }] }, payments: [], trouble: null });
  for (const go of [() => k.refill(20), () => k.home(BIG, 20), () => k.start()]) {
    expect(await go()).toBe(false);
    expect(k.view().trouble).toContain("The relayer did not answer, so nothing was sent.");
  }
  expect(spend.payOut).not.toHaveBeenCalled();
  expect(flows.shield).not.toHaveBeenCalled();
  down = null;
  expect(await k.refill(20), k.view().trouble ?? "").toBe(true);
  k.stop();
  down = "relayer";
  await ready();
  expect(await k.exit("all")).toBe(true);
  // The index is enough for that. Nobody has to read the whole chain.
  expect(opened.filter((o) => o.exitOnly)).toEqual([]);
});

it("says so when it shows an older list of the pool, and looks again within seconds", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await ready();
    expect(k.view().trouble).toBeNull();
    missed = SILENT;
    await k.look();
    expect(k.view()).toMatchObject({ pool: { ready: [{ shares: e(100) }] }, trouble: "The pool's public index did not answer. Try again in a minute." });
    missed = null;
    await vi.advanceTimersByTimeAsync(10_000);
    await vi.waitFor(() => expect(k.view().trouble).toBeNull());
  } finally {
    vi.useRealTimers();
  }
});

it("counts nothing twice that has just left the pool in public", async () => {
  // The SDK marks such a note only once the chain can no longer take the block back.
  vi.mocked(flows.takeOutInPublic).mockResolvedValue(HASH);
  await ready();
  expect(await k.exit("all")).toBe(true);
  expect(k.view().pool).toEqual({ ready: [], waiting: [], refused: [] });
  expect(await k.exit("all")).toBe(false);
  expect(k.view().trouble).toContain("nothing in the pool");
  usdt = e(100);
  expect(await k.back(BIG)).toBe(true);
  expect(sent.map((t) => t.to)).toEqual([USDT, BIG]);
});

it("turns loose shares into USDT without telling our own server how many", async () => {
  const asking: number[] = [];
  vi.mocked(flows.sharesToUsdt).mockImplementation(async () => (asking.push(near), (shares = 0n), HASH));
  await ready();
  shares = e(20);
  expect(await k.back(BIG)).toBe(true);
  shares = e(20);
  expect(await k.exit("all")).toBe(true);
  expect(asking).toEqual([1, 1]);
});

it("counts the waiting from the day the money went in, also on a device that has not seen it", async () => {
  const now = Math.floor(Date.now() / 1000);
  record.deposits = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => ({ from: `0x${String(i).repeat(40)}`, asset: "0x6C17bE9c864254CA4b2d36223f31AdE94B4d64c2", shares: e(30), time: now - i * 86_400, commitment: String(i), takenBack: false }));
  // The deposit is five and a half days old. What is left of it was made by a payment just now.
  notes = [{ ...note(e(100), "SPENT"), createdAtBlock: toHex(now - 475_200) }, { ...note(e(50), "ACTIVE", CHANGE), createdAtBlock: toHex(now - 10) }];
  registered = true;
  await start({ small: [{ at: SMALL, since: 1 }] });
  expect(k.view().counts![20]).toMatchObject({ after: 5 });
});

it("counts the other people for every size, all earlier refills of this small wallet included", async () => {
  const now = Math.floor(Date.now() / 1000);
  record.deposits = Array.from({ length: 9 }, (_, i) => ({ from: `0x${String(i).repeat(40)}`, asset: "0x6C17bE9c864254CA4b2d36223f31AdE94B4d64c2", shares: e(30), time: now - 1000 - i, commitment: String(i), takenBack: false }));
  await ready();
  const { counts } = k.view();
  expect(counts![10]).toMatchObject({ after: 9, likely: 9 });
  expect(counts![10]!.enough).toBeNull();
  expect(counts![50]).toMatchObject({ after: 0, likely: 0 });
  vi.mocked(spend.payments).mockResolvedValue([{ to: SMALL, usdt: e(20), shares: e(20.1), time: now - 500, hash: HASH }, { to: BIG, usdt: e(20), shares: e(20.1), time: now - 400, hash: HASH }]);
  await ready();
  expect(k.view().counts![10]).toMatchObject({ likely: 0 });
  // Its history could not be read, so it does not know the number.
  vi.mocked(spend.payments).mockRejectedValue(new Error("Your earlier payments could not be read in full."));
  await ready();
  expect(k.view()).toMatchObject({ payments: null, counts: null });
});

it("says how many refills one small wallet can take from what is in the pool now, not from all that was ever put in", async () => {
  const now = Math.floor(Date.now() / 1000);
  record.deposits = Array.from({ length: 9 }, (_, i) => ({ from: `0x${String(i).repeat(40)}`, asset: "0x6C17bE9c864254CA4b2d36223f31AdE94B4d64c2", shares: e(300), time: now - 80 * 86_400 - i, commitment: String(i), takenBack: false }));
  registered = true;
  notes = [{ ...note(e(500)), createdAtBlock: toHex(now - 90 * 86_400) }];
  await start({ small: [{ at: SMALL, since: 1 }] });
  expect(k.view().counts![50]).toMatchObject({ place: 10, lasts: 6 });
  // Most of it went home.
  notes = [{ ...note(e(500), "SPENT"), createdAtBlock: toHex(now - 90 * 86_400) }, { ...note(e(120), "ACTIVE", CHANGE), createdAtBlock: toHex(now - 400) }];
  vi.mocked(spend.payments).mockResolvedValue([{ to: BIG, usdt: e(380), shares: e(380), time: now - 400, hash: HASH }]);
  await k.look();
  expect(k.view().counts![50]).toMatchObject({ place: 10, lasts: 2 });
});

it("keeps the day that was drawn for a refill until it has come", async () => {
  const now = Math.floor(Date.now() / 1000);
  await ready({ small: [{ at: OTHER, since: 1 }, { at: SMALL, since: 2 }] });
  expect(k.view().small[1]).toEqual({ at: SMALL, since: 2 });
  expect(await k.plan(now + 5 * 86_400)).toBe(true);
  const { day } = kept!.small[1]!;
  expect(day).toBeGreaterThan(now + 5 * 86_400);
  expect(day).toBeLessThanOrEqual(now + (5 + DRAWN_FROM.first) * 86_400);
  expect(k.view().small).toEqual([{ at: OTHER, since: 1 }, { at: SMALL, since: 2, day }]);
  // Asked again, by another tab or a day later, it stays the same: the best of many lots would be no lot.
  for (let i = 0; i < 20; i++) await k.plan(now + 5 * 86_400);
  expect(kept!.small[1]!.day).toBe(day);
  // The same small wallet once more keeps it as well.
  await k.use(SMALL, "");
  expect(kept!.small.at(-1)).toEqual({ at: SMALL, since: 2, day });
  // It came, and by then too few others fitted.
  kept!.small[1]!.day = now - 60;
  await k.plan(now + 86_400);
  expect(kept!.small[1]!.day).toBeGreaterThan(now + 86_400);
  // The page asks for a day by itself, so that takes no message away that nobody has read yet.
  vi.mocked(spend.payOut).mockRejectedValueOnce(new Error("The relayer did not answer. Nothing was sent."));
  expect(await k.refill(20)).toBe(false);
  await k.plan(now + 86_400);
  expect(k.view().trouble).toMatch(/Nothing was sent/);
});

it("draws from more days once there is a pocket to pay from meanwhile", async () => {
  const now = Math.floor(Date.now() / 1000);
  vi.mocked(spend.payments).mockResolvedValue([paidTo(OTHER, now - 5 * 86_400)]);
  await ready({ small: [{ at: OTHER, since: 1 }, { at: SMALL, since: 2 }] });
  const later = new Set<number>();
  for (let i = 0; i < 200; i++) {
    kept!.small[1]!.day = 1;
    await k.plan(now);
    later.add(kept!.small[1]!.day!);
  }
  expect(later.size).toBeGreaterThan(DRAWN_FROM.first);
  expect(Math.max(...later)).toBeLessThanOrEqual(now + DRAWN_FROM.later * 86_400);
});

it("looks again within seconds as long as a payment of another device is too new to be read", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    vi.mocked(spend.payments).mockRejectedValue(new Error("Your earlier payments could not be read in full."));
    await ready();
    expect(k.view().payments).toBeNull();
    vi.mocked(spend.payments).mockResolvedValue([paidTo(SMALL)]);
    await vi.advanceTimersByTimeAsync(10_000);
    await vi.waitFor(() => expect(k.view().payments).toHaveLength(1));
    const looks = session.discoverNotes.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(session.discoverNotes.mock.calls.length).toBe(looks);
  } finally {
    vi.useRealTimers();
  }
});

it("calls the pool neither empty nor read as long as a payment is too new, and looks again within seconds", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const list = vi.spyOn(session, "exportAccount").mockRejectedValue(new NotYet());
  try {
    await ready();
    expect(k.view()).toMatchObject({ pool: null, trouble: expect.stringContaining("not on the pool's public list yet") });
    // The USDT can go home. The BNB may still be needed.
    usdt = e(30);
    expect(await k.back(BIG)).toBe(true);
    expect(sent.map((t) => t.to)).toEqual([USDT]);
    const looksAgain = async (then: object) => {
      await vi.advanceTimersByTimeAsync(10_000);
      await vi.waitFor(() => expect(k.view()).toMatchObject(then));
    };
    list.mockImplementation(async () => ({ notes }));
    await looksAgain({ pool: { ready: [{ shares: e(100) }] }, trouble: null });
    // The same on a page that has shown the pool before.
    list.mockRejectedValue(new NotYet());
    await k.look();
    expect(k.view()).toMatchObject({ pool: { ready: [{ shares: e(100) }] }, trouble: expect.stringContaining("yet") });
    notes = [note(e(80))];
    list.mockImplementation(async () => ({ notes }));
    await looksAgain({ pool: { ready: [{ shares: e(80) }] }, trouble: null });
  } finally {
    list.mockRestore();
    vi.useRealTimers();
  }
});

it("takes money out in public also when the list of notes cannot be read: then it reads the chain alone", async () => {
  const out = vi.mocked(flows.takeOutInPublic).mockResolvedValue(HASH);
  await ready();
  const list = vi.spyOn(session, "exportAccount").mockRejectedValueOnce(new NotYet());
  expect(await k.exit("all"), k.view().trouble ?? "").toBe(true);
  list.mockRestore();
  expect(opened).toContainEqual({ exitOnly: true });
  expect(marks.open).toBe(true);
  expect(out.mock.calls.map((c) => c[1])).toEqual([NOTE]);
});

it("stays busy after a payment until the screen shows what it changed: a second press would pay again", async () => {
  await ready();
  vi.mocked(spend.payOut).mockImplementationOnce(async () => {
    notes = [note(e(100), "SPENT"), note(e(80), "ACTIVE", toHex(8, { size: 32 }))];
    vi.mocked(spend.payments).mockResolvedValue([paidTo(SMALL)]);
    return { state: "done", txHash: HASH, received: e(20) };
  });
  const before = k.view().counts;
  const free: object[] = [];
  k.watch(() => {
    const { job, payments, counts } = k.view();
    if (!job) free.push({ paid: payments!.length, counted: counts !== before });
  });
  expect(await k.refill(20)).toBe(true);
  expect(free[0]).toEqual({ paid: 1, counted: true });
  // What went wrong is said at once, and may be tried again.
  vi.mocked(spend.payOut).mockRejectedValueOnce(new Error("The relayer did not answer."));
  free.length = 0;
  expect(await k.refill(20)).toBe(false);
  expect(k.view()).toMatchObject({ job: null, trouble: "The relayer did not answer." });
});

it("does not take a look that began before a payment for one that has seen it", async () => {
  await ready();
  usdt = e(30);
  let go = () => {};
  const waits = vi.fn(() => new Promise<void>((r) => (go = r)));
  counting = waits;
  void k.look();
  await vi.waitFor(() => expect(waits).toHaveBeenCalledOnce());
  counting = null;
  const back = k.back(BIG);
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  usdt = 0n;
  go();
  expect(await back).toBe(true);
  expect(k.view().loose!.usdt).toBe(0n);
});

it("does one thing at a time, and forgets the words only when nothing is under way", async () => {
  await ready();
  let free = () => {};
  vi.mocked(spend.payOut).mockImplementationOnce(() => new Promise((r) => (free = () => r({ state: "done", txHash: HASH, received: 1n }))));
  const first = k.refill(20);
  await vi.waitFor(() => expect(spend.payOut).toHaveBeenCalled());
  expect(await k.refill(20)).toBe(false);
  expect(await k.forget()).toBe(false);
  free();
  expect(await first).toBe(true);
  expect(await k.forget()).toBe(true);
  expect([kept, k.view().address]).toEqual([null, null]);
});

it("hands nothing over once this browser no longer keeps the wallet", async () => {
  await ready();
  let refused: unknown;
  vi.mocked(spend.payOut).mockImplementationOnce(async ({ to, usdt, save }) => {
    // Somebody clears the site's data in the middle of it.
    kept = null;
    await save({ to, usdt: String(usdt), shares: "1", input: NOTE, at: 1 })?.catch((e) => { refused = e; throw e; });
    return { state: "done", txHash: HASH, received: usdt };
  });
  expect(await k.refill(20)).toBe(false);
  expect(String(refused)).toContain("no longer keeps this refill wallet, so nothing was sent");
  expect(kept).toBeNull();

  [registered, notes, usdt, bnb] = [false, [], e(100), e(0.001)];
  await start();
  vi.mocked(flows.shield).mockImplementationOnce(async (_, __, o) => {
    kept = null;
    await o!.onSent!(HASH, 3, NOTE);
    return HASH;
  });
  expect(await k.start()).toBe(false);
  expect(k.view().trouble).toContain("no longer keeps this refill wallet, so nothing was sent");
});

it("changes nothing of another wallet that has taken the place of this one meanwhile", async () => {
  const other = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
  const deposit = { hash: HASH, count: 3, commitment: NOTE, at: 1 };
  await start({ deposit: { ...deposit, count: 9 } });
  receipts[HASH] = "success";
  const theirs = { words: other, small: [], payers: [], deposit };
  // Right after this page has read what it keeps, another tab forgets it and opens the other one.
  meanwhile = () => ([kept, meanwhile] = [structuredClone(theirs), null], undefined);
  [usdt, incoming, asked] = [e(50), [transfer(BIG, e(50))], []];
  await k.look();
  expect(kept).toEqual(theirs);
  // Nor is anybody asked about its deposit in the name of this one.
  expect(asked).not.toContain(D);
});

it("a look that began before the words were typed does not hide them again", async () => {
  await start(null);
  let free = () => {};
  meanwhile = () => ((meanwhile = null), new Promise((r) => (free = r)));
  const looking = k.look();
  await vi.waitFor(() => expect(meanwhile).toBeNull());
  expect(await k.keep(WORDS)).toBe(true);
  expect(k.view().address).toBe(D);
  free();
  await looking;
  expect(k.view().address).toBe(D);
});

it("forgets nothing while a deposit or a payment is written down, even when the screen does not know of it", async () => {
  await ready();
  // Another tab has sent it.
  kept!.deposit = { hash: HASH, count: 3, commitment: NOTE, at: 1 };
  expect(k.view().sent).toBeNull();
  expect(await k.forget()).toBe(false);
  expect(k.view().trouble).toContain("still on its way");
  expect(kept!.words).toBe(WORDS);
});

it("looks once more when something may have changed while it was looking", async () => {
  await start();
  let free = () => {};
  meanwhile = () => ((meanwhile = null), new Promise((r) => (free = r)));
  const first = k.look();
  await vi.waitFor(() => expect(meanwhile).toBeNull());
  // Another tab chooses a small wallet, and the browser tells this one.
  kept!.small = [{ at: SMALL, since: 1 }];
  const second = k.look();
  free();
  await Promise.all([first, second]);
  expect(k.view().small).toHaveLength(1);
});
