import { readFileSync } from "node:fs";
import type { Address, Hex } from "viem";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIVE, lookAtIndex, parsePublicRecord } from "../src/core/record.ts";
import type { Attempt } from "../src/core/spend.ts";
import * as store from "../src/store.ts";
import { fakeStorage } from "./fixtures/storage.ts";

const record = () => JSON.parse(readFileSync(new URL("./fixtures/record.json", import.meta.url), "utf8")) as Record<string, any>;

describe("public record", () => {
  it("reads the live index: 106 deposits, 4 of them taken back, and what is left adds up", () => {
    const r = parsePublicRecord(record());
    expect([r.deposits.length, r.ragequits.length, r.spends.length]).toEqual([106, 4, 130]);
    expect(r.deposits.filter((d) => d.takenBack)).toHaveLength(4);
    const sum = (l: { shares: bigint }[]) => l.reduce((s, x) => s + x.shares, 0n);
    // The pool contract held 4,429 shares on the same day.
    expect((sum(r.deposits) - sum(r.ragequits) - sum(r.spends)) / 10n ** 18n).toBe(4429n);
    expect(r.stateLeaves.leaves).toHaveLength(3);
    // What names a payment on the chain, so that a browser can find its own in the list and need not ask anybody about it.
    expect(r.spends[0]).toMatchObject({ outputs: ["1106"], hash: `0x${(1106).toString(16).padStart(64, "0")}`, nullifiers: ["501106"] });
    // The same for money taken out in public.
    expect(r.ragequits.every((q) => /^\d+$/.test(q.nullifier))).toBe(true);
  });
  it("does not believe that the last quarter of an hour is complete, so that it is read from the chain as well", () => {
    // On 27 August 2026 the index lagged six minutes behind the block it named, and a payment was missing.
    const said = BigInt(record().snapshotBlockNumber);
    const r = parsePublicRecord(record());
    expect([r.toBlock, r.stateLeaves.toBlock, r.keystoreLeaves.toBlock]).toEqual([said - 2_000n, said - 2_000n, said - 2_000n]);
  });
  it("writes each leaf with all its 64 digits, because the SDK finds an account or a note by comparing texts", () => {
    const r = record();
    for (const l of [r.leaves, r.keystoreLeaves]) l[0].leaf = "10";
    const { stateLeaves, keystoreLeaves } = parsePublicRecord(r);
    for (const { leaves } of [stateLeaves, keystoreLeaves]) expect(leaves[0]).toBe(`0x${"0".repeat(63)}a`);
  });
  it("puts the newer key of an account in the place of the older one, so that a stranger who changes keys stops nobody else", () => {
    const r = record();
    const row = (leaf: string, blockNumber: string) => ({ leaf, leafIndex: "1", blockNumber, eventType: "leaf_updated" });
    const before = parsePublicRecord(r).keystoreLeaves.leaves;
    r.keystoreLeaves = [row("20", "900"), row("19", "800"), ...r.keystoreLeaves];
    expect(parsePublicRecord(r).keystoreLeaves.leaves).toEqual([before[0], `0x${"0".repeat(62)}14`, before[2]]);
    // One for an account that is not on the list says that the list is too short.
    r.keystoreLeaves[0].leafIndex = "3";
    expect(() => parsePublicRecord(r)).toThrow("incomplete");
  });
  it("refuses anything missing or odd", () => {
    const bad = (f: (r: Record<string, any>) => void) => {
      const r = record();
      f(r);
      return () => parsePublicRecord(r);
    };
    for (const f of [
      (r) => delete r.ragequits, (r) => delete r.transacts, (r) => (r.deposits = {}), (r) => (r.deposits[0] = null), (r) => (r.deposits[0].depositedValue = "-1"), (r) => (r.deposits[0].depositedValue = 5),
      (r) => (r.deposits[0].blockTimestamp = "soon"), (r) => (r.deposits[0].depositAddress = "0x1"), (r) => (r.deposits[0].outputCommitment = undefined), (r) => (r.ragequits[0].commitment = ""), (r) => delete r.ragequits[0].nullifierHash, (r) => (r.transacts[0].txHash = "0x1"), (r) => delete r.transacts[0].nullifierHashes, (r) => (r.snapshotBlockNumber = null), (r) => (r.leaves[0].leaf = "x"),
    ] as ((r: Record<string, any>) => void)[]) expect(bad(f)).toThrow("something unexpected");
    for (const f of [(r) => (r.hasMore = true), (r) => r.leaves.splice(1, 1), (r) => (r.leaves[1].leafIndex = "0"), (r) => (r.leaves[1].leafIndex = "9999999999")] as ((r: Record<string, any>) => void)[]) expect(bad(f)).toThrow("incomplete");
    for (const x of [null, "x", [], {}]) expect(() => parsePublicRecord(x)).toThrow("something unexpected");
  });
});

