/** Money going into the pool and back out in public: everything that must be refused, with no chain and no service. */
import { PoseidonHashService } from "@0xbow/privacy-pools-v2-sdk";
import { type Address, BaseError, type Hex, HttpRequestError, encodeAbiParameters, encodeEventTopics, encodeFunctionData, erc20Abi, maxUint256, parseAbi, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POOL, PP_USDT, PP_USDT_ROUTER, PP_USDT_ZAP, RELAYER_ADDRESS, USDT } from "../src/core/config.ts";
import { poolNotes, screened, sharesFor, sharesToUsdt } from "../src/core/flows.ts";
import { NotYet } from "../src/core/nodes.ts";
import { askRelayer, assertMyKeystore, chainReader, corrected, expectCall, indexOf, readRegistration } from "../src/core/pool.ts";
import { LIVE, fetchPublicRecord, lookAtIndex } from "../src/core/record.ts";
import type { TxRequest } from "../src/core/tx.ts";

const THIEF: Address = "0x00000000000000000000000000000000000000bd";
const HASH = `0x${"ab".repeat(32)}` as Hex;
const account = privateKeyToAccount(generatePrivateKey());
afterEach(() => void vi.unstubAllGlobals());

const details = () => ({
  id: 56,
  type: "evm",
  relayerAddress: RELAYER_ADDRESS,
  contracts: { entrypoint: POOL.entrypoint, poolVault: POOL.poolVault, relay: POOL.relay, relaySwaps: POOL.relaySwaps },
  yield: [{ ppToken: PP_USDT, underlying: USDT, router: PP_USDT_ROUTER, zap: PP_USDT_ZAP, ppDecimals: 18, underlyingDecimals: 18, underlyingSymbol: "USDT" }],
});
it("refuses a relayer that names any other contract, whichever way it is asked", async () => {
  const asked: string[] = [];
  const says = (d: object) => (vi.stubGlobal("fetch", async (u: string) => (asked.push(u), Response.json({ chains: [{ id: 1 }, d] }))), askRelayer("http://there/relayer"));
  expect(await says(details())).toEqual(details());
  expect(asked).toEqual(["http://there/relayer/v1/details"]);
  const wrong: object[] = [{ yield: [] }, { yield: undefined }, { contracts: undefined }, { relayerAddress: undefined }].map((gone) => ({ ...details(), ...gone }));
  for (const k of ["router", "zap", "underlying", "ppToken"]) wrong.push({ ...details(), yield: [{ ...details().yield[0], [k]: THIEF }] });
  for (const k of ["entrypoint", "poolVault", "relay", "relaySwaps"]) wrong.push({ ...details(), contracts: { ...details().contracts, [k]: THIEF } });
  for (const d of wrong) await expect(says(d)).rejects.toThrow("knows, so it stopped. Nothing was moved.");
  // It sends from whatever account it likes: the proof fixes who gets what.
  const moved = { ...details(), relayerAddress: "0xfDECe4000000000000000000000000000000beef" };
  expect(await says(moved)).toEqual(moved);
  await expect(says({ ...details(), relayerAddress: "0x12" })).rejects.toThrow("knows, so it stopped. Nothing was moved.");
});
it("goes on without a relayer that does not answer", async () => {
  for (const answer of [() => Promise.reject(new TypeError("Failed to fetch")), async () => new Response("{}", { status: 429 }), async () => new Response("<html>"), async () => Response.json({ chains: [{ id: 1 }] })]) {
    vi.stubGlobal("fetch", answer);
    expect(await askRelayer("http://there/relayer")).toBeNull();
  }
});

it("lets through only the expected call, to the expected contract, with no BNB", () => {
  const data = encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [PP_USDT_ZAP, 5n] });
  expect(expectCall({ to: USDT, data }, USDT, erc20Abi, "approve")).toEqual([PP_USDT_ZAP, 5n]);
  const bad: TxRequest[] = [{ to: THIEF, data }, { to: USDT, data, value: 1n }, { to: USDT }, { to: USDT, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [THIEF, 5n] }) }];
  for (const tx of bad) expect(() => expectCall(tx, USDT, erc20Abi, "approve")).toThrow("does not expect");
});

