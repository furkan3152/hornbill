import { readFileSync } from "node:fs";
import { AUTH_TYPE_DIRECT_KEY, EvmAddressFieldConverter, MerkleService, PoseidonHashService } from "@0xbow/privacy-pools-v2-sdk";
import { type Address, type Hex, numberToHex, toFunctionSelector, toHex } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MOST_IN, POOL, PUBLIC_NODES, RELAYER_URL, firstRefill, servicesAt } from "../src/core/config.ts";
import { assertEveryNote, deriveKeys } from "../src/core/pool.ts";
import { LIVE, lookAtIndex, parsePublicRecord } from "../src/core/record.ts";
import { accountOf } from "../src/core/words.ts";
import { shelf } from "../src/shelf.ts";
import { type Real, run } from "../src/threads/real.ts";
import { reach, reachKeeper, serve } from "../src/threads/wire.ts";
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
  it("says in our own server's words how long there will be no lists, and in its own when somebody else refuses", async () => {
    const words = "The pool's lists were read too often from your network. Try again in 50 minutes.";
    const refused = (body: string, headers: Record<string, string> = {}) => {
      vi.stubGlobal("fetch", async () => new Response(body, { status: 429, headers }));
      return expect(lookAtIndex(LIVE)).rejects;
    };
    await refused(JSON.stringify({ error: words }), { "retry-after": "3000" }).toThrow(`${words} Your money has not moved.`);
    for (const [body, headers] of [[JSON.stringify({ error: "Too Many Requests" })], ["<html>", { "retry-after": "60" }], ["{}", { "retry-after": "60" }]] as const) await refused(body, headers).toThrow("The pool's public index did not answer. Your money has not moved. Try again in a minute.");
  });
  it("keeps its last copy of each list, and only takes the newer block over when our server says that nothing else is new", async () => {
    const all = { notes: [{ hint: "0x5" }], ...record() } as Record<string, any>;
    const later = { ...all, snapshotBlockNumber: String(Number(all.snapshotBlockNumber) + 11) };
    let [now, tag, down] = [all, 'W/"a"', false];
    /** Our server names the block that the lists reach by now. */
    let names = true;
    let asked: string[] = [];
    vi.stubGlobal("fetch", async (u: string, init: RequestInit) => {
      const known = new Headers(init.headers).get("if-none-match");
      asked.push(`${new URL(u).pathname.split("/").at(-1)} ${known}`);
      if (down) return new Response("{}", { status: 502 });
      const [said, etag] = u.includes("/labels/") ? [{ labels: ["7"] }, 'W/"list"'] : [now, tag];
      const headers = { etag, ...(names && said === now && { "x-snapshot-block": now.snapshotBlockNumber }) };
      return known === etag ? new Response(null, { status: 304, headers }) : Response.json(said, { headers });
    });
    const read = () => ((asked = []), lookAtIndex({ ...LIVE, asp: "http://ours/api/asp" }));

    const first = await read();
    expect(first.record).toEqual(parsePublicRecord(all));
    expect(asked.sort()).toEqual(["payload null", "poi-required null", "rejected null"]);
    // Whatever becomes of the lists, the copy stays as it came.
    (first.raw.notes as unknown[]).length = 0;

    now = later;
    const same = await read();
    expect(asked.sort()).toEqual(['payload W/"a"', 'poi-required W/"list"', 'rejected W/"list"']);
    // As if all of it had come once more.
    expect(same).toEqual({ record: parsePublicRecord(later), screening: { refused: new Set([7n]), asks: new Set([7n]) }, raw: { ...later, snapshotBlockNumber: String(same.record.toBlock) } });

    // Without the newer block it is the copy as it came, which is as good and costs the node a longer list.
    names = false;
    expect((await read()).record).toEqual(parsePublicRecord(all));

    down = true;
    await expect(read()).rejects.toThrow("The pool's public index did not answer. Your money has not moved.");
    down = false;
    [now, tag] = [{ ...later, notes: [{ hint: "0x5" }, { hint: "0x6" }] }, 'W/"b"'];
    expect((await read()).raw.notes).toHaveLength(2);
    await read();
    expect(asked).toContain('payload W/"b"');
  });
});

