/** The refill wallet's keeper: what it does by itself, what it refuses, and what it never does twice. The pool and the chain are played here. */
import { PoseidonHashService } from "@0xbow/privacy-pools-v2-sdk";
import { type Address, type Hex, TransactionReceiptNotFoundError, decodeFunctionData, erc20Abi, getAddress, pad, parseEther, toHex } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KNOWN_CODE, POOL, TEST_IN, USDT } from "../src/core/config.ts";
import { DRAWN_FROM } from "../src/core/day.ts";
import * as flows from "../src/core/flows.ts";
import { type Keeper, type Tools, createKeeper as made } from "../src/core/keeper.ts";
import { type Mark, NotYet, ways } from "../src/core/nodes.ts";
import type { Partners } from "../src/core/pocket.ts";
import * as pools from "../src/core/pool.ts";
import type { PublicRecord, Screening } from "../src/core/record.ts";
import * as spend from "../src/core/spend.ts";
import { NoFee, Unconfirmed } from "../src/core/tx.ts";
import { accountOf } from "../src/core/words.ts";
import type { Shelf } from "../src/shelf.ts";
import { Busy, type Kept, storeOn } from "../src/store.ts";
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
let price: bigint;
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
/** How often that list was compared with the contract. It takes a phone a moment. */
let compared: number;
/** The list of approved deposits is not the one in the contract. Undefined: nobody could say. */
let differs: Error | null | undefined;
/** Comparing the two goes on when this is done. */
let comparing: (() => Promise<void>) | null;
/** Those who run the pool have stopped it. */
let paused: boolean;
/** The code behind the pool's contracts, where it is another one than we know. */
let changed: Address | null;
let marks: { home: Mark[]; away: Mark[]; open: boolean };
/** Questions without a name go to the public nodes right now. */
let near: number;
/** Whose payments our own server was asked for. */
let looked: Address[];
/** Nobody says whether an address holds a contract. */
let mute: boolean;
/** The nodes tell how many transactions there are, and not what became of one. */
let silentNode: boolean;
/** Counting the people starts, and goes on when this is done. */
let counting: (() => Promise<void>) | null;
let k: Keeper;
/** One that goes on looking would be counted in the next test as well, so all of them are stopped. */
const going: Keeper[] = [];
const createKeeper = (t: Tools) => (going.push(made(t)), going.at(-1)!);

const transfer = (from: Address, value: bigint) => ({ args: { from, to: D, value } });
const note = (shares: bigint, status = "ACTIVE", commitment = NOTE) => ({ commitment, label: "0x9" as Hex, tokenId: "0x6C17bE9c864254CA4b2d36223f31AdE94B4d64c2", value: String(shares), status, createdAtBlock: "0x64" as Hex, txHash: HASH });
const session = { exportAccount: async () => ({ notes }), discoverNotes: vi.fn(async () => {}) };
let incoming: ReturnType<typeof transfer>[];
/** How often a node was asked for the payments that came in. */
let listed: number;
/** Whose transactions were counted. */
let asked: Address[];