describe("the pool's index", () => {
  afterEach(() => void vi.unstubAllGlobals());
  /** `payload` for each page, by the block it starts after. */
  function index(pages: Record<string, unknown>, lists: Record<string, unknown> = { rejected: { labels: ["7"] }, "poi-required": { labels: [] } }) {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (u: string, init: RequestInit) => {
      expect(init).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store" });
      const url = new URL(u);
      asked.push(url.pathname.split("/").at(-1)! + (url.searchParams.has("sinceBlock") ? ` ${url.searchParams.get("sinceBlock")}` : ""));
      const said = url.pathname.startsWith("/labels/") ? lists[url.pathname.split("/")[2]!] : pages[url.searchParams.get("sinceBlock") ?? ""];
      return said === undefined ? new Response("no", { status: 500 }) : Response.json(said);
    });
    return { asked, read: () => lookAtIndex(LIVE) };
  }
  const sections = ["deposits", "transacts", "ragequits", "leaves", "keystoreLeaves", "notes"];

  it("reads every page of a long record, and a row that comes twice counts once", async () => {
    const all = { notes: [], ...record() } as Record<string, any>;
    // The file leaves out what tells one row from another.
    for (const s of sections) all[s] = all[s].map((r: object, i: number) => ({ ...r, blockNumber: String(140_990_000 + 100 * i), txHash: `0x${i.toString(16).padStart(64, "0")}`, logIndex: i }));
    const cut = 140_991_000;
    const [first, second] = [{ ...all, snapshotBlockNumber: String(cut), hasMore: true }, { ...all }] as Record<string, any>[];
    for (const s of sections) [first![s], second![s]] = [all[s].filter((r: any) => Number(r.blockNumber) <= cut + 50), all[s].filter((r: any) => Number(r.blockNumber) > cut)];
    expect(first!.transacts.length + second!.transacts.length).toBeGreaterThanOrEqual(all.transacts.length);
    const { asked, read } = index({ "": first, [cut]: second });
    expect((await read()).record).toEqual(parsePublicRecord(all));
    expect(asked.filter((a) => a.startsWith("payload"))).toEqual(["payload", `payload ${cut}`]);
  });
  it("gives up on pages that lead nowhere", async () => {
    const same: Record<string, any> = { notes: [], ...record(), hasMore: true };
    await expect(index({ "": same, [same.snapshotBlockNumber]: same }).read()).rejects.toThrow("incomplete");
  });
  it("hears which deposits were refused out of the whole lists, every time, so that nobody hears of one's own", async () => {
    const { asked, read } = index({ "": { notes: [], ...record() } }, { rejected: { labels: ["7", "8"] }, "poi-required": { labels: ["9"] } });
    expect((await read()).screening).toEqual({ refused: new Set([7n, 8n]), asks: new Set([9n]) });
    expect(asked.sort()).toEqual(["payload", "poi-required", "rejected"]);
  });
  it("says nothing about refused deposits when it cannot read both lists", async () => {
    for (const lists of [{ rejected: { labels: ["7"] } }, { rejected: { labels: ["7"] }, "poi-required": { labels: "none" } }, { rejected: { labels: ["x"] }, "poi-required": { labels: [] } }]) expect((await index({ "": { notes: [], ...record() } }, lists).read()).screening).toBeNull();
  });
});