/** A share is worth 1.006 USDT here. `price` is what the token says its shares cost. */
function sized(o: { shares?: bigint; price?: bigint; most?: bigint } = {}) {
  const budget = parseEther("25");
  const shares = o.shares ?? ((budget - 25n * 10n ** 12n) * 1000n) / 1006n;
  const chain = { readContract: async () => o.price ?? (shares * 1006n) / 1000n };
  const sizeSharesForBudget = async (b: bigint) => ({ shares, maxUnderlyingIn: o.most ?? b });
  return sharesFor({ chain, session: { yieldFor: () => ({ deposit: { sizeSharesForBudget } }) } } as never, budget);
}
it("lets the SDK size a deposit like everybody else's, and checks its price with the token itself", async () => {
  const usdt = parseEther("25");
  expect(await sized()).toBe(((usdt - 25n * 10n ** 12n) * 1000n) / 1006n);
  for (const o of [{ price: usdt + 1n }, { price: usdt - usdt / 9_000n }, { most: usdt + 1n }]) await expect(sized(o)).rejects.toThrow("another amount than its shares are worth");
  for (const o of [{ shares: usdt * 2n, price: usdt }, { shares: usdt / 2n, price: usdt }, { shares: 0n, price: usdt }]) await expect(sized(o)).rejects.toThrow("looks wrong");
});

/** A wallet with 25 loose shares. `pays` is what the zap says it would pay, `arrives` what it then sends. */
function loose(pays: bigint, arrives: bigint, allowance = 0n, fair = parseEther("25.158")) {
  const sent: TxRequest[] = [];
  const log = { address: USDT, topics: encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args: { from: THIEF, to: account.address } }), data: encodeAbiParameters([{ type: "uint256" }], [arrives]), blockHash: HASH, blockNumber: 1n, logIndex: 0, transactionHash: HASH, transactionIndex: 0, removed: false };
  const chain = {
    readContract: async ({ functionName }: { functionName: string }) => (functionName === "allowance" ? allowance : fair),
    simulateContract: async () => ({ result: pays }),
    waitForTransactionReceipt: async () => ({ logs: [log] }),
  };
  return { sent, pool: { chain, address: account.address, send: async (tx: TxRequest) => (sent.push(tx), HASH) } as never };
}
it("turns shares into USDT with an exact allowance, and only for what they are worth", async () => {
  const fair = parseEther("25.158");
  const shares = parseEther("25");
  const ok = loose(fair, fair);
  expect(await sharesToUsdt(ok.pool, shares)).toBe(HASH);
  expect(expectCall(ok.sent[0]!, PP_USDT, erc20Abi, "approve")).toEqual([PP_USDT_ZAP, shares]);
  expect(ok.sent.map((t) => t.to)).toEqual([PP_USDT, PP_USDT_ZAP]);

  const again = loose(fair, fair, shares);
  await sharesToUsdt(again.pool, shares);
  expect(again.sent).toHaveLength(1);
  const unlimited = loose(fair, fair, maxUint256);
  await sharesToUsdt(unlimited.pool, shares);
  expect(expectCall(unlimited.sent[0]!, PP_USDT, erc20Abi, "approve")).toEqual([PP_USDT_ZAP, shares]);

  const poor = loose(fair / 2n, fair / 2n);
  await expect(sharesToUsdt(poor.pool, shares)).rejects.toThrow("pay back less");
  expect(poor.sent.map((t) => t.to)).toEqual([PP_USDT]);
  await expect(sharesToUsdt(loose(fair, fair / 2n).pool, shares)).rejects.toThrow("Less USDT arrived");
});
it("still lets people leave after a loss, when a share is worth less than it was", async () => {
  const lost = parseEther("20");
  expect(await sharesToUsdt(loose(lost, lost, 0n, lost).pool, parseEther("25"))).toBe(HASH);
  await expect(sharesToUsdt(loose(0n, 0n, 0n, 0n).pool, parseEther("25"))).rejects.toThrow("still yours");
});

const inPool = (o: object) => ({ commitment: HASH, label: "0x5", tokenId: PP_USDT, value: "0x19", status: "PENDING", createdAtBlock: "0x1", ...o });
it("leaves out empty notes", async () => {
  const session = { exportAccount: async () => ({ notes: [inPool({}), inPool({ value: "0x0", status: "ACTIVE" }), inPool({ status: "ACTIVE" }), inPool({ status: "ACTIVE", tokenId: USDT })] }) };
  const note = { commitment: HASH, label: "0x5", shares: 25n, time: 1, since: 1 };
  expect(await poolNotes(session as never)).toEqual({ ready: [note], waiting: [note], refused: [] });
});
it("knows when the money behind a note came in, however many payments have been made with it since", async () => {
  const session = { exportAccount: async () => ({ notes: [inPool({ status: "ACTIVE", createdAtBlock: "0x9" }), inPool({ status: "SPENT", createdAtBlock: "0x4" }), inPool({ status: "SPENT", createdAtBlock: "0x7" }), inPool({ label: "0x6", createdAtBlock: "0x8" })] }) };
  const { ready, waiting } = await poolNotes(session as never);
  expect([ready[0], waiting[0]]).toMatchObject([{ time: 9, since: 4 }, { time: 8, since: 8 }]);
});

