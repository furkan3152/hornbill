/** Money going into the pool and back out in public: everything that must be refused, with no chain and no service. */
import { PoseidonHashService } from "@0xbow/privacy-pools-v2-sdk";
import { type Address, BaseError, type Hex, encodeAbiParameters, encodeEventTopics, encodeFunctionData, erc20Abi, maxUint256, parseAbi, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POOL, PP_USDT, PP_USDT_ROUTER, PP_USDT_ZAP, RELAYER_ADDRESS, USDT } from "../src/core/config.ts";
import { poolNotes, screened, sharesFor, sharesToUsdt } from "../src/core/flows.ts";
import { NotYet } from "../src/core/nodes.ts";
import { assertKnownContracts, chainReader, corrected, expectCall, fetchRelayerDetails, openKeys, readRegistration } from "../src/core/pool.ts";
import { LIVE, fetchPublicRecord } from "../src/core/record.ts";
import type { TxRequest } from "../src/core/tx.ts";

const THIEF: Address = "0x00000000000000000000000000000000000000bd";
const HASH = `0x${"ab".repeat(32)}` as Hex;
const account = privateKeyToAccount(generatePrivateKey());
afterEach(() => void vi.unstubAllGlobals());

it("opens the same account for the same wallet, today and in every later version", async () => {
  // The first account of the test words that every Ethereum tool knows. Another number here means that old accounts no longer open.
  const known = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
  const keys = await openKeys(known, null);
  expect(keys.viewingPublicKey).toBe("0x749af022bf7d52cad93609b35c81e020a5373fffbc2a7f193a4e910151b8cb61");
  expect((await openKeys(account, null)).privateNullifyingKey).not.toBe(keys.privateNullifyingKey);
  expect(keys.revocableKeyIndex).toBe("0x0");
});

it("refuses to go on when the pool knows this wallet by other keys", async () => {
  await expect(openKeys(account, { nullifyingKeyHash: 5n, viewingKey: 0n })).rejects.toThrow("other keys");
  const poseidon = await PoseidonHashService.create();
  const keys = await openKeys(account, null);
  const mine = { nullifyingKeyHash: BigInt(poseidon.hash([keys.privateNullifyingKey])), viewingKey: BigInt(keys.viewingPublicKey) };
  expect(await openKeys(account, mine)).toEqual(keys);
  expect(await openKeys(account, { ...mine, viewingKey: 0n })).toEqual(keys);
  await expect(openKeys(account, { ...mine, viewingKey: 7n })).rejects.toThrow("other keys");
});