describe("this device's storage", () => {
  const SMALL: Address = "0x00000000000000000000000000000000000b0b02";
  const BIG: Address = "0x00000000000000000000000000000000000a11ce";
  const hash = `0x${"1f".repeat(32)}` as Hex;
  const words = "test test test test test test test test test test test junk";
  const attempt: Attempt = { to: SMALL, usdt: "20", shares: "21", input: `0x${"07".repeat(32)}`, at: 5 };
  const all: store.Kept = { words, small: [{ at: SMALL, since: 3, big: BIG }], payers: [BIG], homes: [BIG], deposit: { hash, count: 3, commitment: hash, at: 6 }, attempt: { ...attempt, gas: true, home: true, outputs: [hash], txHash: hash } };
  let box: ReturnType<typeof fakeStorage>;
  beforeEach(() => void vi.stubGlobal("localStorage", (box = fakeStorage())));
  afterAll(() => void vi.unstubAllGlobals());
  const only = () => box.key(0)!;

  it("keeps one refill wallet and gives back what it was given", () => {
    expect(store.kept()).toBeNull();
    store.keep(all);
    expect(store.kept()).toEqual(all);
    store.keep({ words, small: [], payers: [] });
    expect(store.kept()).toEqual({ words, small: [], payers: [] });
    expect(box.length).toBe(1);
    store.forget();
    expect([store.kept(), box.length]).toEqual([null, 0]);
  });
  it("never puts another wallet in the place of the one it keeps", () => {
    store.keep(all);
    expect(() => store.keep({ ...all, words: words.replace("junk", "test") })).toThrow("another refill wallet");
    expect(store.kept()).toEqual(all);
  });
  it("lets no other payment take the place of an open one", () => {
    store.keep(all);
    expect(() => store.keep({ ...all, attempt: { ...attempt, input: hash } })).toThrow("still open");
    store.keep({ ...all, attempt });
    const { attempt: _, ...rest } = all;
    store.keep(rest);
    store.keep({ ...all, attempt: { ...attempt, input: hash } });
    expect(store.kept()!.attempt!.input).toBe(hash);
  });
  it("never takes a damaged entry for an empty one", () => {
    store.keep(all);
    const good = box.getItem(only())!;
    const bad = [
      "", "null", "{}", "[]", good.slice(0, -2), good.replace('"version":1', '"version":2'), good.replace(words, "too few words"), good.replace(SMALL, "0x12"), good.replace(/"small":\[.*?\]/, '"small":7'),
      good.replace(/"payers":\[.*?\]/, '"payers":[5]'), good.replace('"count":3', '"count":"3"'), good.replace('"at":6', '"at":-6'), good.replace('"usdt":"20"', '"usdt":20'), good.replace(/"outputs":\[.*?\]/, '"outputs":["x"]'),
      good.replace(/"homes":\[.*?\]/, '"homes":["x"]'), good.replace('"home":true', '"home":1'),
    ];
    for (const text of bad) {
      expect(text).not.toBe(good);
      box.setItem(only(), text);
      expect(store.kept).toThrow(store.Damaged);
      expect(() => store.keep(all)).toThrow(store.Damaged);
    }
    store.forget();
    store.keep(all);
    expect(store.kept()).toEqual(all);
  });
  it("keeps nothing that it could not read again, and says so when the browser cannot save", () => {
    expect(() => store.keep({ ...all, payers: ["0x1" as Address] })).toThrow("could not be saved");
    expect(store.kept()).toBeNull();
    box.full = true;
    expect(() => store.keep(all)).toThrow("could not save");
    vi.stubGlobal("localStorage", undefined);
    expect(store.kept).toThrow("does not let Hornbill read its storage");
  });
  it("lets one tab work at a time, and refuses without locks", async () => {
    const held = new Set<string>();
    const locks = {
      async request(name: string, _: object, fn: (l: object | null) => unknown) {
        if (held.has(name)) return fn(null);
        held.add(name);
        try {
          return await fn({ name });
        } finally {
          held.delete(name);
        }
      },
    };
    vi.stubGlobal("navigator", { locks });
    let free = () => {};
    const first = store.withLock("move", () => new Promise<string>((r) => (free = () => r("first"))));
    await expect(store.withLock("move", async () => "second")).rejects.toThrow("Hornbill is busy with another step, perhaps in another tab. Try again in a moment.");
    await expect(store.withLock("other", async () => "other")).resolves.toBe("other");
    free();
    await expect(first).resolves.toBe("first");
    await expect(store.withLock("move", async () => { throw new Error("down"); })).rejects.toThrow("down");
    await expect(store.withLock("move", async () => "third")).resolves.toBe("third");
    vi.stubGlobal("navigator", {});
    await expect(store.withLock("move", async () => 1)).rejects.toThrow("too old");
    expect(await store.keepStorage()).toBe(false);
    vi.stubGlobal("navigator", { storage: { persisted: async () => false, persist: async () => true } });
    expect(await store.keepStorage()).toBe(true);
  });
});