it("finds a refused deposit on the pool's whole list, on this device and without a question", async () => {
  const note = (label: Hex) => ({ commitment: `0xc${label.slice(2)}` as Hex, label, shares: 25n, time: 1, since: 1 });
  const [ready, waits, refused, asks] = (["0x1", "0x2", "0x3", "0x4"] as Hex[]).map(note);
  const hash = await PoseidonHashService.create();
  const id = (l: Hex) => BigInt(hash.hash([l]));
  vi.stubGlobal("fetch", () => { throw new Error("nobody is asked"); });
  const notes = { ready: [ready!], waiting: [waits!, refused!, asks!], refused: [] };
  const lists = { refused: new Set([5n, id("0x3")]), asks: new Set([id("0x4"), id("0x1")]) };
  expect(await screened(notes, lists)).toEqual({ ready: [ready], waiting: [waits, { ...asks, asks: true }], refused: [refused] });
  // Nobody knows anything as long as the lists could not be read.
  expect(await screened(notes, null)).toEqual(notes);
});

it("asks nobody when a note was made or spent, as long as the pool's public record has it", async () => {
  const asked: unknown[] = [];
  const chain = { readContract: async (c: { args: unknown[] }) => (asked.push(c.args[0]), 9n) };
  const rpc = chainReader(chain as never, { made: (note) => (note === 5n ? 1234 : undefined), spent: (n) => (n === 7n ? 4321 : 0), reach: () => undefined });
  const abi = parseAbi(["function commitments(uint256) view returns (uint256)", "function spentNullifiers(uint256) view returns (uint256)"]);
  const made = (address: Address, functionName: string, n: bigint) => rpc.readContract({ address, abi, functionName, args: [n] } as never);
  expect(await made(POOL.poolVault, "commitments", 5n)).toBe(1234n);
  expect(asked).toEqual([]);
  // The number that shows a note as spent is known to nobody else before it is. To ask about it would tie the two for good.
  expect([await made(POOL.poolVault, "spentNullifiers", 7n), await made(POOL.poolVault, "spentNullifiers", 8n)]).toEqual([4321n, 0n]);
  expect(asked).toEqual([]);
  // A note that is newer than the record and another contract still go to the chain.
  expect(await made(POOL.poolVault, "commitments", 6n)).toBe(9n);
  expect(await made(THIEF, "commitments", 5n)).toBe(9n);
  expect(asked).toEqual([6n, 5n]);
});
it("reads the pool's newest events from the end of the public record on, like everybody", async () => {
  // The SDK would start at the block of a deposit, of a payment home or of the account's registration, whenever it could not read something the first time. Each of these blocks tells whose it is.
  let asked: bigint[] = [];
  let reach: bigint | undefined = 7_000n;
  const rpc = chainReader({ getLogs: async (q: { fromBlock: bigint }) => (asked.push(q.fromBlock), []) } as never, { made: () => undefined, spent: () => 0, reach: () => reach });
  const scan = async (name: string, fromBlock: bigint, o: object = {}) => {
    asked = [];
    await rpc.getLogsPaginated({ address: POOL.poolVault, events: parseAbi([`event ${name}(uint256 a)`]), fromBlock, toBlock: 9_000n, ...o } as never);
    return asked;
  };
  for (const name of ["Note", "Deposited", "Transacted", "Ragequit"]) {
    for (const from of [7_000n, 7_001n, 8_123n]) expect([name, await scan(name, from)]).toEqual([name, [7_000n]]);
    // What is older stands on the record, and whoever does not find it there must not go on without it.
    await expect(scan(name, 6_999n)).rejects.toThrow("BNB Chain did not answer. Your money has not moved. Try again in a minute.");
    expect(asked).toEqual([]);
  }
  // One block alone is a question for the public nodes. See nodes.ts.
  expect(await scan("Ragequit", 8_123n, { toBlock: 8_123n })).toEqual([8_123n]);
  // The pool's tree goes on from where this page has read it, and the list of accounts is everybody's.
  expect(await scan("LeavesInserted", 6_000n)).toEqual([6_000n]);
  expect(await scan("LeafInserted", 6_000n, { address: POOL.keystore })).toEqual([6_000n]);
  // Without the record everything is read from the pool's first day on.
  reach = undefined;
  expect(await scan("Note", 5n)).toEqual([5n]);
});