function tools(more: Partial<Tools> = {}): Tools {
  const w = ways("http://ours", ["http://node"]);
  const client = {
    getBalance: async ({ address }: { address: Address }) => (address === D ? bnb : 0n),
    getGasPrice: async () => price,
    getStorageAt: async ({ address }: { address: Address }) => (silentNode ? Promise.reject(new Error("no answer")) : pad(address === changed ? OTHER : KNOWN_CODE.find(([at]) => at === address)![1])),
    getBlockNumber: async () => 100_000n,
    getTransactionCount: async ({ address }: { address: Address }) => (asked.push(address), address === D ? nonce : address === OTHER ? 1_000_000 : 12),
    getCode: async ({ address }: { address: Address }) => (mute ? Promise.reject(new Error("no answer")) : address === ROUTER ? "0x6080" : address === BIG ? `0xef0100${"11".repeat(20)}` : undefined),
    getTransactionReceipt: async ({ hash }: { hash: Hex }) => {
      if (!receipts[hash]) throw silentNode ? new Error("no answer") : new TransactionReceiptNotFoundError({ hash });
      return { status: receipts[hash] };
    },
    getLogs: async () => (listed++, incoming),
    estimateGas: async () => 21_000n,
    readContract: async ({ address, functionName, args = [] }: { address: Address; functionName: string; args?: any[] }) => {
      if (args[0] === POOL.poolVault) await counting?.();
      if (functionName === "balanceOf") return args[0] !== D ? e(4000) : address === USDT ? usdt : shares;
      if (functionName === "paused") return paused;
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
      return { session, relayer: pays && !down ? THROUGH_US : null, home: pays ? async () => (straight++, down === "relayer" ? null : STRAIGHT) : null, address: D, chain: client, keys: { viewingPublicKey: "0x99" }, sealed, latest: () => record, screening: () => (o.exitOnly ? null : lists), missed: () => missed, differs: async () => (compared++, await comparing?.(), differs) } as never;
    },
    send: () => async (tx, onSent) => (sent.push(tx), onSent?.(HASH, nonce), HASH),
    pause: async () => {},
    partners: async (of) => (looked.push(of), partners[of] ?? { with: [], complete: true }),
    receivers: async () => [],
    ...more,
  };
}
const start = async (o: Partial<Kept> | null = {}, more: Partial<Tools> = {}) => {
  // One that goes on looking would be counted as well.
  k?.stop();
  kept = o && { words: WORDS, small: [], payers: [], ...o };
  k = createKeeper(tools(more));
  await k.look();
};
beforeEach(() => {
  [usdt, bnb, shares, registered, nonce, down, missed] = [0n, 0n, 0n, false, 3, null, null];
  [notes, sent, opened, incoming, asked, price] = [[], [], [], [], [], 50_000_000n];
  [partners, receipts, marks] = [{}, {}, { home: [], away: [], open: false }];
  [differs, comparing, paused, compared, silentNode] = [null, null, false, 0, false];
  changed = null;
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
  return () => going.splice(0).forEach((one) => one.stop());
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

describe("while only invited people test it with real money", () => {
  const test = { most: TEST_IN };
  it("puts in at most 20 USDT, and the rest stays in the refill wallet", async () => {
    [usdt, bnb] = [e(300), e(0.001)];
    await start({}, test);
    expect(k.view().most).toBe(20);
    expect(await k.start()).toBe(true);
    expect(vi.mocked(flows.shield).mock.calls[0]![1]).toBe(e(20));
    [notes, registered] = [[note(e(15))], true];
    expect(await k.start()).toBe(false);
    expect(k.view().trouble).toContain("at most 20 USDT");
    expect(flows.shield).toHaveBeenCalledOnce();
  });
  it("puts nothing in when any of the pool's contracts has other code than we have tested, or when nobody says which", async () => {
    [usdt, bnb] = [e(15), e(0.001)];
    await start({}, test);
    for (const [at] of KNOWN_CODE) {
      changed = at;
      expect(await k.start()).toBe(false);
      expect(k.view().trouble).toContain("has changed since we tested it");
    }
    [changed, silentNode] = [null, true];
    expect(await k.start()).toBe(false);
    expect(flows.shield).not.toHaveBeenCalled();
    expect(pools.registerKeystore).not.toHaveBeenCalled();
    silentNode = false;
    expect(await k.start()).toBe(true);
  });
  it("lets the money out whatever has changed", async () => {
    [notes, registered, changed] = [[note(e(15))], true, POOL.poolVault];
    await start({}, test);
    await k.exit("all");
    expect(k.view().trouble ?? "").not.toContain("has changed");
  });
});

it("asks for no more BNB than the fees can cost, whatever price a server names", async () => {
  [usdt, bnb, price] = [e(100), e(0.001), 1_000_000_000_000n];
  await start();
  expect(await k.start()).toBe(false);
  expect(k.view().trouble).toBe("BNB Chain's price for this step looks wrong, so nothing was sent. Try again in a minute.");
  expect(flows.shield).not.toHaveBeenCalled();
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

it("does not wait for what was written down while the device's clock was wrong: a time that has not come yet counts as lost, with room for a clock that is a little off", async () => {
  [usdt, bnb] = [e(100), e(0.001)];
  const now = Math.floor(Date.now() / 1000);
  const deposit = { hash: HASH, count: 3, commitment: NOTE, at: now + 86_400 };
  await start({ deposit });
  expect(k.view().sent).toEqual(deposit);
  expect(await k.back(BIG), k.view().trouble ?? "").toBe(true);
  usdt = e(100);
  await start({ deposit });
  expect(await k.start(), k.view().trouble ?? "").toBe(true);
  registered = true;
  notes = [note(e(100))];
  receipts = {};
  vi.mocked(flows.takeOutInPublic).mockResolvedValue(HASH);
  await start({ step: { hash: HASH, count: 3, commitment: NOTE, at: now + 86_400 } });
  expect(await k.exit("all"), k.view().trouble ?? "").toBe(true);
  // Another tab may count its seconds a little differently.
  await start({ deposit: { ...deposit, at: now + 30 } });
  expect(await k.back(BIG)).toBe(false);
  expect(k.view().trouble).toContain("on its way");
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
  expect(k.view().trouble).toContain("has ended meanwhile");
  await ready({ attempt: never });
  expect(await k.forget()).toBe(true);
});

it("asks nobody what became of a payment that never left this device: any other may go next", async () => {
  vi.mocked(spend.settleAttempt).mockResolvedValue("open");
  await ready({ attempt: { to: SMALL, usdt: String(e(20)), shares: "1", input: NOTE, at: 1 } });
  expect(await k.home(BIG, 50), k.view().trouble ?? "").toBe(true);
  expect(spend.settleAttempt).not.toHaveBeenCalled();
});

it("names the wallet that a late payment went to, when it is not the one in use", async () => {
  const attempt = { to: OTHER, usdt: String(e(20)), shares: "1", input: NOTE, at: 1, outputs: [HASH] };
  const state = vi.mocked(spend.settleAttempt);
  const both = { small: [{ at: OTHER, since: 1 }, { at: SMALL, since: 2 }] };
  for (const [to, where] of [[OTHER, "your older small wallet 0x0000…0B03"], [SMALL, "your small wallet"]] as const) {
    state.mockResolvedValue("open");
    await ready({ ...both, attempt: { ...attempt, to } });
    state.mockResolvedValue("done");
    expect(await k.refill(10)).toBe(false);
    expect(k.view().trouble).toBe(`Your last payment went through after all, so nothing was sent now. Look at ${where} before you go on.`);
  }
});

it("says which of two payments went through, when it was not the last one", async () => {
  const attempt = { to: SMALL, usdt: String(e(10)), shares: "1", input: NOTE, at: 1, outputs: [HASH] };
  const both = { small: [{ at: OTHER, since: 1 }, { at: SMALL, since: 2 }] };
  const first = { ...paidTo(OTHER), usdt: e(20) + 22n, spent: [NOTE] };
  const said = "Your last payment, 10 USDT to 0x0000…0B02, did not go through. Another one did: 20 USDT to 0x0000…0B03.";
  const state = vi.mocked(spend.settleAttempt);
  const read = vi.mocked(spend.payments);
  state.mockResolvedValue("open");
  await ready({ ...both, attempt });
  // Found out by a look, and not before everybody's payments could be read.
  state.mockResolvedValue("lost");
  read.mockRejectedValueOnce(new Error("Your earlier payments could not be read in full."));
  await k.look();
  expect(k.view()).toMatchObject({ open: null, trouble: null });
  read.mockResolvedValue([first]);
  await k.look();
  expect(k.view()).toMatchObject({ trouble: said, by: "command" });
  await k.look();
  expect(k.view().trouble).toBe(said);
  k.hush();
  await k.look();
  expect(k.view().trouble).toBeNull();
  // Found out by the press of a button.
  read.mockResolvedValue([]);
  state.mockResolvedValue("open");
  await ready({ ...both, attempt });
  state.mockResolvedValue("lost");
  read.mockResolvedValue([first]);
  expect(await k.refill(10)).toBe(false);
  expect(k.view().trouble).toBe(`Nothing was sent now. ${said}`);
  expect(spend.payOut).not.toHaveBeenCalled();
  // The same payment, sent by another device: it has arrived, and there is nothing to say about another one.
  for (const [other, words] of [[{ ...first, to: SMALL, usdt: e(10) }, null], [{ ...first, to: null, usdt: 0n }, null], [{ ...first, spent: [toHex(9, { size: 32 })] }, null]] as const) {
    read.mockResolvedValue([]);
    state.mockResolvedValue("open");
    await ready({ ...both, attempt });
    state.mockResolvedValue("lost");
    read.mockResolvedValue([other]);
    await k.look();
    expect(k.view()).toMatchObject({ open: null, trouble: words });
  }
});

it("does not go on saying that nothing was sent when the payment that was tried again has arrived meanwhile", async () => {
  const attempt = { to: SMALL, usdt: String(e(20)), shares: "1", input: NOTE, at: 1, outputs: [HASH] };
  const state = vi.mocked(spend.settleAttempt);
  state.mockResolvedValue("unspent");
  await ready({ attempt });
  vi.mocked(spend.payOut).mockRejectedValueOnce(new Error("The proof could not be made, so nothing was sent. Your money is still in the pool."));
  expect(await k.refill(20)).toBe(false);
  expect(k.view().trouble).toContain("The proof could not be made");
  await k.look();
  expect(k.view().trouble).toContain("The proof could not be made");
  state.mockResolvedValue("done");
  await k.look();
  expect(k.view()).toMatchObject({ open: null, trouble: null });
});

it("does not go on saying that another tab is busy when that one's payment has arrived", async () => {
  await ready();
  const t = tools();
  t.store.withLock = async () => {
    throw new Busy();
  };
  k.stop();
  k = createKeeper(t);
  await k.look();
  expect(await k.refill(20)).toBe(false);
  expect(k.view().trouble).toContain("is busy with another step");
  await k.look();
  expect(k.view().trouble).toContain("is busy with another step");
  notes = [note(e(100), "SPENT"), note(e(80), "ACTIVE", CHANGE)];
  await k.look();
  expect(k.view().trouble).toBeNull();
});

it("says what is left to do when 0xbow has refused the deposit behind an open payment meanwhile", async () => {
  vi.mocked(spend.settleAttempt).mockResolvedValue("open");
  await ready({ attempt: { to: SMALL, usdt: String(e(20)), shares: "1", input: NOTE, at: 1, outputs: [HASH] } });
  notes = [note(e(100), "REJECTED"), note(e(500), "ACTIVE", CHANGE)];
  await k.look();
  expect(await k.home(BIG, 200)).toBe(false);
  expect(k.view().trouble).toBe("0xbow has refused the deposit that your last payment came from, and that payment is still open. Take the refused deposit out in public first. Nothing was sent now.");
  expect(spend.payOut).not.toHaveBeenCalled();
});

it.each([["refused", "REJECTED"], ["checked once more", "PENDING"]])("a payment that was turned away holds up no other when its deposit is %s after all", async (_, status) => {
  // The pool takes no proof that was made with an older list, so nothing of that one can still go through.
  vi.mocked(spend.settleAttempt).mockResolvedValue("open");
  const attempt = { to: SMALL, usdt: String(e(20)), shares: "1", input: NOTE, at: 1, outputs: [HASH], turnedAway: true as const };
  for (const go of [() => k.refill(20, true), () => k.home(BIG, 200)]) {
    await ready({ attempt });
    notes = [note(e(100), status), note(e(500), "ACTIVE", CHANGE)];
    await k.look();
    expect(await go(), k.view().trouble ?? "").toBe(true);
    expect(vi.mocked(spend.payOut).mock.calls.at(-1)![0].repeats).toBeUndefined();
    expect(kept).not.toHaveProperty("attempt");
  }
  // Somebody has spent the same note, and the chain does not say yet who. What is said then stays on the page.
  await ready({ attempt });
  notes = [note(e(100), "SPENT"), note(e(500), "ACTIVE", CHANGE)];
  await k.look();
  vi.mocked(spend.payOut).mockClear();
  expect(await k.home(BIG, 50)).toBe(false);
  expect(spend.payOut).not.toHaveBeenCalled();
  expect(kept).toHaveProperty("attempt");
  expect(k.view().trouble).toBe("Your last payment was turned away, and it could not be read just now what became of its money. Nothing was sent now. Try again in a minute.");
});

it("goes on saying that another tab is busy when 0xbow has approved something meanwhile, or the payments were unread before", async () => {
  const later = note(e(50), "PENDING", CHANGE);
  for (const [before, between] of [
    [() => (notes = [note(e(100)), later]), () => (notes = [note(e(100)), { ...later, status: "ACTIVE" }])],
    [() => vi.mocked(spend.payments).mockRejectedValueOnce(new Error("Your earlier payments could not be read in full.")), () => {}],
  ]) {
    await ready();
    before!();
    const t = tools();
    t.store.withLock = async () => {
      throw new Busy();
    };
    k.stop();
    k = createKeeper(t);
    await k.look();
    between!();
    expect(await k.refill(20)).toBe(false);
    expect(k.view().trouble).toContain("is busy with another step");
  }
});

it("remembers how much of what 0xbow refused was taken out again, as long as its lists can be read", async () => {
  const mine = { ...note(e(20), "PENDING", toHex(8, { size: 32 })), label: "0x8" as Hex };
  [registered, notes] = [true, [mine, note(e(50))]];
  lists = { refused: new Set([BigInt((await PoseidonHashService.create()).hash(["0x8"]))]), asks: new Set() };
  await start({ small: [{ at: SMALL, since: 1 }] });
  expect(k.view().pool!.refused).toHaveLength(1);
  expect(k.view().pool).not.toHaveProperty("denied");
  notes = [{ ...mine, status: "EXITED" }, note(e(50))];
  await k.look();
  expect(k.view().pool).toMatchObject({ refused: [], denied: [e(20)] });
  // The newest first, and each by itself: together they are no money that ever came back.
  const older = { ...mine, commitment: toHex(9, { size: 32 }), value: String(e(70)), createdAtBlock: "0x0" as Hex, status: "EXITED" };
  notes = [older, { ...mine, status: "EXITED" }];
  await k.look();
  expect(k.view().pool).toMatchObject({ denied: [e(20), e(70)] });
  // What a payment has spent did not come back.
  notes = [{ ...mine, status: "SPENT" }, note(e(50))];
  await k.look();
  expect(k.view().pool).not.toHaveProperty("denied");
  [notes, lists] = [[{ ...mine, status: "EXITED" }, note(e(50))], null];
  await k.look();
  expect(k.view().pool).not.toHaveProperty("denied");
});

it("says what is left in the pool when another device has paid out of a deposit while everything was taken out", async () => {
  [registered, bnb, notes] = [true, e(0.001), [note(e(100)), note(e(50), "ACTIVE", CHANGE)]];
  await start();
  const rest = toHex(12, { size: 32 });
  const out = vi.mocked(flows.takeOutInPublic).mockImplementation(async (_, commitment, __, done) => {
    if (commitment === CHANGE) {
      notes = [notes[0]!, note(e(50), "SPENT", CHANGE), note(e(29.76), "ACTIVE", rest)];
      throw new flows.Gone();
    }
    notes = notes.map((n) => (n.commitment === commitment ? { ...n, status: "EXITED" } : n));
    usdt = e(100);
    done?.();
    return HASH;
  });
  expect(await k.exit("all")).toBe(false);
  // Not by itself: whoever takes out what a payment left over shows whose payment that was.
  expect(out.mock.calls.map((c) => c[1])).toEqual([NOTE, CHANGE]);
  expect(k.view().trouble).toBe("Another payment has gone out meanwhile, perhaps from another device. What it left is still in the pool. The rest of your money is out already and lies in your refill wallet.");
  expect(k.view().pool!.ready).toMatchObject([{ commitment: rest }]);
  // Nothing was left.
  notes = [note(e(100)), note(e(50), "ACTIVE", CHANGE)];
  out.mockImplementation(async (_, commitment, __, done) => {
    notes = notes.map((n) => (n.commitment === commitment ? { ...n, status: commitment === CHANGE ? "SPENT" : "EXITED" } : n));
    if (commitment === CHANGE) throw new flows.Gone();
    done?.();
    return HASH;
  });
  await start();
  expect(await k.exit("all"), k.view().trouble ?? "").toBe(true);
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
  // A contract is nobody's savings wallet.
  expect(kept!.homes).toEqual([OTHER]);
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
  vi.mocked(flows.sharesToUsdt).mockImplementation(async () => (asking.push(near), ([usdt, shares] = [e(20.12), 0n]), HASH));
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

it("looks less and less often for money that does not come, and for a payment that nobody sees", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    const looks = async (ms: number) => {
      const before = session.discoverNotes.mock.calls.length;
      await vi.advanceTimersByTimeAsync(ms);
      return session.discoverNotes.mock.calls.length - before;
    };
    const HOUR = 3_600_000;
    registered = true;
    await start();
    expect(await looks(60_000)).toBeGreaterThanOrEqual(10);
    await looks(2 * HOUR);
    // Money may still come after hours.
    const later = await looks(HOUR);
    expect(later).toBeLessThanOrEqual(30);
    expect(later).toBeGreaterThanOrEqual(28);
    // The same for a payment that nobody has seen for an hour.
    vi.mocked(spend.settleAttempt).mockResolvedValue("open");
    await ready({ attempt: { to: SMALL, usdt: String(e(20)), shares: "1", input: NOTE, at: Math.floor(Date.now() / 1000), outputs: [HASH] } });
    expect(await looks(60_000)).toBeGreaterThanOrEqual(5);
    await looks(HOUR);
    expect(await looks(HOUR)).toBeLessThanOrEqual(61);
    // Nor is one asked for every few seconds until the day comes that a wrong clock had written down.
    await ready({ attempt: { to: SMALL, usdt: String(e(20)), shares: "1", input: NOTE, at: Math.floor(Date.now() / 1000) + 86_400, outputs: [HASH] } });
    expect(await looks(HOUR)).toBeLessThanOrEqual(61);
  } finally {
    vi.useRealTimers();
  }
});

it("asks less and less often while nobody answers, and within seconds again after the first answer", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    const looks = async (ms: number) => {
      const before = opened.length;
      await vi.advanceTimersByTimeAsync(ms);
      return opened.length - before;
    };
    down = "index";
    await ready();
    expect(await looks(40_000)).toBeGreaterThanOrEqual(3);
    await looks(600_000);
    // The whole day of a page in front of an index that is down.
    const hour = await looks(3_600_000);
    expect(hour).toBeGreaterThanOrEqual(11);
    expect(hour).toBeLessThanOrEqual(12);
    // A press on a button asks at once.
    await k.look();
    expect(await looks(0)).toBe(0);
    down = null;
    await vi.advanceTimersByTimeAsync(300_000);
    await vi.waitFor(() => expect(k.view()).toMatchObject({ pool: { ready: [{ shares: e(100) }] }, trouble: null }));
    missed = SILENT;
    await k.look();
    missed = null;
    await vi.advanceTimersByTimeAsync(10_000);
    await vi.waitFor(() => expect(k.view().trouble).toBeNull());
  } finally {
    vi.useRealTimers();
  }
});

it("asks every minute for the pool's approval in the first hour, and every five minutes after that", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    const looks = async (ms: number) => {
      const before = session.discoverNotes.mock.calls.length;
      await vi.advanceTimersByTimeAsync(ms);
      return session.discoverNotes.mock.calls.length - before;
    };
    registered = true;
    notes = [{ ...note(e(100), "PENDING"), createdAtBlock: toHex(Math.floor(Date.now() / 1000)) }];
    await start({ small: [{ at: SMALL, since: 1 }] });
    expect(k.view().pool!.waiting).toHaveLength(1);
    expect(await looks(600_000)).toBeGreaterThanOrEqual(9);
    await looks(3_600_000);
    expect(await looks(3_600_000)).toBeLessThanOrEqual(13);
  } finally {
    vi.useRealTimers();
  }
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
const OTHER_WORDS = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

it("says that what it kept is damaged, touches nothing of it, and takes the 12 words again", async () => {
  await start({ words: "no twelve words" });
  expect(k.view()).toMatchObject({ address: null, damaged: true, trouble: expect.stringContaining("can no longer be read") });
  expect(kept!.words).toBe("no twelve words");
  expect(await k.keep("test test")).toBe(false);
  expect(kept!.words).toBe("no twelve words");
  expect(await k.keep(WORDS), k.view().trouble ?? "").toBe(true);
  await k.look();
  expect(kept).toEqual({ words: WORDS, small: [], payers: [] });
  expect(k.view()).toMatchObject({ address: D, damaged: false, trouble: null });
});

it("opens the account anew when another tab has put another wallet in the place of this one", async () => {
  registered = true;
  notes = [note(e(100))];
  bnb = e(0.001);
  const opens: Address[] = [];
  const t = tools();
  kept = { words: WORDS, small: [{ at: SMALL, since: 1 }], payers: [] };
  k = createKeeper({ ...t, open: async (a, o) => (opens.push(a.address), { ...(await t.open(a, o)), address: a.address }) });
  await k.look();
  expect(opens).toEqual([D]);
  kept = { words: OTHER_WORDS, small: [{ at: OTHER, since: 1 }], payers: [] };
  await k.look();
  const other = accountOf(OTHER_WORDS).address;
  expect(k.view().address).toBe(other);
  // A payment of the new wallet must never be made with the notes of the old one.
  expect(opens).toEqual([D, other]);
});

it("does nothing for the wallet on the screen once another tab has opened another one", async () => {
  const words = "Another refill wallet has been opened in this browser meanwhile, perhaps in another tab, so nothing was done.";
  const presses: Record<string, () => Promise<unknown>> = {
    refill: () => k.refill(20, true),
    home: () => k.home(BIG, 20, true),
    start: () => k.start(),
    back: () => k.back(BIG, true),
    exit: () => k.exit("all"),
    use: () => k.use(OTHER),
    forget: () => k.forget(),
  };
  for (const [what, press] of Object.entries(presses)) {
    await ready();
    [bnb, usdt, sent.length] = [e(0.01), e(50), 0];
    // The browser tells this tab a moment later, or while it waits for an answer.
    kept = { words: OTHER_WORDS, small: [{ at: ROUTER, since: 1 }], payers: [] };
    expect(await press(), what).toBe(false);
    expect(k.view().trouble, what).toBe(words);
    expect(kept, what).toEqual({ words: OTHER_WORDS, small: [{ at: ROUTER, since: 1 }], payers: [] });
  }
  for (const f of [spend.payOut, flows.shield, flows.takeOutInPublic]) expect(f).not.toHaveBeenCalled();
  expect(sent).toEqual([]);
  await ready();
  kept = { words: OTHER_WORDS, small: [], payers: [] };
  await expect(k.check(OTHER)).rejects.toThrow(words);
  expect([await k.words(), k.view().trouble]).toEqual([null, words]);
});

it("offers no payment while it is not read again what became of one that another tab has settled", async () => {
  const attempt = { to: SMALL, usdt: String(e(5)), shares: "1", input: NOTE, at: 1, outputs: [HASH] };
  vi.mocked(spend.settleAttempt).mockResolvedValue("open");
  await ready({ attempt });
  expect(k.view()).toMatchObject({ open: attempt, payments: [], counts: expect.anything() });
  // The other tab has seen it arrive and strikes it out. The index takes its time.
  delete kept!.attempt;
  let answer = () => {};
  session.discoverNotes.mockImplementationOnce(() => new Promise<void>((r) => (answer = r)));
  const looking = k.look();
  await vi.waitFor(() => expect(k.view().open).toBeNull());
  expect(k.view()).toMatchObject({ payments: null, counts: null });
  answer();
  await looking;
  expect(k.view()).toMatchObject({ payments: [], counts: expect.anything() });
});

it("pays nothing when money has left the pool since the page last showed what is in it, from another tab or another device", async () => {
  const pays = vi.mocked(spend.payOut).mockImplementation(async (o) => {
    await o.still?.();
    return { state: "done", txHash: HASH, received: o.usdt };
  });
  for (const press of [() => k.refill(5, true), () => k.home(BIG, 5)]) {
    await ready();
    expect(await press(), k.view().trouble ?? "").toBe(true);
    // Another device has paid. This page looks every five minutes only.
    notes = [note(e(100), "SPENT"), note(e(95), "ACTIVE", N2)];
    expect(await press()).toBe(false);
    expect(k.view().trouble).toBe("A payment has left the pool since this page last looked, from another tab or another device. So nothing was sent now. Look at your balances before you go on.");
    // By now the page shows it.
    expect(await press(), k.view().trouble ?? "").toBe(true);
    // Money that came in or was approved meanwhile is no reason.
    notes.push(note(e(30), "ACTIVE", N1));
    expect(await press(), k.view().trouble ?? "").toBe(true);
    // Pressed while a look was reading it.
    notes = [note(e(100), "SPENT"), note(e(95), "SPENT", N2), note(e(90), "ACTIVE", HASH), note(e(30), "ACTIVE", N1)];
    const looking = k.look();
    const pressed = press();
    await looking;
    expect(await pressed).toBe(false);
  }
  expect(pays).toHaveBeenCalled();
});

it("does not say that the pool is empty while it reads a first deposit that another tab has seen land", async () => {
  bnb = e(0.01);
  registered = true;
  await start({ deposit: { hash: HASH, count: 3, commitment: NOTE, at: Math.floor(Date.now() / 1000) } });
  expect(k.view()).toMatchObject({ sent: { hash: HASH }, pool: { ready: [], waiting: [] } });
  delete kept!.deposit;
  notes = [note(e(30), "PENDING")];
  let answer = () => {};
  session.discoverNotes.mockImplementationOnce(() => new Promise<void>((r) => (answer = r)));
  const looking = k.look();
  await vi.waitFor(() => expect(k.view().sent).toBeNull());
  expect(k.view().pool).toBeNull();
  answer();
  await looking;
  expect(k.view().pool!.waiting).toHaveLength(1);
});

it("looks for new notes each time, and not only when it opens the account", async () => {
  await ready();
  const before = session.discoverNotes.mock.calls.length;
  await k.look();
  expect(session.discoverNotes.mock.calls.length).toBe(before + 1);
});

it("shows nothing of a wallet that this browser keeps no more, however late the answer about it comes", async () => {
  // Another tab has forgotten it.
  await ready();
  kept = null;
  await k.look();
  expect(k.view()).toMatchObject({ address: null, pool: null, payments: null, loose: null, trouble: null });
  // Forgotten here while a look waits for an answer: the balance, the notes, the list of payments.
  const slow = async (hold: (wait: Promise<void>, held: () => void) => void) => {
    await ready();
    let go = () => {};
    let held = () => {};
    const waits = new Promise<void>((r) => (held = r));
    hold(new Promise((r) => (go = r)), held);
    const looking = k.look();
    await waits;
    expect(await k.forget()).toBe(true);
    go();
    await looking;
    expect(k.view()).toMatchObject({ address: null, pool: null, payments: null, loose: null, holds: null, rate: null, counts: null });
  };
  await slow((wait, held) => void session.discoverNotes.mockImplementationOnce(async () => (held(), wait)));
  await slow((wait, held) => {
    notes = [note(e(100), "SPENT"), note(e(80), "ACTIVE", CHANGE)];
    vi.mocked(spend.payments).mockImplementationOnce(async () => (held(), await wait, []));
  });
});

it("reads who got the payments again only after one was made", async () => {
  await ready();
  await k.look();
  await k.look();
  expect(spend.payments).toHaveBeenCalledOnce();
  notes = [note(e(100), "SPENT"), note(e(80), "ACTIVE", CHANGE)];
  await k.look();
  expect(spend.payments).toHaveBeenCalledTimes(2);
});

const LEFT = "Your money has left the pool and is in your wallet as ppUSDT. One step is left: turn it into USDT.";
const [N1, N2] = [toHex(21, { size: 32 }), toHex(22, { size: 32 })];

it("counts nothing twice when a note has left the pool and only the last step failed, and the next press just finishes it", async () => {
  await ready();
  // As flows.ts does it: the note is out, its shares lie in the wallet, the last step did not work.
  vi.mocked(flows.takeOutInPublic).mockImplementationOnce(async (_, __, ___, onLeft) => {
    onLeft?.();
    shares = e(100);
    throw new Error(LEFT);
  });
  vi.mocked(flows.takeOutInPublic).mockImplementation(async () => {
    throw new flows.Gone();
  });
  vi.mocked(flows.sharesToUsdt).mockRejectedValueOnce(new Error("paused")).mockImplementation(async () => ((usdt += shares), (shares = 0n), HASH));
  expect(await k.exit("all")).toBe(false);
  expect(k.view().trouble).toContain("One step is left");
  const v = k.view();
  const all = [...v.pool!.ready, ...v.pool!.waiting].reduce((s, n) => s + n.shares, 0n) + v.loose!.shares;
  expect(all).toBe(e(100));
  expect(await k.exit("all"), k.view().trouble ?? "").toBe(true);
  expect([usdt, shares]).toEqual([e(100), 0n]);
});

it("takes every note out of the pool also while ppUSDT cannot be turned into USDT", async () => {
  await ready();
  notes = [note(e(60), "ACTIVE", N1), note(e(40), "ACTIVE", N2)];
  await k.look();
  const out = vi.mocked(flows.takeOutInPublic).mockImplementation(async (_, c, __, onLeft) => {
    onLeft?.();
    const n = notes.find((n) => n.commitment === c)!;
    shares += BigInt(n.value);
    notes = notes.map((m) => (m === n ? { ...n, status: "EXITED" } : m));
    throw new Error(LEFT);
  });
  vi.mocked(flows.sharesToUsdt).mockRejectedValue(new Error("paused"));
  for (let press = 0; press < 5; press++) await k.exit("all");
  expect(out.mock.calls.map((c) => c[1])).toEqual([N1, N2]);
});

it("sends the USDT back also while ppUSDT cannot be turned into USDT", async () => {
  await ready();
  [usdt, shares] = [e(50), 1n];
  vi.mocked(flows.sharesToUsdt).mockRejectedValue(new Error("paused"));
  expect(await k.back(BIG)).toBe(false);
  expect(sent.map((t) => t.to)).toEqual([USDT]);
  expect(k.view().trouble).toBe("A part of your money lies in your refill wallet as ppUSDT and could not be turned into USDT. The USDT has been sent. Try again later.");
  // Less than a cent is no money that anybody waits for, and a payment of its own for it only costs BNB.
  [usdt, shares, sent] = [49_803_330_722_062n, e(50), []];
  await k.look();
  expect(await k.back(BIG)).toBe(false);
  expect([k.view().trouble, sent]).toEqual(["Your money lies in your refill wallet as ppUSDT and could not be turned into USDT. Try again later.", []]);
});

it("does not say that money is back, nor ask for more of it, when another device has put it into the pool meanwhile", async () => {
  const said = "Money has left your refill wallet since this page last looked, so nothing was sent now. Look at your balances before you go on.";
  [usdt, bnb] = [e(30), e(0.01)];
  for (const press of [() => k.back(BIG), () => k.start()]) {
    usdt = e(30);
    await start();
    expect(k.view().loose!.usdt).toBe(e(30));
    usdt = 0n;
    expect(await press()).toBe(false);
    expect([k.view().trouble, sent, vi.mocked(flows.shield).mock.calls.length]).toEqual([said, [], 0]);
  }
  // While the shares were being turned into USDT, too.
  [usdt, shares] = [e(30), e(5)];
  await start();
  vi.mocked(flows.sharesToUsdt).mockImplementationOnce(async () => ((usdt = e(5)), (shares = 0n), HASH));
  expect(await k.back(BIG)).toBe(false);
  expect([k.view().trouble, sent]).toEqual([said, []]);
  // More than the page has shown is no reason to stop.
  [usdt, shares] = [e(30), 0n];
  await start();
  usdt = e(40);
  expect(await k.back(BIG), k.view().trouble ?? "").toBe(true);
  expect(sent.map((t) => t.to)).toEqual([USDT, BIG]);
});

it("puts nothing into a pool that is paused, and registers nobody there", async () => {
  [usdt, bnb, paused] = [e(30), e(0.01), true];
  await start();
  expect(await k.start()).toBe(false);
  expect(k.view().trouble).toBe("The pool is paused: until those who run it open it again, it takes no money and makes no payment. Only the way out in public still works. Nothing was sent. Your money is still in your refill wallet.");
  expect([vi.mocked(pools.registerKeystore).mock.calls, vi.mocked(flows.shield).mock.calls]).toEqual([[], []]);
});

it("does not blame another tab or device for its own payment when the look after it got no answer", async () => {
  await ready();
  let first = true;
  vi.mocked(spend.payOut).mockImplementation(async (o) => {
    await o.still?.();
    await o.save({ to: o.to, usdt: String(o.usdt), shares: "1", input: NOTE, at: 1, outputs: [HASH] });
    if (first) {
      notes = [note(e(100), "SPENT"), note(e(80), "ACTIVE", CHANGE)];
      session.discoverNotes.mockRejectedValueOnce(new Error("Note discovery failed"));
    }
    first = false;
    await o.save(null);
    return { state: "done", txHash: HASH, received: o.usdt };
  });
  expect(await k.refill(20, true), k.view().trouble ?? "").toBe(true);
  // What was counted before it no longer holds, so the next refill waits until the page has looked.
  expect([k.view().payments, k.view().counts]).toEqual([null, null]);
  expect(await k.home(BIG, 5, true), k.view().trouble ?? "").toBe(true);
});

it("calls the pool empty when everything has left it, also when nobody can say who was paid", async () => {
  registered = true;
  vi.mocked(spend.payments).mockRejectedValue(new Error("Your earlier payments could not be read in full."));
  vi.mocked(spend.bearsOut).mockResolvedValue(true);
  notes = [note(e(60), "SPENT"), note(e(40), "EXITED", N2)];
  await start({ small: [{ at: SMALL, since: 1 }] });
  expect(k.view()).toMatchObject({ payments: null, unread: false });
  // Not when something is in there, nor when the list does not fit the payments.
  vi.mocked(spend.bearsOut).mockResolvedValue(false);
  await start({ small: [{ at: SMALL, since: 1 }] });
  expect(k.view().unread).toBe(true);
  vi.mocked(spend.bearsOut).mockResolvedValue(true);
  notes = [note(e(60), "SPENT"), note(e(40), "ACTIVE", N2)];
  await start({ small: [{ at: SMALL, since: 1 }] });
  expect(k.view().unread).toBe(true);
  vi.mocked(spend.bearsOut).mockReset();
});

it("says so when a payment did not go through because its money was taken out in public meanwhile", async () => {
  const attempt = { to: SMALL, usdt: String(e(5)), shares: "1", input: NOTE, at: 1, outputs: [HASH] };
  const said = "Your last payment, 5 USDT to 0x0000…0B02, did not go through. Its money was taken out of the pool in public meanwhile.";
  vi.mocked(spend.settleAttempt).mockResolvedValue("open");
  await ready({ attempt });
  vi.mocked(spend.settleAttempt).mockResolvedValue("lost");
  notes = [note(e(100), "EXITED")];
  await k.look();
  expect(k.view()).toMatchObject({ open: null, trouble: said, by: "command" });
});

it("says so when money seems to wait for an approval only because 0xbow's list and the contract do not agree", async () => {
  registered = true;
  differs = new Error("0xbow's list of approved deposits and BNB Chain do not agree right now.");
  notes = [note(e(100), "PENDING")];
  await start({ small: [{ at: SMALL, since: 1 }] });
  expect(k.view()).toMatchObject({ trouble: differs.message, by: "look" });
  expect(k.view().pool!.waiting).toHaveLength(1);
  differs = null;
  await k.look();
  expect([k.view().trouble, k.view().payments, compared]).toEqual([null, [], 2]);
  // Nobody waits, so nothing has to be compared.
  notes = [note(e(100))];
  await k.look();
  expect(compared).toBe(2);
});

describe("money that waits for 0xbow's approval may have it already", () => {
  const [HOUR, DAY] = [3_600_000, 86_400_000];
  /** What this look says about that each time it shows such money, until the end. */
  async function said() {
    const all: boolean[] = [];
    const leave = k.watch(() => void (k.view().pool?.waiting.length && all.push(k.view().doubt)));
    await k.look();
    leave();
    expect(k.view().pool!.waiting).toHaveLength(1);
    return [...new Set(all)];
  }
  /** The first look of a page. */
  const opens = () => {
    [registered, notes, kept] = [true, [note(e(100), "PENDING")], { words: WORDS, small: [{ at: SMALL, since: 1 }], payers: [] }];
    k = createKeeper(tools());
    return said();
  };
  afterEach(() => void vi.useRealTimers());

  it("says so whenever it shows such money while the list and the chain do not agree, or could not be compared", async () => {
    expect(await opens()).toEqual([false]);
    differs = new Error("0xbow's list of approved deposits and BNB Chain do not agree right now.");
    expect(await opens()).toEqual([true]);
    expect(k.view().trouble).toBe(differs.message);
    [differs, missed] = [null, SILENT];
    expect(await opens()).toEqual([true]);
    // BNB Chain did not say which list it has. That is no trouble of its own.
    [differs, missed] = [undefined, null];
    expect(await opens()).toEqual([true]);
    expect([k.view().trouble, k.view().payments]).toEqual([null, []]);
    comparing = async () => Promise.reject(new Error("Nobody can read this list."));
    expect(await opens()).toEqual([true]);
    expect(k.view().trouble).toBe("Nobody can read this list.");
    [differs, comparing] = [null, null];
    expect(await said()).toEqual([true, false]);
    expect(k.view().trouble).toBeNull();
  });
  it("does not say so while money that is really late waits, however often the page looks", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 8 * DAY });
    expect(await opens()).toEqual([false]);
    for (let i = 0; i < 5; i++) {
      vi.setSystemTime(Date.now() + 300_000);
      expect(await said()).toEqual([false]);
    }
    // Counting the people says nothing about 0xbow.
    counting = async () => Promise.reject(new Error("no answer"));
    expect(await said()).toEqual([false]);
  });
  it("says so while a page that was asleep shows what it had read long ago, and when it cannot look", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: HOUR });
    expect(await opens()).toEqual([false]);
    vi.setSystemTime(8 * DAY);
    expect(await said()).toEqual([true, false]);
    session.discoverNotes.mockRejectedValueOnce(SILENT);
    expect(await said()).toEqual([false, true]);
    expect(await said()).toEqual([true, false]);
  });
  it("says so when this device's clock was days ahead as the deposit went out", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 100 * DAY });
    /** `ahead`: of BNB Chain, in milliseconds. */
    const deposits = async (ahead: number) => {
      [usdt, bnb, notes] = [e(100), e(0.001), []];
      await start({ small: [{ at: SMALL, since: 1 }] });
      vi.mocked(flows.shield).mockImplementationOnce(async (_, amount, o) => {
        await o!.onSent!(HASH, 3, NOTE);
        [usdt, receipts[HASH]] = [0n, "success"];
        notes = [{ ...note(amount, "PENDING"), createdAtBlock: toHex(Math.floor((Date.now() - ahead) / 1000) + 5) }];
        return HASH;
      });
      expect(await k.start(), k.view().trouble ?? "").toBe(true);
      return k.view().doubt;
    };
    expect(await deposits(8 * DAY)).toBe(true);
    expect(await said()).toEqual([true]);
    // A clock that is a little off, or behind, makes no money look older than a week.
    expect(await deposits(60_000)).toBe(false);
    expect(await deposits(-8 * DAY)).toBe(false);
  });
});