const details = () => ({
  id: 56,
  type: "evm",
  relayerAddress: RELAYER_ADDRESS,
  contracts: { entrypoint: POOL.entrypoint, poolVault: POOL.poolVault, relay: POOL.relay, relaySwaps: POOL.relaySwaps },
  yield: [{ ppToken: PP_USDT, underlying: USDT, router: PP_USDT_ROUTER, zap: PP_USDT_ZAP, ppDecimals: 18, underlyingDecimals: 18, underlyingSymbol: "USDT" }],
});
it("refuses a relayer that names any other contract", () => {
  expect(() => assertKnownContracts(details() as never)).not.toThrow();
  for (const k of ["router", "zap", "underlying", "ppToken"]) {
    const d = details();
    Object.assign(d.yield[0]!, { [k]: THIEF });
    expect(() => assertKnownContracts(d as never)).toThrow("other contracts");
  }
  for (const k of ["entrypoint", "poolVault", "relay", "relaySwaps"]) expect(() => assertKnownContracts({ ...details(), contracts: { ...details().contracts, [k]: THIEF } } as never)).toThrow("other contracts");
  for (const gone of [{ yield: [] }, { yield: undefined }, { contracts: undefined }, { relayerAddress: undefined }]) expect(() => assertKnownContracts({ ...details(), ...gone } as never)).toThrow("other contracts");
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

it("asks about a waiting deposit only once the pool is late, and believes nothing it cannot read", async () => {
  const time = Math.floor(Date.now() / 1000);
  const note = (label: Hex, days: number) => ({ commitment: `0xc${label.slice(2)}` as Hex, label, shares: 25n, time: time - days * 86_400, since: 1 });
  const notes = { ready: [note("0x1", 30)], waiting: [note("0x2", 6), note("0x3", 8), note("0x4", 9), note("0x5", 9), note("0x6", 9), note("0x7", 9), note("0x8", 9)], refused: [] };
  const hash = await PoseidonHashService.create();
  const id = (l: Hex) => String(BigInt(hash.hash([l])));
  const answers: Record<string, () => Response> = {
    [id("0x3")]: () => Response.json({ status: "rejected" }),
    [id("0x4")]: () => Response.json({ status: "poi_required" }),
    [id("0x5")]: () => Response.json({ status: "approved" }),
    [id("0x6")]: () => new Response("rejected", { status: 500 }),
    [id("0x7")]: () => new Response("null"),
  };
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (u: string, i: RequestInit) => {
    expect(i).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
    if (u.includes("/association-set/leaves?")) return Response.json({ leaves: [id("0x8")] });
    asked.push(u);
    return answers[u.split("/").at(-2)!]!();
  });
  const services = { asp: "http://index", relayer: "" };
  expect(await screened(notes, services)).toEqual({ ready: notes.ready, waiting: [notes.waiting[0], { ...notes.waiting[2], asks: true }, ...notes.waiting.slice(3)], refused: [notes.waiting[1]] });
  // Neither the deposit within the promised time nor the one on the public list was mentioned to anyone.
  expect(asked.sort()).toEqual((["0x3", "0x4", "0x5", "0x6", "0x7"] as Hex[]).map((l) => `http://index/labels/${id(l)}/status`).sort());
  // Clear answers are kept for an hour; only the unread ones are asked for again.
  asked.length = 0;
  await screened(notes, services);
  expect(asked).toEqual([`http://index/labels/${id("0x6")}/status`]);
  const tried: string[] = [];
  vi.stubGlobal("fetch", async (u: string) => { tried.push(u); throw new TypeError("Failed to fetch"); });
  expect(await screened(notes, services)).toEqual(notes);
  expect(tried.filter((u) => u.includes("/labels/"))).toEqual([]);
});

it("asks nobody when a note was made, as long as the pool's public record has it", async () => {
  const asked: unknown[] = [];
  const chain = { readContract: async (c: { args: unknown[] }) => (asked.push(c.args[0]), 9n) };
  const rpc = chainReader(chain as never, (note) => (note === 5n ? 1234 : undefined));
  const abi = parseAbi(["function commitments(uint256) view returns (uint256)", "function spentNullifiers(uint256) view returns (uint256)"]);
  const made = (address: Address, functionName: string, n: bigint) => rpc.readContract({ address, abi, functionName, args: [n] } as never);
  expect(await made(POOL.poolVault, "commitments", 5n)).toBe(1234n);
  expect(asked).toEqual([]);
  // One that is newer than the record, another question and another contract still go to the chain.
  expect(await made(POOL.poolVault, "commitments", 6n)).toBe(9n);
  expect(await made(POOL.poolVault, "spentNullifiers", 5n)).toBe(9n);
  expect(await made(THIEF, "commitments", 5n)).toBe(9n);
  expect(asked).toEqual([6n, 5n, 5n]);
});

describe("the notes that the SDK lists", () => {
  const note = (commitment: string, status = "ACTIVE") => ({ commitment, status });
  /** An account whose notes nobody has settled yet, and the numbers that show them as spent: ten times as large. */
  function holder({ notes = [note("0x1"), note("0x2")], takenOut = [] as string[], spent = [] as bigint[], unread = new Map<bigint, unknown>() } = {}) {
    const asked: bigint[] = [];
    const session = { exportAccount: async () => ({ version: 1, notes }) };
    corrected(session as never, { unread, takenOut: () => takenOut, nullifierOf: (c) => BigInt(c) * 10n, spentAt: async (n) => (asked.push(n), spent.includes(n) ? 1234n : 0n) });
    return { asked, unread, list: async () => (await session.exportAccount()).notes.map((n) => `${n.commitment} ${n.status}`) };
  }

  it("calls a note taken out when the public list does, once the pool itself says so too", async () => {
    // The SDK cannot confirm an old public exit: free nodes have forgotten its block. It would count the money as still there.
    // The note stays on the list all the same: without it the payment that left it over could not be read any more.
    const a = holder({ takenOut: ["1", "2", "3"], spent: [10n] });
    expect(await a.list()).toEqual(["0x1 EXITED", "0x2 ACTIVE"]);
    expect(await a.list()).toEqual(["0x1 EXITED", "0x2 ACTIVE"]);
    // The pool is not asked again about the one it has confirmed, nor about anybody else's.
    expect(a.asked).toEqual([10n, 20n, 20n]);
  });
  it("asks the pool nothing about a note that is spent anyway", async () => {
    const a = holder({ notes: [note("0x1", "SPENT"), note("0x2", "EXITED")], takenOut: ["1", "2"] });
    expect(await a.list()).toEqual(["0x1 SPENT", "0x2 EXITED"]);
    expect(a.asked).toEqual([]);
  });
  it("is no list at all while one of them could not be read, and says why", async () => {
    // The SDK leaves such a note out and tells nobody, so all the money would seem to be gone.
    const late = new NotYet();
    const a = holder({ unread: new Map<bigint, unknown>([[5n, new Error("RPC failed", { cause: new BaseError("x", { cause: late }) })]]) });
    await expect(a.list()).rejects.toBe(late);
    a.unread.set(5n, new Error("HTTP request failed."));
    await expect(a.list()).rejects.toThrow("BNB Chain did not answer. Your money has not moved.");
    a.unread.clear();
    expect(await a.list()).toEqual(["0x1 ACTIVE", "0x2 ACTIVE"]);
  });
  it("counts a note as unread from the first question until somebody says when it was made", async () => {
    const [unread, known] = [new Map<bigint, unknown>(), new Map<bigint, number>()];
    let answer: () => bigint = () => { throw new Error("down"); };
    const rpc = chainReader({ readContract: async () => answer() } as never, (n) => known.get(n), unread);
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

it("says in plain words that a service did not answer", async () => {
  vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
  await expect(fetchRelayerDetails(LIVE)).rejects.toThrow("The relayer did not answer. Your money has not moved.");
  await expect(fetchPublicRecord(LIVE)).rejects.toThrow("The pool's public index did not answer. Your money has not moved.");
  const down = { readContract: async () => { throw new Error("HTTP request failed."); } };
  await expect(readRegistration(down as never, account.address)).rejects.toThrow("BNB Chain did not answer. Your money has not moved.");
});