describe("the pool's index, as the SDK reads it", () => {
  const word = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
  const when = { blockTimestamp: "2026-12-24T06:00:00.000Z", logIndex: "3" };
  const row = (n: number, more: object) => ({ txHash: word(n), blockNumber: String(n), ...when, ...more });
  const leaf = { leaf: "5", leafIndex: "0", root: "5", eventType: "inserted" };
  /** A deposit, a payment made with it, and a public exit, all in the last quarter of an hour but the first. */
  const payload = () => ({
    chainId: "56", snapshotBlockNumber: "9000", generatedAt: when.blockTimestamp, hasMore: false,
    deposits: [row(100, { depositAddress: THIEF, outputCommitment: "11", depositedValue: "25", fee: "0", asset: PP_USDT })],
    transacts: [row(8_000, { outputCommitments: ["12"], nullifierHashes: ["111"], caller: THIEF, withdrawnValue: "5", relayFee: null, encryptedPayload: null, asset: PP_USDT })],
    ragequits: [row(8_500, { ragequitter: THIEF, withdrawnValue: "20", commitment: "12", nullifierHash: "112", label: "7", asset: PP_USDT })],
    leaves: [row(100, leaf)], keystoreLeaves: [row(90, { ...leaf, eventType: "leaf_inserted" })],
    notes: [row(100, { hint: word(1), ephemeralPubKey: word(2), encryptedPayload: "0xab" }), row(8_000, { hint: word(3), ephemeralPubKey: word(4), encryptedPayload: "0xcd" })],
  });
  async function open() {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => (asked.push(new URL(u).pathname.split("/").at(-1)!), Response.json(u.includes("/payload") ? payload() : { labels: [] })));
    const [scans, homes, paid]: [unknown[], unknown[], unknown[]] = [[], [], []];
    const ways = { home: (...m: unknown[]) => homes.push(...m), paid: (...p: unknown[]) => paid.push(p) };
    const chain = { root: async (): Promise<bigint> => 0n };
    const index = indexOf(LIVE, { getLogsPaginated: async (q: object) => (scans.push(q), []), readContract: ({ functionName }: { functionName: string }) => (expect(functionName).toBe("latestASPRoot"), chain.root()) } as never, ways as never, await lookAtIndex(LIVE));
    asked.length = 0;
    return { index, asked, scans, homes, paid, chain };
  }

  it("is read once for each look, and the SDK's own parser gets all it wants out of that", async () => {
    const { index, asked, scans, homes, paid } = await open();
    const { events, lastSyncedBlock } = await index.provider.getNoteEvents("0x0");
    const snapshot = await index.provider.getEventSnapshot();
    // The look that opened the account serves the first round too.
    expect(asked).toEqual([]);
    expect(events.map((e) => [Number(e.blockNumber), e.encryptedPayload])).toEqual([[100, "0xab"], [8_000, "0xcd"]]);
    expect([Number(lastSyncedBlock), Number(snapshot.snapshotBlockNumber)]).toEqual([7_000, 7_000]);
    expect(snapshot.drops).toBeUndefined();
    expect([snapshot.deposits, snapshot.transacts, snapshot.ragequits].map((l) => l.length)).toEqual([1, 1, 1]);
    // What the index may not know yet is read from the chain, and before that it is known what belongs to which side.
    expect(scans).toMatchObject([{ address: POOL.poolVault, fromBlock: 7_001n }]);
    expect([homes, paid]).toEqual([[11n], [[word(8_000), [12n]]]]);
    // Later only what is new.
    expect((await index.provider.getNoteEvents("0x65")).events.map((e) => Number(e.blockNumber))).toEqual([8_000]);
    await index.provider.getEventSnapshot();
    expect(asked.sort()).toEqual(["payload", "poi-required", "rejected"]);
  });
  it("knows when every note was made and spent", async () => {
    const { index } = await open();
    await index.provider.getNoteEvents("0x0");
    const time = Date.parse(when.blockTimestamp) / 1000;
    expect([11n, 12n, 13n].map(index.made)).toEqual([time, time, undefined]);
    expect([111n, 112n, 113n].map(index.spent)).toEqual([time, time, 0]);
  });
  it("keeps the last good answer, and says that it is the last one", async () => {
    const { index } = await open();
    await index.provider.getNoteEvents("0x0");
    expect(index.missed()).toBeNull();
    vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
    await expect(index.provider.getNoteEvents("0x0")).rejects.toThrow();
    expect(index.latest().record.toBlock).toBe(7_000n);
    expect(index.missed()).toMatchObject({ message: expect.stringContaining("did not answer") });
  });
  it("says so when the list of approved deposits cannot be read: the SDK would only show them as not approved", async () => {
    const { index } = await open();
    await index.provider.getNoteEvents("0x0");
    vi.stubGlobal("fetch", async () => new Response("no", { status: 503 }));
    await index.provider.getLeaves().catch(() => {});
    expect(index.missed()).toMatchObject({ message: "0xbow's list of approved deposits could not be read, so money that it has approved may look as if it were still being checked. Try again in a minute." });
  });
  it("knows when that list is not the one in the contract: the SDK then believes neither, and shows approved money as not approved", async () => {
    const { index, chain } = await open();
    const said = { message: "0xbow's list of approved deposits and BNB Chain do not agree right now, so money that it has approved may look as if it were still being checked. Try again in a minute." };
    const list = async (...leaves: string[]) => (vi.stubGlobal("fetch", async () => Response.json({ leaves })), await index.provider.getLeaves());
    // Before the list was asked for there is nothing to compare.
    expect(await index.differs()).toBeUndefined();
    const root = BigInt((await PoseidonHashService.create()).hash(["0x5", "0xff"] as Hex[]));
    chain.root = async () => root;
    await list("5", "255");
    expect(await index.differs()).toBeNull();
    for (const wrong of [["5", "255", "6"], ["5", "254"], ["5"], []]) {
      await list(...wrong);
      expect(await index.differs(), String(wrong)).toMatchObject(said);
    }
    // Nobody is blamed when the contract cannot be read, and nobody can say that the two agree.
    chain.root = async () => Promise.reject(new Error("no answer"));
    expect(await index.differs()).toBeUndefined();
    chain.root = async () => root;
    await list("5", "255");
    expect(await index.differs()).toBeNull();
    expect(index.missed()).toBeNull();
  });
  it("loads the list of approved deposits again only when it has changed", async () => {
    const { index } = await open();
    let [leaves, tag] = [["5", "255"], 'W/"a"'];
    let asked: (string | null)[] = [];
    const answer = async (_: string, init: RequestInit) => {
      const known = new Headers(init.headers).get("if-none-match");
      asked.push(known);
      return known === tag ? new Response(null, { status: 304, headers: { etag: tag } }) : Response.json({ leaves }, { headers: { etag: tag } });
    };
    vi.stubGlobal("fetch", answer);
    for (let i = 0; i < 2; i++) expect((await index.provider.getLeaves()).map(BigInt)).toEqual([5n, 255n]);
    [leaves, tag] = [["5", "255", "6"], 'W/"b"'];
    expect(await index.provider.getLeaves()).toHaveLength(3);
    expect(asked).toEqual([null, 'W/"a"', 'W/"a"']);

    // As patient as the SDK's own client: three more tries when the line breaks, and none when somebody says no.
    asked = [];
    let broken = 3;
    vi.stubGlobal("fetch", async (u: string, init: RequestInit) => {
      if (broken-- > 0) throw new TypeError("Failed to fetch");
      return answer(u, init);
    });
    expect(await index.provider.getLeaves()).toHaveLength(3);
    expect(asked).toEqual(['W/"b"']);
    let tries = 0;
    for (const headers of [{}, { "retry-after": "60" }] as Record<string, string>[]) {
      tries = 0;
      vi.stubGlobal("fetch", async () => (tries++, Response.json({ error: "Too many requests. Wait a minute." }, { status: 429, headers })));
      await expect(index.provider.getLeaves()).rejects.toThrow();
      expect(tries).toBe(1);
    }
    vi.stubGlobal("fetch", async () => (tries++, Promise.reject(new TypeError("Failed to fetch"))));
    await expect(index.provider.getLeaves()).rejects.toThrow("Failed to fetch");
    expect(tries).toBe(5);
  });
});