it("says that 0xbow's list and the chain do not agree when that is why no proof can be made", async () => {
  await ready({ payers: [BIG] });
  const none = "The proof could not be made, so nothing was sent. Your money is still in the pool.";
  const fails = (why: string) => vi.mocked(spend.payOut).mockImplementationOnce(async () => Promise.reject(new Error(why)));
  const said = "0xbow's list of approved deposits and BNB Chain do not agree right now, so no proof can be made and nothing was sent. Your money is still in the pool. Try again in a minute.";
  differs = new Error("0xbow's list of approved deposits and BNB Chain do not agree right now.");
  // The page has been open for a while, and nothing of this person's waits for an approval.
  for (const pay of [() => k.refill(20), () => k.home(BIG, 20)]) {
    fails(none);
    expect(await pay()).toBe(false);
    expect(k.view()).toMatchObject({ trouble: said, by: "command" });
  }
  // It is asked only then: comparing takes a phone a moment.
  expect(compared).toBe(2);
  fails("The relayer made no offer. Your money is still in the pool. Try again in a minute.");
  expect(await k.refill(20)).toBe(false);
  expect(k.view().trouble).toContain("made no offer");
  expect(compared).toBe(2);
  // They agree, so it was something else.
  differs = null;
  fails(none);
  expect(await k.refill(20)).toBe(false);
  expect(k.view().trouble).toBe(none);
  // An older payment is still open. What is said goes when that one arrives.
  differs = new Error("0xbow's list of approved deposits and BNB Chain do not agree right now.");
  vi.mocked(spend.settleAttempt).mockResolvedValue("unspent");
  await ready({ attempt: { to: SMALL, usdt: String(e(20)), shares: "1", input: NOTE, at: 1, outputs: [HASH] } });
  fails(none);
  expect(await k.refill(20)).toBe(false);
  expect(k.view().trouble).toBe(said);
  vi.mocked(spend.settleAttempt).mockResolvedValue("done");
  await k.look();
  expect(k.view()).toMatchObject({ open: null, trouble: null });
});

