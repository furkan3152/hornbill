/** Money going into the pool and back out in public: everything that must be refused, with no chain and no service. */
import { PoseidonHashService } from "@0xbow/privacy-pools-v2-sdk";
import { type Address, type Hex, encodeAbiParameters, encodeEventTopics, encodeFunctionData, erc20Abi, maxUint256, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount, setSignEntropy } from "viem/accounts";
import { afterEach, expect, it, vi } from "vitest";
import { POOL, PP_USDT, PP_USDT_ROUTER, PP_USDT_ZAP, RELAYER_ADDRESS, USDT } from "../src/core/config.ts";
import { type TxRequest, poolNotes, screened, shieldCost, sharesToUsdt } from "../src/core/flows.ts";
import { type Registration, assertKnownContracts, expectCall, fetchRelayerDetails, openKeys, readRegistration } from "../src/core/pool.ts";
import { LIVE, fetchPublicRecord } from "../src/core/record.ts";

const THIEF: Address = "0x00000000000000000000000000000000000000Bd";
const HASH = `0x${"ab".repeat(32)}` as Hex;
const account = privateKeyToAccount(generatePrivateKey());
const sign = (p: object) => account.signTypedData(p as never);
afterEach(() => {
  setSignEntropy(`0x${"00".repeat(32)}`); // The same nonce for the same message again.
  vi.unstubAllGlobals();
});

it("asks a new account to sign twice and gives the same keys again", async () => {
  let asked = 0;
  const counted = (p: object) => (asked++, sign(p));
  const keys = await openKeys(account.address, counted, { registered: null });
  expect(asked).toBe(2);
  expect(await openKeys(account.address, sign, { registered: null })).toEqual(keys);
});

it("refuses a wallet that signs differently each time", async () => {
  setSignEntropy(true);
  await expect(openKeys(account.address, sign, { registered: null })).rejects.toThrow("differently each time");
});

it("refuses contract wallets and signatures of another account", async () => {
  const other = privateKeyToAccount(generatePrivateKey());
  for (const s of [(p: object) => other.signTypedData(p as never), async () => `0x${"11".repeat(300)}` as Hex, async () => "0x" as Hex]) {
    await expect(openKeys(account.address, s, { registered: null })).rejects.toThrow("does not belong to its address");
  }
});

it("refuses keys other than the ones the account is registered with", async () => {
  const wrong: Registration = { nullifyingKeyHash: 5n, viewingKey: 0n };
  await expect(openKeys(account.address, sign, { registered: wrong })).rejects.toThrow("other keys");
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

const priced = (usdtFor25: bigint, quote: bigint) => shieldCost({ chain: { readContract: async () => usdtFor25 }, session: { yieldFor: () => ({ router: { quote: async () => ({ underlyingNeeded: quote }) } }) } } as never, 25);
it("pays no more for a share than the share itself says", async () => {
  const fair = parseEther("25.158");
  expect(await priced(fair, fair + 3n)).toBe(fair + fair / 10_000n);
  await expect(priced(fair, fair + fair / 1000n)).rejects.toThrow("more USDT than its shares are worth");
  for (const p of [parseEther("24.9"), parseEther("31.3"), parseEther("250"), 0n]) await expect(priced(p, p)).rejects.toThrow("looks wrong");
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

it("sends nothing when the wallet has moved to another network or account", async () => {
  vi.stubGlobal("location", { origin: "http://hornbill.test" });
  vi.stubGlobal("fetch", async (_: string, i: { body: string }) => Response.json({ jsonrpc: "2.0", id: JSON.parse(i.body).id, result: "0x5208" }));
  const { connect, sender } = await import("../src/wallet.ts");
  const asked: string[] = [];
  const provider = (chainId: string, on: Address) => ({ request: async ({ method }: { method: string }) => (asked.push(method), method === "eth_chainId" ? chainId : method.endsWith("ccounts") ? [on] : null) });
  const tx = { to: USDT, data: "0x" };
  await expect(sender(provider("0x1", account.address), account.address)(tx)).rejects.toThrow("another network");
  await expect(sender(provider("0x38", THIEF), account.address)(tx)).rejects.toThrow("another account");
  await expect(connect({ name: "", provider: provider("0x1", account.address) })).rejects.toThrow("another network");
  expect(asked).not.toContain("eth_sendTransaction");
});

const inPool = (o: object) => ({ commitment: HASH, label: "0x5", tokenId: PP_USDT, value: "0x19", status: "PENDING", createdAtBlock: "0x1", ...o });
it("leaves out empty notes", async () => {
  const session = { exportAccount: async () => ({ notes: [inPool({}), inPool({ value: "0x0", status: "ACTIVE" }), inPool({ status: "ACTIVE" }), inPool({ status: "ACTIVE", tokenId: USDT })] }) };
  expect(await poolNotes(session as never)).toEqual({ ready: [{ commitment: HASH, label: "0x5", shares: 25n, time: 1 }], waiting: [{ commitment: HASH, label: "0x5", shares: 25n, time: 1 }], refused: [] });
});

it("asks about a waiting deposit only once the pool is late, and believes nothing it cannot read", async () => {
  const time = Math.floor(Date.now() / 1000);
  const note = (label: Hex, days: number) => ({ commitment: `0xc${label.slice(2)}` as Hex, label, shares: 25n, time: time - days * 86_400 });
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

it("says in plain words that a service did not answer", async () => {
  vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
  await expect(fetchRelayerDetails(LIVE)).rejects.toThrow("The relayer did not answer. Your money has not moved.");
  await expect(fetchPublicRecord(LIVE)).rejects.toThrow("The pool's public index did not answer. Your money has not moved.");
  const down = { readContract: async () => { throw new Error("HTTP request failed."); } };
  await expect(readRegistration(down as never, account.address)).rejects.toThrow("BNB Chain did not answer. Your money has not moved.");
});