describe("the notes that the SDK lists", () => {
  const note = (commitment: string, status = "ACTIVE") => ({ commitment, status });
  /** An account whose notes nobody has settled yet, and the numbers that show them as spent: ten times as large. */
  function holder({ notes = [note("0x1"), note("0x2")], takenOut = [] as [commitment: string, nullifier: string][], unread = new Map<bigint, unknown>() } = {}) {
    const session = { exportAccount: async () => ({ version: 1, notes }) };
    corrected(session as never, { unread, takenOut: () => takenOut.map(([commitment, nullifier]) => ({ commitment, nullifier })), nullifierOf: (c) => BigInt(c) * 10n });
    return { unread, list: async () => (await session.exportAccount()).notes.map((n) => `${n.commitment} ${n.status}`) };
  }

  it("calls a note taken out only when the public list shows the number that this account's key alone gives", async () => {
    // The SDK cannot confirm an old public exit: free nodes have forgotten its block. It would count the money as still there.
    // The note stays on the list all the same: without it the payment that left it over could not be read any more.
    // A list that is wrong, or lies, cannot know the number. Then the money still counts as there.
    expect(await holder({ takenOut: [["1", "10"], ["2", "21"], ["3", "30"]] }).list()).toEqual(["0x1 EXITED", "0x2 ACTIVE"]);
    expect(await holder({ notes: [note("0x1", "SPENT"), note("0x2", "EXITED")], takenOut: [["1", "10"], ["2", "20"]] }).list()).toEqual(["0x1 SPENT", "0x2 EXITED"]);
  });
  it("is no list at all while one of them could not be read, and says why", async () => {
    // The SDK leaves such a note out and tells nobody, so all the money would seem to be gone.
    const late = new NotYet();
    const a = holder({ unread: new Map<bigint, unknown>([[5n, new Error("RPC failed", { cause: new BaseError("x", { cause: late }) })]]) });
    await expect(a.list()).rejects.toBe(late);
    a.unread.set(5n, new Error("HTTP request failed."));
    await expect(a.list()).rejects.toThrow("BNB Chain did not answer. Your money has not moved.");
    a.unread.set(5n, new Error("RPC failed", { cause: SPENT_UP }));
    await expect(a.list()).rejects.toThrow("Your network has asked BNB Chain too often today. Try again tomorrow. Your money has not moved.");
    a.unread.clear();
    expect(await a.list()).toEqual(["0x1 ACTIVE", "0x2 ACTIVE"]);
  });
  it("counts a note as unread from the first question until somebody says when it was made", async () => {
    const [unread, known] = [new Map<bigint, unknown>(), new Map<bigint, number>()];
    let answer: () => bigint = () => { throw new Error("down"); };
    const rpc = chainReader({ readContract: async () => answer() } as never, { made: (n) => known.get(n), spent: () => 0, reach: () => undefined }, unread);
    const abi = parseAbi(["function commitments(uint256) view returns (uint256)"]);
    const ask = (n: bigint) => rpc.readContract({ address: POOL.poolVault, abi, functionName: "commitments", args: [n] } as never).catch(() => null);
    await ask(5n);
    await ask(6n);
    expect([...unread.keys()]).toEqual([5n, 6n]);
    answer = () => 1234n;
    await ask(5n);
    known.set(6n, 99);
    await ask(6n);
    expect(unread.size).toBe(0);
  });
});

/** Our own server gives each network only so many answers a day. */
const SPENT_UP = new BaseError("x", { cause: new HttpRequestError({ url: "https://node.test", status: 429, details: JSON.stringify({ error: "Your network has asked BNB Chain too often today. Try again tomorrow." }) }) });
it("does not call an account new only because a node does not show it", async () => {
  const none = { readContract: async () => 0n };
  await expect(assertMyKeystore({ address: account.address, keys: {}, chain: none, keystore: {} } as never)).rejects.toThrow("BNB Chain does not show this account in the pool right now. Nothing was moved. Try again in a minute.");
});
it("says in plain words that a service did not answer", async () => {
  vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
  await expect(fetchPublicRecord(LIVE)).rejects.toThrow("The pool's public index did not answer. Your money has not moved.");
  const down = { readContract: async () => { throw new Error("HTTP request failed."); } };
  await expect(readRegistration(down as never, account.address)).rejects.toThrow("BNB Chain did not answer. Your money has not moved.");
  // Not "in a minute" when that is not true.
  await expect(readRegistration({ readContract: async () => { throw SPENT_UP; } } as never, account.address)).rejects.toThrow("Your network has asked BNB Chain too often today. Try again tomorrow. Your money has not moved.");
});