it("does not say that a payment went through when another tab has found out that it never will", async () => {
  const attempt = { to: SMALL, usdt: String(e(20)), shares: "1", input: NOTE, at: 1, outputs: [toHex(8, { size: 32 })] };
  vi.mocked(spend.settleAttempt).mockResolvedValue("open");
  await ready({ attempt });
  expect(k.view().open).toEqual(attempt);
  // The other tab: another device has spent the note, so this payment is lost, and it is struck out for all tabs.
  const { attempt: _, ...rest } = kept!;
  kept = rest;
  expect(await k.refill(20, false, k.view().open)).toBe(false);
  expect(k.view().trouble).toContain("Your last payment has ended meanwhile, perhaps in another tab, so nothing was sent now.");
});

it("finds the money that came in after it had read the chain alone for the first time", async () => {
  const [n1, n2] = [note(e(60), "ACTIVE", N1), note(e(40), "ACTIVE", N2)];
  const out = vi.mocked(flows.takeOutInPublic).mockResolvedValue(HASH);
  const t = tools();
  // As the SDK has it: a session shows what it found at its last look, and a new look finds the rest.
  let seen: typeof notes = [];
  let silent = false;
  const alone = { exportAccount: async () => ({ notes: seen }), discoverNotes: async () => void (seen = [...notes]) };
  const usual = { exportAccount: async () => { if (silent) throw SILENT; return { notes }; }, discoverNotes: async () => {} };
  [registered, bnb, notes] = [true, e(0.001), [n1]];
  kept = { words: WORDS, small: [], payers: [BIG] };
  k = createKeeper({ ...t, open: async (a, o = {}) => {
    if (o.exitOnly) await alone.discoverNotes();
    return { ...(await t.open(a, o)), session: o.exitOnly ? alone : usual } as never;
  } });
  down = "index";
  await k.look();
  expect(await k.exit("all"), k.view().trouble ?? "").toBe(true);
  // The index is back, more money goes in, and then nobody can say when a note was made.
  [down, notes] = [null, [{ ...n1, status: "EXITED" }, n2]];
  await k.look();
  expect(k.view().pool!.ready.map((n) => n.commitment)).toEqual([N2]);
  silent = true;
  await k.exit("all");
  expect(k.view().trouble ?? "").not.toContain("There is nothing in the pool to take out");
  expect(out.mock.calls.map((c) => c[1])).toEqual([N1, N2]);
});

