import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LIVE, lookAtIndex, parsePublicRecord } from "../src/core/record.ts";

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