describe("the page and everybody it asks", () => {
  // Whatever 0xbow is asked goes through the server the page came from, so 0xbow does not see this device's IP address.
  const HERE = "https://ours.example";
  const WORDS = "test test test test test test test test test test test junk";
  /** The block in which the wallet of these words has registered. Everyone can look up whose it is. */
  const REGISTERED = 140_111_222;
  const NOW = 141_000_000;
  const BIG: Address = "0x00000000000000000000000000000000000a11ce";
  const word = (n: bigint) => `0x${n.toString(16).padStart(64, "0")}`;
  const OPENING = ["/api/asp/56/public/event-snapshot/payload", "/api/asp/labels/poi-required", "/api/asp/labels/rejected", "/api/relayer/v1/details", "/api/rpc", "a public node"];
  afterEach(() => void vi.unstubAllGlobals());

  /** The code of the live page. `index` is what our server says when it is asked for the pool's record, and `calls` what BNB Chain's contracts say. */
  async function page(index: () => object | null, calls: Record<string, bigint>) {
    vi.stubGlobal("location", { origin: HERE, hash: "" });
    vi.stubGlobal("document", { addEventListener: () => {}, visibilityState: "visible" });
    vi.stubGlobal("addEventListener", () => {});
    vi.stubGlobal("localStorage", fakeStorage());
    vi.stubGlobal("navigator", { locks: { request: (_: string, __: object, fn: (l: object) => unknown) => fn({}) } });
    const said = new Map(Object.entries(calls).map(([name, n]) => [toFunctionSelector(name), word(n)]));
    const chain: Record<string, (p: any[]) => unknown> = { eth_blockNumber: () => numberToHex(net.head), eth_gasPrice: () => "0x5", eth_getBalance: () => "0xde0b6b3a7640000", eth_getTransactionCount: () => "0x3", eth_getCode: () => "0x", eth_getBlockByNumber: () => null, eth_getLogs: () => [], eth_call: ([{ data }]) => (data.startsWith(toFunctionSelector("roots(uint256)")) && !net.whole ? word(6n) : (said.get(data.slice(0, 10)) ?? word(0n))) };
    const heard: { who: string; what: string }[] = [];
    const asked = () => [...new Set(heard.map(({ who, what }) => (who === "ours" ? what.split(/[ ?]/)[0]! : who)))].sort();
    /** The newest block, whether the pool's events can be read, and whether the index has named every note in the pool. */
    const net = { head: NOW + 20, events: true, whole: true };
    vi.stubGlobal("fetch", async (u: string | Request, init?: RequestInit) => {
      const { origin, pathname, search } = new URL(u instanceof Request ? u.url : u, HERE);
      const body = u instanceof Request ? await u.text() : String(init?.body ?? "");
      if (!pathname.startsWith("/circuits/")) heard.push({ who: origin === HERE ? "ours" : PUBLIC_NODES.some((n) => new URL(n).origin === origin) ? "a public node" : origin, what: `${pathname}${search} ${body}`.toLowerCase() });
      const no = new Response("{}", { status: 502 });
      if (!body.includes('"jsonrpc"')) {
        const list = pathname.includes("/labels/") ? { labels: [] } : pathname.includes("/association-set/") ? { leaves: [] } : pathname.endsWith("/payload") ? index() : null;
        return list ? Response.json(list) : no;
      }
      const { id, method, params } = JSON.parse(body);
      if (method === "eth_getLogs" && params[0].address === POOL.poolVault && !net.events) return no;
      return Response.json({ jsonrpc: "2.0", id, result: chain[method]!(params) });
    });
    const [work, desk] = [new MessageChannel(), new MessageChannel()];
    run(work.port1);
    serve(desk.port1, shelf);
    const k = await reachKeeper(await reach<Real>(work.port2).open(desk.port2, MOST_IN));
    await k.keep(WORDS);
    return { k, heard, asked, net };
  }
  /** The wallet of these words, which the pool knows and which has nothing in it, and what the index says about it. */
  async function registered(more: object = {}) {
    const { address, seal } = accountOf(WORDS);
    const keys = deriveKeys(address, seal);
    const poseidon = await PoseidonHashService.create();
    const hash = poseidon.hash([keys.privateNullifyingKey]);
    const leaf = poseidon.hash([new EvmAddressFieldConverter().toField(address), hash, poseidon.hash([AUTH_TYPE_DIRECT_KEY, keys.privateRevocableKey])]);
    const row = (leaf: bigint, i: number, block: number) => ({ leaf: String(leaf), leafIndex: String(i), blockNumber: String(block), eventType: "inserted", root: "5", txHash: word(9n), logIndex: 0, blockTimestamp: "2026-12-01T00:00:00.000Z" });
    const list = { chainId: "56", entrypoint: POOL.entrypoint, snapshotBlockNumber: String(NOW), generatedAt: "2026-12-24T00:00:00.000Z", hasMore: false, deposits: [], transacts: [], ragequits: [], leaves: [row(77n, 0, 139_000_000)], keystoreLeaves: [row(55n, 0, 139_000_000), row(BigInt(leaf), 1, REGISTERED)], notes: [], ...more };
    return page(() => list, { "nullifyingKeys(address)": BigInt(hash), "viewingKeys(address)": 5n, "previewRedeem(uint256)": 10n ** 18n, "isKnownRoot(uint256)": 1n, "currentRootIndex()": 7n, "roots(uint256)": BigInt(await new MerkleService({ hashService: poseidon }).computeRoot([word(77n) as Hex])) });
  }
  /** What our server was asked with this block in the question. */
  const named = (heard: { who: string; what: string }[], block: number) => heard.filter(({ who, what }) => who === "ours" && [String(block), block.toString(16)].some((n) => what.includes(n)));

  it("asks nobody but our server and the public nodes when it opens an account to put money in", async () => {
    const { k, asked } = await page(() => null, { "balanceOf(address)": 10n ** 20n, "previewRedeem(uint256)": 10n ** 18n });
    expect(await k.start()).toBe(false);
    expect(k.view().trouble).toContain("The pool's public index did not answer.");
    await k.stop();
    expect(asked()).toEqual(OPENING);
  });
  it("never tells our server in which block the refill wallet has registered, also when the pool's events cannot be read", async () => {
    const { k, heard, net } = await registered();
    net.events = false;
    await k.look();
    expect(named(heard, REGISTERED)).toEqual([]);
    expect(k.view()).toMatchObject({ pool: null, trouble: "BNB Chain did not answer. Try again in a minute." });
    net.events = true;
    await k.look();
    expect(k.view()).toMatchObject({ pool: { ready: [], waiting: [], refused: [] }, trouble: null });
    Object.assign(net, { head: NOW + 500, events: false });
    await k.look();
    await k.stop();
    expect(k.view().trouble).toBe("BNB Chain did not answer. Try again in a minute.");
    expect(named(heard, REGISTERED)).toEqual([]);
  });
  it("does not call a wallet empty when the index leaves notes out, also when the contract knows its list as an older one", async () => {
    const { k, net } = await registered();
    net.whole = false;
    await k.look();
    expect(k.view()).toMatchObject({ pool: null, trouble: "The pool's public list could not be read in full. Try again in a minute." });
    net.whole = true;
    await k.look();
    await k.stop();
    expect(k.view()).toMatchObject({ pool: { ready: [], waiting: [], refused: [] }, trouble: null });
  });
  it("asks anew for the notes that are newer than the index, for a node that is a block behind says once that there are none", async () => {
    const leaf = (n: number) => toHex(n, { size: 32 });
    const root = async (leaves: Hex[]) => BigInt(await new MerkleService({ hashService: await PoseidonHashService.create() }).computeRoot(leaves));
    const newest = await root([leaf(1), leaf(2)]);
    const chain = { readContract: async ({ functionName }: { functionName: string }) => (functionName === "roots" ? newest : 0) };
    let made = 0;
    // Each reader keeps what it has heard, like the SDK's.
    const fresh = () => ({ made: ++made, getStateLeaves: ((had) => async () => had)(made === 1 ? [leaf(1)] : [leaf(1), leaf(2)]) });
    expect(await assertEveryNote(chain as never, fresh as never)).toMatchObject({ made: 2 });
  });
  it("nor when the index leaves its list of notes out", async () => {
    const { k, heard, asked } = await registered({ notes: undefined });
    await k.look();
    await k.stop();
    expect(named(heard, REGISTERED)).toEqual([]);
    expect(asked()).toEqual(OPENING);
    expect(k.view()).toMatchObject({ pool: null, trouble: "The pool's public index answered with something unexpected, so nothing was done. Try again in a minute." });
  });
  it("asks the relayer itself for money that goes home, and does not tell our server where that is", async () => {
    expect(servicesAt(HERE)).toEqual({ asp: `${HERE}/api/asp`, relayer: `${HERE}/api/relayer`, home: RELAYER_URL });
    const { k, heard, asked } = await registered();
    await k.look();
    expect(asked()).not.toContain(RELAYER_URL);
    expect(await k.home(BIG, 10)).toBe(false);
    await k.stop();
    expect(k.view().trouble).toContain("The relayer did not answer, so nothing was sent.");
    expect(heard.filter(({ who }) => who === RELAYER_URL).map(({ what }) => what)).toEqual(["/v1/details "]);
    const home = BIG.slice(2).toLowerCase();
    expect([heard.some(({ who, what }) => who === "a public node" && what.includes(home)), heard.some(({ who, what }) => who === "ours" && what.includes(home))]).toEqual([true, false]);
  });
});

describe("the refill that is chosen first", () => {
  const S = 10n ** 18n;
  const rate = 1_006n * 10n ** 15n;
  const notes = (...usdt: number[]) => usdt.map((u) => ({ shares: (BigInt(u) * S * S) / rate }));
  it("is 20 USDT, or the largest one that there is money for", () => {
    expect(firstRefill(notes(500), rate)).toBe(20);
    expect(firstRefill(notes(100), rate)).toBe(20);
    expect(firstRefill(notes(15), rate)).toBe(10);
    expect(firstRefill(notes(12), rate)).toBe(10);
  });
  it("goes by the largest deposit, because two are never spent together", () => expect(firstRefill(notes(15, 15), rate)).toBe(10));
  it("is the smallest one when there is money for none", () => {
    expect(firstRefill(notes(3), rate)).toBe(5);
    expect(firstRefill([], rate)).toBe(5);
  });
});