it("never says that a payment arrived when it was only handed over", async () => {
  await ready();
  vi.mocked(spend.payOut).mockImplementationOnce(async ({ to, usdt, save }) => {
    const attempt = { to, usdt: String(usdt), shares: "1", input: NOTE, at: 1, outputs: [CHANGE] };
    await save(attempt);
    return { state: "open", attempt };
  });
  vi.mocked(spend.settleAttempt).mockResolvedValue("open");
  // The page says "arrived" after a yes.
  expect(await k.refill(20)).toBe(false);
  expect(k.view()).toMatchObject({ trouble: expect.stringContaining("has not shown up on BNB Chain yet"), open: { to: SMALL } });
});

it("says when a payment has failed on the chain, and goes on as with any other open one", async () => {
  const state = vi.mocked(spend.settleAttempt);
  const attempt = { to: SMALL, usdt: String(e(20)), shares: "1", input: NOTE, at: 1, outputs: [CHANGE], txHash: HASH, failed: true as const };
  const said = "The payment was handed over, but it failed on BNB Chain, so nothing was paid. Your money is still in the pool. Try it again later, or pay another address instead. Only one of the two can go through.";
  // It may arrive after all, and then the words go.
  for (const end of ["done", "lost"] as const) {
    state.mockResolvedValue("unspent");
    await ready();
    vi.mocked(spend.payOut).mockImplementationOnce(async ({ save }) => (await save(attempt), { state: "open", attempt }));
    expect(await k.refill(20)).toBe(false);
    await k.look();
    expect(k.view()).toMatchObject({ trouble: said, by: "command", open: { to: SMALL, failed: true } });
    state.mockResolvedValue(end);
    await k.look();
    expect(k.view()).toMatchObject({ open: null, trouble: null });
    expect(kept!.attempt).toBeUndefined();
  }
  // A page that is opened later reads the mark as well.
  state.mockResolvedValue("unspent");
  await ready({ attempt });
  expect(k.view().open).toEqual(attempt);
  expect(await k.forget()).toBe(false);
  // The next try takes the note of this one, as after any other.
  expect(await k.refill(20), k.view().trouble ?? "").toBe(true);
  expect(vi.mocked(spend.payOut).mock.calls.at(-1)![0].repeats).toEqual(attempt);
});

it("leaves a break between the registration and the deposit, and none when there was nothing to register", async () => {
  const breaks: string[] = [];
  const t = tools();
  [usdt, bnb] = [e(100), e(0.01)];
  kept = { words: WORDS, small: [], payers: [BIG] };
  k = createKeeper({ ...t, pause: async () => void breaks.push(registered ? "break" : "too early") });
  await k.look();
  expect(await k.start(), k.view().trouble ?? "").toBe(true);
  expect(breaks).toEqual(["break"]);
  usdt = e(100);
  expect(await k.start(), k.view().trouble ?? "").toBe(true);
  expect(breaks).toEqual(["break"]);
});

it("knows whom it has just paid, so that it has to ask nobody right after a payment: whoever asks then has probably made it", async () => {
  await ready();
  expect(await k.refill(20), k.view().trouble ?? "").toBe(true);
  const known = vi.mocked(spend.payments).mock.calls.at(-1)![3]!;
  expect([...known]).toEqual([[HASH, { to: SMALL, usdt: e(20) }]]);
});

it("puts a new small wallet on our server's side before anybody is asked about it, and shows no count of the old one for it", async () => {
  await ready();
  const t = tools();
  const order: string[] = [];
  k.stop();
  k = createKeeper({ ...t, client: { ...t.client, getCode: async (o: { address: Address }) => (order.push(`${o.address === OTHER} ${marks.away.includes(OTHER)}`), undefined) } as never, partners: async () => (order.push(`asked ${marks.away.includes(OTHER)}`), { with: [], complete: true }) });
  await k.look();
  expect(k.view().holds).not.toBeNull();
  order.length = 0;
  marks.away = [];
  expect(await k.check(OTHER)).toMatchObject({ link: "new" });
  expect(order.sort()).toEqual(["asked true", "true true"]);
  expect(await k.use(OTHER)).toBe(true);
  expect(k.view()).toMatchObject({ holds: null, counts: null });
});

it("keeps the BNB for the way out of the pool when a deposit shows up only now", async () => {
  await ready();
  notes = [];
  await k.look();
  [usdt, bnb] = [e(5), e(0.01)];
  // The list that the page has is old: it says that the pool is empty.
  session.discoverNotes.mockImplementationOnce(async () => void (notes = [note(e(100))]));
  sent = [];
  expect(await k.back(BIG), k.view().trouble ?? "").toBe(true);
  expect(sent.map((t) => t.to)).toEqual([USDT]);
});

it("lets the public nodes hear of every note before it reads the chain alone: without that the way out stays shut", async () => {
  const seen: boolean[] = [];
  const t = tools();
  [registered, bnb, notes, down] = [true, e(0.001), [note(e(100))], "index"];
  kept = { words: WORDS, small: [{ at: SMALL, since: 1 }], payers: [BIG] };
  vi.mocked(flows.takeOutInPublic).mockResolvedValue(HASH);
  k = createKeeper({ ...t, open: async (a, o) => (o?.exitOnly && seen.push(marks.open), t.open(a, o)) });
  await k.look();
  expect(marks.open).toBe(false);
  expect(await k.exit("all"), k.view().trouble ?? "").toBe(true);
  expect(seen).toEqual([true]);
});

it("starts no payment while a look is still reading the notes", async () => {
  await ready();
  let go = () => {};
  const order: string[] = [];
  session.discoverNotes.mockImplementationOnce(() => new Promise<void>((r) => (go = () => (order.push("read"), r()))));
  const pays = vi.mocked(spend.payOut).getMockImplementation()!;
  vi.mocked(spend.payOut).mockImplementationOnce(async (o) => (order.push("paid"), pays(o)));
  const looking = k.look();
  await vi.waitFor(() => expect(session.discoverNotes).toHaveBeenCalled());
  const paying = k.refill(20);
  await new Promise((r) => setTimeout(r, 50));
  go();
  await looking;
  expect(await paying, k.view().trouble ?? "").toBe(true);
  expect(order).toEqual(["read", "paid"]);
});

it("pays again when it has found out itself that the payment on the screen is lost", async () => {
  const attempt = { to: SMALL, usdt: String(e(20)), shares: "1", input: NOTE, at: 1, outputs: [CHANGE] };
  vi.mocked(spend.settleAttempt).mockResolvedValue("open");
  await ready({ attempt });
  vi.mocked(spend.settleAttempt).mockResolvedValue("lost");
  await k.look();
  expect(kept!.attempt).toBeUndefined();
  // The button was pressed while the screen still showed it.
  expect(await k.refill(20, false, attempt), k.view().trouble ?? "").toBe(true);
});

it("counts what another tab has put in meanwhile before it puts in more", async () => {
  [registered, bnb, usdt, notes] = [true, e(0.01), e(600), [note(e(400))]];
  await start();
  session.discoverNotes.mockImplementationOnce(async () => void notes.push(note(e(590), "PENDING", N1)));
  expect(await k.start()).toBe(false);
  expect(k.view().trouble).toContain("at most 1000 USDT");
  expect(flows.shield).not.toHaveBeenCalled();
});

it("says what became of the rest when only a part of the money came out in public", async () => {
  await ready();
  notes = [note(e(60), "ACTIVE", N1), note(e(40), "ACTIVE", N2)];
  await k.look();
  vi.mocked(flows.takeOutInPublic).mockImplementation(async (_, c, __, onLeft) => {
    if (c === N2) throw new Error("BNB Chain did not answer. Your money has not moved. Try again in a minute.");
    onLeft?.();
    notes = notes.filter((n) => n.commitment !== c);
    return HASH;
  });
  expect(await k.exit("all")).toBe(false);
  expect(k.view().trouble).toBe("BNB Chain did not answer. A part of your money is out already and lies in your refill wallet. Try again in a minute.");
  // Nothing at all has left this time.
  expect(await k.exit("all")).toBe(false);
  expect(k.view().trouble).toContain("Your money has not moved.");
});

it("goes on with the next deposit when one of them cannot leave or is out already", async () => {
  const N3 = toHex(23, { size: 32 });
  await ready();
  notes = [note(e(60), "ACTIVE", N1), note(e(40), "ACTIVE", N2), note(e(20), "ACTIVE", N3)];
  await k.look();
  const out = vi.mocked(flows.takeOutInPublic).mockImplementation(async (_, c, __, onLeft) => {
    if (c === N1) throw new flows.Gone();
    if (c === N2) throw new Error("The pool did not record this withdrawal. Your money is still in the pool.");
    onLeft?.();
    return HASH;
  });
  expect(await k.exit("all")).toBe(false);
  expect(k.view().trouble).toContain("did not record this withdrawal");
  expect(out.mock.calls.map((c) => c[1])).toEqual([N1, N2, N3]);
  // One that another device has taken out is no trouble when the rest worked.
  notes = [note(e(60), "ACTIVE", N1), note(e(20), "ACTIVE", N3)];
  await start({ small: [{ at: SMALL, since: 1 }] });
  expect(await k.exit("all"), k.view().trouble ?? "").toBe(true);
  // But somebody has to hear it when nothing was left to do.
  notes = [note(e(60), "ACTIVE", N1)];
  await start({ small: [{ at: SMALL, since: 1 }] });
  expect(await k.exit("all")).toBe(false);
  expect(k.view().trouble).toContain("no longer in the pool");
});

it("waits for a way out that nobody has seen land, keeps the words until then, and counts it once it is known", async () => {
  await ready();
  const lost = new Unconfirmed(HASH, 3);
  const out = vi.mocked(flows.takeOutInPublic).mockRejectedValueOnce(lost);
  expect(await k.exit("all")).toBe(false);
  expect(k.view().trouble).toBe(lost.message);
  expect(kept!.step).toEqual({ hash: HASH, count: 3, commitment: NOTE, at: expect.any(Number) });
  expect(marks.home).toContain(HASH);
  for (const go of [() => k.exit("all"), () => k.back(BIG), () => k.start()]) {
    usdt = e(100);
    expect(await go()).toBe(false);
    expect(k.view().trouble).toContain("has not confirmed your last step yet");
  }
  expect(await k.forget()).toBe(false);
  expect(k.view().trouble).toContain("Something is still on its way");
  expect(out).toHaveBeenCalledOnce();
  // It lands. The list of notes does not know that yet.
  usdt = 0n;
  [receipts[HASH], shares, nonce] = ["success", e(100), 4];
  await k.look();
  expect(kept!.step).toBeUndefined();
  expect(k.view()).toMatchObject({ pool: { ready: [] }, loose: { shares: e(100) } });
  expect(await k.forget()).toBe(true);
});

it("does not wait for ever for a step that got lost, and forgets a step that failed", async () => {
  await ready();
  const now = Math.floor(Date.now() / 1000);
  const step = { hash: HASH, count: 3, commitment: NOTE, at: now - 601 };
  await start({ step });
  expect(kept!.step).toEqual(step);
  vi.mocked(flows.takeOutInPublic).mockResolvedValue(HASH);
  expect(await k.exit("all"), k.view().trouble ?? "").toBe(true);
  expect(kept!.step).toBeUndefined();
  notes = [note(e(100))];
  await start({ step: { ...step, at: now } });
  expect(await k.exit("all")).toBe(false);
  receipts[HASH] = "reverted";
  await k.look();
  expect(kept!.step).toBeUndefined();
  // It is still there to be taken out.
  expect(k.view()).toMatchObject({ pool: { ready: [{ commitment: NOTE }] }, trouble: "Your last step failed on BNB Chain. Look at your balances, then try again." });
});

describe("when another transaction has taken the number of one that a command could not wait for", () => {
  const FIRST = toHex(70, { size: 32 });
  const said = (what: string) => `Another transaction of your refill wallet has gone through in place of your ${what}. Look at your balances before you go on.`;
  /** Nobody sees this one land. */
  const deposit = (hash: Hex, then = () => {}) =>
    vi.mocked(flows.shield).mockImplementationOnce(async (_, __, o) => {
      await o!.onSent!(hash, 3, NOTE);
      then();
      throw new Unconfirmed(hash, 3, false);
    });
  const step = (hash: Hex, then = () => {}) => vi.mocked(flows.takeOutInPublic).mockImplementationOnce(async () => (then(), Promise.reject(new Unconfirmed(hash, 3, false))));
  /** How it is called, what sends it, and what is said when it fails. */
  const both = [
    ["deposit", deposit, () => k.start(), "The deposit failed on BNB Chain."],
    ["last step", step, () => k.exit("all"), "Your last step failed on BNB Chain."],
  ] as const;
  const funded = async (what: string, more: Partial<Tools> = {}) => {
    [usdt, bnb, nonce, receipts, registered] = [what === "deposit" ? e(100) : 0n, e(0.01), 3, {}, true];
    notes = what === "deposit" ? [] : [note(e(100))];
    k?.stop();
    kept = { words: WORDS, small: [{ at: SMALL, since: 1 }], payers: [BIG] };
    k = createKeeper({ ...tools(), ...more });
    await k.look();
  };
  const older = () => {
    for (const s of [kept!.deposit, kept!.step]) if (s) s.at -= 601;
  };

  it.each(both)("says so, and goes on saying it: %s", async (what, sends, go) => {
    await funded(what);
    // From a wallet app or the recovery script, with the same 12 words. The chain does not tell which.
    sends(HASH, () => void (nonce = 4));
    expect(await go()).toBe(false);
    for (let i = 0; i < 3; i++) {
      expect(k.view()).toMatchObject({ sent: null, step: null, trouble: said(what), by: "command" });
      await k.look();
    }
    // Later, too: nobody knew at first.
    await funded(what);
    sends(HASH);
    expect(await go()).toBe(false);
    expect(k.view().trouble).toContain("whether it went out");
    nonce = 4;
    await k.look();
    expect(k.view().trouble).toBe(said(what));
    // The next command goes on as usual.
    usdt = e(30);
    await k.look();
    expect(await k.back(BIG), k.view().trouble ?? "").toBe(true);
    expect(k.view().trouble).toBeNull();
  });
  it.each(both)("says nothing when it was sent again and the first of the two has landed: %s", async (what, sends, go, failed) => {
    await funded(what);
    sends(FIRST);
    expect(await go()).toBe(false);
    older();
    sends(HASH, () => void ([nonce, receipts[FIRST]] = [4, "success"]));
    expect(await go()).toBe(false);
    expect(k.view()).toMatchObject({ sent: null, step: null, trouble: null });
    // What the first one has taken out is out.
    if (what === "last step") expect(k.view().pool!.ready).toEqual([]);
    // When that one has failed, it is called so.
    await funded(what);
    sends(FIRST);
    await go();
    older();
    sends(HASH, () => void ([nonce, receipts[FIRST]] = [4, "reverted"]));
    expect(await go()).toBe(false);
    expect(k.view().trouble).toContain(failed);
  });
  it.each(both)("says nothing when another tab has taken its place, which tells about it itself: %s", async (what, sends, go) => {
    let busy = false;
    const { store } = tools();
    for (const other of [
      // Ten minutes later it is in the middle of its own.
      () => void (busy = true),
      // It is done, and has struck out what it replaced.
      () => void (kept = { words: WORDS, small: [], payers: [BIG] }),
    ]) {
      await funded(what, { store: { ...store, withLock: async (_, f) => (busy ? Promise.reject(new Busy()) : f()) } });
      sends(HASH);
      expect(await go()).toBe(false);
      nonce = 4;
      other();
      await k.look();
      expect(k.view()).toMatchObject({ sent: null, step: null, trouble: null });
      busy = false;
    }
  });
  it.each(both)("says nothing when the next command of this page has taken its place: %s", async (what, sends, go) => {
    await funded(what, { send: () => async (tx) => (sent.push(tx), nonce++, HASH) });
    sends(HASH);
    expect(await go()).toBe(false);
    older();
    // The pool holds money, so the BNB stays and this command ends early.
    [usdt, notes] = [e(100), [note(e(100))]];
    expect(await k.back(BIG), k.view().trouble ?? "").toBe(true);
    expect(sent.map((tx) => tx.to)).toEqual([USDT]);
    expect(k.view()).toMatchObject({ sent: null, step: null, trouble: null });
  });
  it.each(both)("says nothing as long as it is not certain, because a node may be behind or not answer: %s", async (what, sends, go) => {
    for (const later of [() => void (receipts[HASH] = "success"), () => void (silentNode = true)]) {
      silentNode = false;
      await funded(what, { pause: async () => (nonce === 4 ? later() : undefined) });
      sends(HASH, () => void (nonce = 4));
      expect(await go()).toBe(false);
      expect(k.view()).toMatchObject({ sent: null, step: null, trouble: null });
    }
  });
});

it("does not call a deposit under way that the chain refused at once for want of BNB", async () => {
  [usdt, bnb] = [e(100), e(0.001)];
  await start();
  vi.mocked(flows.shield).mockImplementationOnce(async (_, __, o) => {
    await o!.onSent!(HASH, nonce, NOTE);
    expect(kept!.deposit).toBeDefined();
    throw new NoFee();
  });
  expect(await k.start()).toBe(false);
  expect(k.view()).toMatchObject({ sent: null, trouble: expect.stringContaining("too little BNB") });
  expect(kept!.deposit).toBeUndefined();
  // More BNB came, and nobody has to wait.
  expect(await k.start(), k.view().trouble ?? "").toBe(true);
});

it("asks for as much BNB as is really missing, once", async () => {
  [usdt, bnb, price] = [e(100), e(0.001), 1_000_000_000n];
  await start();
  expect(await k.start()).toBe(false);
  // 3.5 million gas at 1 gwei are 0.0035 BNB.
  expect(k.view().trouble).toContain("Send 0.003 BNB to it from your savings wallet");
  bnb = e(0.004);
  expect(await k.start(), k.view().trouble ?? "").toBe(true);
  [usdt, bnb, price] = [e(100), 0n, 50_000_000n];
  expect(await k.start()).toBe(false);
  expect(k.view().trouble).toContain("Send 0.001 BNB to it");
});

it("says that the money is still in the refill wallet only when it is", async () => {
  [usdt, bnb] = [0n, e(0.001)];
  const deposit = { hash: HASH, count: 3, commitment: NOTE, at: Math.floor(Date.now() / 1000) };
  await start({ deposit });
  expect(await k.start()).toBe(false);
  receipts[HASH] = "reverted";
  await k.look();
  expect(k.view().trouble).toBe("The deposit failed on BNB Chain. Look at your balances before you go on.");
});

it("takes no address for a small wallet that the nodes have heard of as a way home", async () => {
  await ready();
  mute = true;
  expect(await k.home(OTHER, 50, true)).toBe(false);
  mute = false;
  // Written down, so every tab knows it.
  expect(kept!.homes).toEqual([OTHER]);
  expect(await k.use(OTHER)).toBe(false);
  expect(k.view().trouble).toContain("This is your savings wallet");
  await expect(k.check(OTHER)).rejects.toThrow("This is your savings wallet");
  // The nodes do not forget it when this browser does.
  expect(await k.forget(), k.view().trouble ?? "").toBe(true);
  await k.keep(WORDS);
  expect(await k.use(OTHER)).toBe(false);
  expect(k.view().trouble).toContain("You have named this address as a way home");
  await expect(k.check(OTHER)).rejects.toThrow("You have named this address as a way home");
});

it("names a way home to no node before this browser has written it down", async () => {
  await ready();
  usdt = e(30);
  const full = vi.spyOn(shelf, "swap").mockRejectedValue(new Error("This browser could not save."));
  for (const go of [() => k.back(OTHER, true), () => k.home(OTHER, 20, true)]) {
    expect(await go()).toBe(false);
    expect(k.view().trouble).toContain("could not save");
  }
  full.mockRestore();
  expect(marks.home).not.toContain(OTHER);
  expect(sent).toEqual([]);
});

it("names the wallet that a late payment went to", async () => {
  const attempt = { to: BIG, usdt: String(e(50)), shares: "1", input: NOTE, at: 1, outputs: [CHANGE], home: true as const };
  vi.mocked(spend.settleAttempt).mockResolvedValue("open");
  await ready({ attempt });
  vi.mocked(spend.settleAttempt).mockResolvedValue("done");
  expect(await k.home(BIG, 50)).toBe(false);
  expect(k.view().trouble).toBe("Your last payment went through after all, so nothing was sent now. Look at the wallet that it went to before you go on.");
});

it("pays nobody else when it finds only now that another payment has taken the place of the last one", async () => {
  const attempt = { to: SMALL, usdt: String(e(20)), shares: "1", input: NOTE, at: 1, outputs: [CHANGE] };
  const state = vi.mocked(spend.settleAttempt);
  state.mockResolvedValue("open");
  await ready({ attempt });
  state.mockResolvedValue("lost");
  expect(await k.home(BIG, 50)).toBe(false);
  expect(k.view().trouble).toContain("has ended meanwhile");
  expect(spend.payOut).not.toHaveBeenCalled();
  // The next press comes from somebody who could see what has changed.
  expect(await k.home(BIG, 50), k.view().trouble ?? "").toBe(true);
});

it("takes back that a payment is still open when another tab has settled it", async () => {
  const attempt = { to: SMALL, usdt: String(e(20)), shares: "1", input: NOTE, at: 1, outputs: [CHANGE] };
  vi.mocked(spend.settleAttempt).mockResolvedValue("open");
  await ready({ attempt });
  expect(await k.refill(20)).toBe(false);
  expect(k.view().trouble).toContain("still open");
  delete kept!.attempt;
  await k.look();
  expect(k.view()).toMatchObject({ open: null, trouble: null });
});

it("a look never says that the chain refused a step, and tells a storage that is shut from one that is damaged", async () => {
  await ready();
  const { BaseError } = await import("viem");
  vi.mocked(pools.readRegistration).mockRejectedValueOnce(new BaseError("header not found"));
  await k.look();
  expect(k.view()).toMatchObject({ by: "look", trouble: "BNB Chain did not answer. Try again in a minute." });
  k.stop();
  const t = tools();
  k = createKeeper({ ...t, store: { ...t.store, kept: async () => { throw new Error("This browser does not let Overcoat read its storage."); } } });
  await k.look();
  expect(k.view()).toMatchObject({ damaged: false, address: null, trouble: expect.stringContaining("does not let") });
});

it("passes on why a history can never be read here, and still lets the person refill who goes on anyway", async () => {
  await ready();
  k.stop();
  const NO_KEY = "This server has no node key, so it cannot look up who filled a wallet.";
  vi.stubGlobal("fetch", async () => Response.json({ error: NO_KEY }, { status: 501 }));
  k = createKeeper({ ...tools(), partners: undefined });
  await k.look();
  await expect(k.check(OTHER)).rejects.toThrow(NO_KEY);
  expect(await k.refill(20)).toBe(false);
  expect(k.view().trouble).toContain("could not read the whole history");
  expect(await k.refill(20, true), k.view().trouble ?? "").toBe(true);
  vi.unstubAllGlobals();
});

it("takes no contract, no wallet of its own and not the small wallet itself for the savings wallet", async () => {
  await ready();
  const other = "0x6666666666666666666666666666666666666666";
  for (const [typed, why] of [[USDT, "belongs to a contract"], ["0x0000000000000000000000000000000000000000", "belongs to a contract"], [k.view().address!, "This is your refill wallet"], [other, "This is the small wallet itself"]] as const) {
    await expect(k.check(other, typed), typed).rejects.toThrow(why);
    expect(await k.use(other, typed), typed).toBe(false);
    expect(k.view().trouble).toContain(why);
  }
  // It still sees its money: no question about the small wallet names one that it calls the big one.
  expect(await k.use(other, BIG)).toBe(true);
  await k.look();
  expect(k.view()).toMatchObject({ trouble: null, pool: { ready: [{}] } });
});

it("does not call the pool empty because its public list says so when that does not fit the payments: the way out then reads the chain", async () => {
  const out = vi.mocked(flows.takeOutInPublic).mockResolvedValue(HASH);
  // By the list's word this one is spent. It was put into the row of somebody else.
  vi.mocked(spend.payments).mockRejectedValue(new Error("Your earlier payments could not be read in full."));
  await ready();
  const t = tools();
  const honest = { exportAccount: async () => ({ notes: [note(e(60))] }), discoverNotes: async () => {} };
  notes = [note(e(60), "SPENT")];
  k.stop();
  k = createKeeper({ ...t, open: async (a, o = {}) => ({ ...(await t.open(a, o)), ...(o.exitOnly && { session: honest }) }) as never });
  await k.look();
  expect(k.view()).toMatchObject({ pool: { ready: [] }, payments: null, unread: true });
  // Nobody can say that the pool is empty, so the BNB stays for the way out.
  bnb = e(0.001);
  expect(await k.back(BIG)).toBe(false);
  expect(k.view().trouble).toContain("The BNB stays in your refill wallet for now.");
  expect(sent.filter((tx) => tx.value)).toEqual([]);
  expect(await k.exit("all"), k.view().trouble ?? "").toBe(true);
  expect(out.mock.calls.map((c) => c[1])).toEqual([NOTE]);
  // Then the chain has said so.
  expect(await k.back(BIG), k.view().trouble ?? "").toBe(true);
  expect(sent.filter((tx) => tx.value)).toHaveLength(1);
});

it("sends the BNB home without knowing who was paid when the list bears out that the pool is empty, or BNB Chain itself was asked", async () => {
  vi.mocked(spend.payments).mockRejectedValue(new Error("Your earlier payments could not be read in full."));
  const fits = vi.mocked(spend.bearsOut).mockResolvedValue(false);
  await ready();
  notes = [note(e(60), "SPENT")];
  await k.look();
  const gone = async () => {
    [bnb, sent.length] = [e(0.001), 0];
    const done = await k.back(BIG);
    expect(done, k.view().trouble ?? "").toBe(sent.some((tx) => tx.value));
    return done;
  };
  // Nothing went, so the page may not say that it is back.
  expect(await gone()).toBe(false);
  expect([k.view().trouble, sent]).toEqual(["The BNB stays in your refill wallet for now. The pool may still hold money of yours, and getting that out needs BNB. Try again in a few minutes.", []]);
  // Next to money that did go it is no trouble.
  usdt = e(30);
  expect(await k.back(BIG), k.view().trouble ?? "").toBe(true);
  expect(sent.map((tx) => tx.to)).toEqual([USDT]);
  usdt = 0n;
  await k.look();
  fits.mockResolvedValue(true);
  expect(await gone()).toBe(true);
  // A pool that was opened to take money out in public has read the chain, and no list.
  fits.mockResolvedValue(false);
  k.stop();
  const t = tools();
  k = createKeeper({ ...t, open: (a) => t.open(a, { exitOnly: true }) });
  await k.look();
  expect(await gone()).toBe(true);
});

it("does not say that the last BNB is back when it is too little to send", async () => {
  bnb = 200_000n * price;
  await start({ payers: [BIG] });
  expect(await k.back(BIG)).toBe(false);
  expect([k.view().trouble, sent]).toEqual(["The BNB that is left is too little to send, so it stays in your refill wallet.", []]);
  // A little more than that goes, and so does money next to too little BNB.
  bnb += 1n;
  expect(await k.back(BIG), k.view().trouble ?? "").toBe(true);
  expect(sent).toEqual([{ to: BIG, value: 1n }]);
  [bnb, usdt, sent] = [200_000n * price, e(30), []];
  await k.look();
  expect(await k.back(BIG), k.view().trouble ?? "").toBe(true);
  expect(sent.map((tx) => tx.to)).toEqual([USDT]);
});

it("does not go on saying that nothing was sent once it has seen the payment", async () => {
  await ready();
  const away = "The payment was turned away, so nothing was sent. Your money is still in the pool. Try again in a minute.";
  vi.mocked(spend.payOut).mockImplementationOnce(async ({ save }) => {
    await save({ to: SMALL, usdt: String(e(20)), shares: "1", input: NOTE, at: 1, outputs: [HASH], turnedAway: true });
    throw new Error(away);
  });
  // It says no and sends it all the same.
  vi.mocked(spend.settleAttempt).mockResolvedValueOnce("unspent").mockResolvedValue("done");
  expect(await k.refill(20)).toBe(false);
  expect(k.view().trouble).toBe(away);
  await k.look();
  expect(k.view()).toMatchObject({ trouble: "Your last payment went through after all. Look at your small wallet before you go on.", by: "command" });
  expect(kept).not.toHaveProperty("attempt");
});

it("believes no node that denies what it has seen itself: that this wallet has an account in the pool", async () => {
  await ready();
  bnb = e(0.001);
  registered = false;
  await k.look();
  expect(k.view()).toMatchObject({ pool: { ready: [{ shares: e(100) }] }, trouble: expect.stringContaining("BNB Chain did not answer") });
  // The BNB is needed to get that money out.
  usdt = e(5);
  expect(await k.back(BIG), k.view().trouble ?? "").toBe(true);
  expect(sent.filter((tx) => tx.value)).toEqual([]);
  registered = true;
  await k.look();
  expect(k.view().trouble).toBeNull();
});
