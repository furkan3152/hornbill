/** The courier against a local chain without a fork. Mock tokens stand at the real addresses. */
import { type Server, createServer } from "node:http";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { type Address, type Hex, encodeFunctionData, erc20Abi, parseAbi, parseEther, parseEventLogs, parseGwei, parseTransaction } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ASSETS, LIFI_DIAMOND, SGOV, USDT } from "../src/core/config.ts";
import { LmsKey } from "../src/core/lms.ts";
import { BNB, type Call, type Gain, type Order, approveCall, factoryAbi, nestAbi, nestAddress, nestKey, signOrder, transferCall } from "../src/core/nest.ts";
import { type Client, deployFactory, mined, startAnvil } from "./support/anvil.ts";

const bob: Address = "0x00000000000000000000000000000000000b0b01";
const other: Address = "0x00000000000000000000000000000000000b0b02";
const purseKey = generatePrivateKey();
const purse = privateKeyToAccount(purseKey).address;
const keys = [1, 2, 3].map((n) => LmsKey.fromSeed(new Uint8Array(16).fill(n), new Uint8Array(32).fill(n)));
const one = parseEther("1");

let client: Client;
let stop: () => void;
let factory: Address;
let nests: Address[];
let snapshot: Hex;
let proxy: Server;
let courier: typeof import("../server/courier.ts");
let asked: any[] = [];
/** Set to drop the answer after the node has taken the transaction, as a cut connection does. */
let loseAnswer = false;
/** Set to name an old nonce, as a node behind the others does. */
let pendingNonce: string | null = null;
/** What the node says of a nest's balances a day ago: the same as now, nothing, or that it forgot. */
let dayAgo: "same" | "nothing" | "unknown" = "same";
/** Set to name another gas price. BNB Chain's usual one is 0.05 gwei. */
let gasPrice = "0x2faf080";

const balance = (token: Address, who: Address) => client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [who] });
const soon = (s = 1800) => BigInt(Math.floor(Date.now() / 1000) + s);
const receive = (token: Address, least: bigint, holder = bob): Gain => ({ token, holder, least });
const send = (amount = one, o: Partial<Order> = {}): Order => ({ calls: [transferCall(SGOV, bob, amount)], gains: [receive(SGOV, amount)], gas: 200_000n, deadline: soon(), ...o });
const json = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? String(x) : x));
const body = (o: Order, { leaf = 0, key = 0, ...more }: { leaf?: number; key?: number; [k: string]: unknown } = {}) => ({ factory, ...nestKey(keys[key]!), order: o, sig: signOrder(keys[key]!, leaf, nests[key]!, 56, o), ...more });
const raw = async (b: unknown, ip = "1.2.3.4") => {
  const r = await courier.POST(new Request("http://x/", { method: "POST", headers: { "x-client-ip": ip }, body: json(b) }));
  return { status: r.status, ...((await r.json()) as { hash?: Hex; error?: string; sent?: false }) };
};
const isOpen = async () => ((await (await courier.GET()).json()) as { open: boolean }).open;
const spent = async () => (await client.getTransactionCount({ address: purse })) - baseNonce;
const events = async (hash: Hex) => parseEventLogs({ abi: nestAbi, logs: (await mined(client, hash)).logs }).map((l) => l.eventName);
let baseNonce = 0;

beforeAll(async () => {
  ({ client, stop } = await startAnvil(8671, ["--base-fee", "0"]));
  factory = await deployFactory(client);
  nests = keys.map((k) => nestAddress(factory, nestKey(k)));
  const { deployedBytecode } = JSON.parse(readFileSync("contracts/out/Mocks.sol/SilentToken.json", "utf8"));
  const mint = parseAbi(["function mint(address,uint256)"]);
  for (const address of [USDT, ...Object.values(ASSETS).map((a) => a.address)]) await client.setCode({ address, bytecode: deployedBytecode.object });
  for (const nest of nests) await mined(client, await client.writeContract({ address: SGOV, abi: mint, functionName: "mint", args: [nest, 10n * one] }));
  await client.setBalance({ address: purse, value: parseEther("0.05") });
  baseNonce = await client.getTransactionCount({ address: purse });
  proxy = createServer(async (req, res) => {
    let text = "";
    for await (const c of req) text += c;
    const calls = [JSON.parse(text)].flat();
    asked.push(...calls);
    const r = await fetch("http://127.0.0.1:8671", { method: "POST", headers: { "content-type": "application/json" }, body: text.replace(/(?<=\},)"0x[0-9a-f]+"(?=\]\})/g, '"latest"') });
    const sends = calls.some((c) => c.method === "eth_sendRawTransaction");
    if (loseAnswer && sends) return void res.destroy();
    const out = (await r.json()) as any;
    const say = (method: string, result: string) => calls.filter((c) => c.method === method).forEach((c) => ([out].flat().find((x) => x.id === c.id).result = result));
    if (pendingNonce) say("eth_getTransactionCount", pendingNonce);
    say("eth_gasPrice", gasPrice);
    say("eth_blockNumber", "0x1000000");
    for (const c of calls.filter((c) => c.method === "eth_call" && /^0x/.test(c.params[1]))) {
      const a = [out].flat().find((x) => x.id === c.id);
      if (dayAgo === "nothing") a.result = `0x${"00".repeat(32)}`;
      if (dayAgo === "unknown") (delete a.result, (a.error = { code: -32000, message: "missing trie node" }));
    }
    res.end(JSON.stringify(out));
  });
  await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
}, 30_000);
afterAll(() => {
  proxy.close();
  stop();
});
beforeEach(async () => {
  if (snapshot) await client.revert({ id: snapshot });
  snapshot = await client.snapshot();
  asked = [];
  loseAnswer = false;
  pendingNonce = null;
  gasPrice = "0x2faf080";
  dayAgo = "same";
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.stubEnv("COURIER_KEY", purseKey);
  vi.stubEnv("VITE_NEST_FACTORY", factory);
  vi.stubEnv("BSC_RPC_URL", `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`);
  courier = await import("../server/courier.ts");
});

describe("serving", () => {
  it("builds the vault, moves the token and pays the gas", async () => {
    expect(await isOpen()).toBe(true);
    const { status, hash } = await raw(body(send()));
    expect(status).toBe(200);
    expect(await events(hash!)).toContain("Executed");
    expect(await balance(SGOV, bob)).toBe(one);
  });
  it("sends the largest order it takes with enough gas for the vault's own check, and never more than the cap", async () => {
    // The swap contract's place is taken by code that uses about 1.1 million gas.
    await client.setCode({ address: LIFI_DIAMOND, bytecode: "0x620abe005f2000" });
    const heavy = send(one, { gas: 2_500_000n, calls: [transferCall(SGOV, bob, one), { to: LIFI_DIAMOND, value: 0n, data: "0x12345678" }] });
    const { hash } = await raw(body(heavy));
    const [receipt, tx] = [await mined(client, hash!), await client.getTransaction({ hash: hash! })];
    console.log(`order.gas 2,500,000: limit ${tx.gas}, used ${receipt.gasUsed}`);
    expect(await events(hash!)).toContain("Executed");
    expect(tx.gas).toBeLessThanOrEqual(5_000_000n);
    // The least gas that works is well under what was given.
    const args = body(heavy, { leaf: 1 });
    const least = await client.estimateContractGas({ address: factory, abi: factoryAbi, functionName: "deployAndExecute", args: [args.id, args.root, args.order, args.sig] });
    expect(least).toBeLessThan(tx.gas);
    const { hash: small } = await raw(body(send(), { key: 1 }));
    console.log(`plain transfer with a new vault: used ${(await mined(client, small!)).gasUsed}`);
  });
  it("sends BNB and allows the swap contract", async () => {
    await client.setBalance({ address: nests[0]!, value: one });
    const order = send(one, { calls: [{ to: bob, value: 5n, data: "0x" }, approveCall(SGOV, LIFI_DIAMOND, 7n), transferCall(SGOV, bob, one)], gains: [receive(BNB, 5n), receive(SGOV, one)] });
    // The mock token knows no approve, so a real one is not needed to see that the shape passes.
    expect((await raw(body(order))).error).toMatch(/would fail on BNB Chain now/);
    expect(await events((await raw(body({ ...order, calls: [order.calls[0]!, order.calls[2]!] }, { leaf: 1 }))).hash!)).toContain("Executed");
    expect(await client.getBalance({ address: bob })).toBe(5n);
  });
});

describe("attacks on the purse", () => {
  /** Does nothing when the gas price is zero, as in a careless test, and burns all gas otherwise. */
  const TRAP = "0x3a15600657fe5b00";
  const trapped = (o: Partial<Order> = {}) => send(one, { calls: [transferCall(SGOV, bob, one), { to: LIFI_DIAMOND, value: 0n, data: "0x12345678" }], gas: 1_000_000n, ...o });

  it("a target that only fails for real is found out before anything is sent", async () => {
    await client.setCode({ address: LIFI_DIAMOND, bytecode: TRAP });
    const b = body(trapped());
    const { result } = await client.simulateContract({ account: "0x00000000000000000000000000000000000000aa", address: factory, abi: factoryAbi, functionName: "deployAndExecute", args: [b.id, b.root, b.order, b.sig], gasPrice: 0n });
    expect(result).toBe(true);
    const balanceBefore = await client.getBalance({ address: purse });
    for (let i = 0; i < 5; i++) expect(await raw(b, `10.0.0.${i}`)).toMatchObject({ status: 422, error: expect.stringMatching(/Nothing was sent and nothing moved/), sent: false });
    expect([await spent(), await client.getBalance({ address: purse })]).toEqual([0, balanceBefore]);
  });
  it("one signature is paid for once, however often and from wherever it comes", async () => {
    const b = body(send());
    const all = await Promise.all(Array.from({ length: 6 }, (_, i) => raw(b, `10.0.0.${i}`)));
    all.push(await raw(b));
    expect(new Set(all.map((r) => r.hash)).size).toBe(1);
    expect(all[0]!.hash).toBeDefined();
    expect(await spent()).toBe(1);
  });
  it("a signature that already ran is not paid for again after a restart", async () => {
    const b = body(send());
    await mined(client, (await raw(b)).hash!);
    vi.resetModules();
    courier = await import("../server/courier.ts");
    expect(await raw(b)).toMatchObject({ status: 422, error: expect.stringMatching(/used before/) });
    expect((await raw(b)).sent).toBeUndefined();
    expect(await spent()).toBe(1);
  });
  it("a vault gets 6 an hour, from any number of addresses", async () => {
    const got = [];
    for (let leaf = 0; leaf < 8; leaf++) got.push((await raw(body(send(10n ** 15n, { deadline: soon(1800 + leaf) }), { leaf }), `10.0.${leaf}.1`)).status);
    expect(got).toEqual([200, 200, 200, 200, 200, 200, 429, 429]);
    expect((await raw(body(send(), { key: 1 }))).status).toBe(200);
  }, 20_000);
  it("a visitor gets 12 an hour, and junk or a false signature does not use them up", async () => {
    const good = send(10n ** 15n);
    for (let i = 0; i < 30; i++) expect((await raw({})).status).toBe(400);
    for (let i = 0; i < 15; i++) expect((await raw({ ...body(good), order: { ...good, gas: 1n } })).status).toBe(400);
    expect(asked).toEqual([]);
    const got = [];
    for (let i = 0; i < 14; i++) got.push((await raw(body(send(100n * one), { leaf: i }))).status);
    expect(got.filter((s) => s === 422)).toHaveLength(12);
    expect(got.slice(12)).toEqual([429, 429]);
  }, 20_000);
  const NO_MONEY = { status: 503, error: expect.stringMatching(/gas money for today/), sent: false };
  it("spends half of the day's money on anyone, counts what receipts say, and keeps the rest for savings that have lain in a vault for a day", async () => {
    await client.setBalance({ address: purse, value: one });
    // 20 times the usual price, so the day's 0.01 BNB is soon used up.
    const price = parseGwei("1");
    gasPrice = `0x${price.toString(16)}`;
    const paid = async () => one - (await client.getBalance({ address: purse }));
    let n = 0;
    /** Up to 6 orders of one nest, until one is refused. */
    const rush = async (key: number) => {
      const got = [];
      for (let leaf = 0; leaf < 6; leaf++) {
        const r = await raw(body(send(10n ** 15n, { deadline: soon(1800 + leaf) }), { leaf, key }), `10.0.0.${n++}`);
        got.push(r);
        if (!r.hash) break;
        await mined(client, r.hash);
      }
      return got;
    };
    dayAgo = "nothing";
    const anyone = [...(await rush(0)), ...(await rush(1))];
    expect(anyone.at(-1)).toMatchObject(NO_MONEY);
    const { gas } = await client.getTransaction({ hash: anyone[0]!.hash! });
    const half = parseEther("0.005");
    console.log(`anyone's half paid for ${anyone.length - 1} orders`);
    expect(await paid()).toBeLessThanOrEqual(half);
    // Counted by its limit, an order would cost a third more, and the money would seem gone earlier.
    expect(await paid()).toBeGreaterThan(half - gas * price);

    // The reserve still serves, so the courier is open.
    expect(await isOpen()).toBe(true);
    dayAgo = "same";
    const saver = await rush(2);
    expect(saver.map((r) => r.status)).toEqual([200, 200, 200, 200, 503]);
    expect(saver.at(-1)).toMatchObject(NO_MONEY);
    // A node that forgot yesterday does not shut savers out.
    dayAgo = "unknown";
    expect((await raw(body(send(10n ** 15n, { deadline: soon(1700) }), { leaf: 20, key: 1 }), "10.0.1.1")).status).toBe(200);
    expect(await paid()).toBeLessThan(parseEther("0.01"));
  }, 40_000);
  it("is closed when the day cannot pay for one more order", async () => {
    await client.setBalance({ address: purse, value: one });
    gasPrice = `0x${parseGwei("9").toString(16)}`;
    expect(await isOpen()).toBe(false);
  });
  it("refuses an order that asks for far more gas than its calls use", async () => {
    expect(await raw(body(send(one, { gas: 2_500_000n })))).toMatchObject({ status: 400, error: expect.stringMatching(/far more gas than it needs/), sent: false });
    expect(await spent()).toBe(0);
  });
  it("does not serve dust, and small balances of several tokens count together", async () => {
    const dusty = LmsKey.fromSeed(new Uint8Array(16).fill(9), new Uint8Array(32).fill(9));
    const nest = nestAddress(factory, nestKey(dusty));
    const mint = async (token: Address, n: bigint) => mined(client, await client.writeContract({ address: token, abi: parseAbi(["function mint(address,uint256)"]), functionName: "mint", args: [nest, n] }));
    const b = async (leaf: number) => {
      const o = send(10n ** 15n);
      return { factory, ...nestKey(dusty), order: o, sig: signOrder(dusty, leaf, nest, 56, o) };
    };
    await mint(SGOV, 5n * 10n ** 15n);
    expect(await raw(await b(0))).toMatchObject({ status: 400, error: expect.stringMatching(/too little/) });
    await mint(ASSETS.xaut.address, 160n);
    expect((await raw(await b(1))).status).toBe(200);
  });
});

describe("what it refuses to look at", () => {
  it("calls and orders the app never makes", async () => {
    const good = send();
    const no: [string, Partial<Order>][] = [
      ["another token", { calls: [transferCall(bob, bob, 1n)] }],
      ["any contract", { calls: [{ to: other, value: 0n, data: "0x12345678" }] }],
      ["BNB with data", { calls: [{ to: other, value: 1n, data: "0x12" }] }],
      ["nothing at all", { calls: [{ to: other, value: 0n, data: "0x" }] }],
      ["BNB to the swap", { calls: [{ to: LIFI_DIAMOND, value: 1n, data: "0x12345678" }] }],
      ["an allowance for someone else", { calls: [approveCall(SGOV, bob, 1n)] }],
      ["transferFrom", { calls: [{ to: SGOV, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: "transferFrom", args: [bob, other, 1n] }) }] }],
      ["bytes after a transfer", { calls: [{ ...transferCall(SGOV, bob, 1n), data: `${transferCall(SGOV, bob, 1n).data}00` }] }],
      ["9 calls", { calls: Array.from({ length: 9 }, (): Call => transferCall(SGOV, bob, 1n)) }],
      ["7 gains", { gains: Array.from({ length: 7 }, () => receive(SGOV, 1n)) }],
      ["no gain", { gains: [] }],
      ["a gain of zero", { gains: [receive(SGOV, 0n)] }],
      ["a gain read from a strange contract", { gains: [receive(SGOV, 1n), receive(other, 0n)] }],
      ["too much gas", { gas: 2_500_001n }],
    ];
    for (const [what, o] of no) expect([what, (await raw(body({ ...good, ...o }))).status]).toEqual([what, 400]);
    expect((await raw(body(good, { factory: other }))).error).toMatch(/does not know this kind of vault/);
    for (const bad of [{ id: "0x" }, { root: 5 }, { sig: "0x00" }, { order: null }, { order: { ...good, gas: 200000 } }, { order: { ...good, gas: "0x10" } }, { order: { ...good, deadline: "-1" } }, { order: { ...good, calls: [null] } }]) expect((await raw(body(good, bad))).status).toBe(400);
    expect(asked).toEqual([]);
  }, 20_000);
  it("orders that last over an hour or are about to end", async () => {
    expect(await raw(body(send(one, { deadline: soon(3700) })))).toMatchObject({ status: 400, error: expect.stringMatching(/more than an hour/) });
    expect(await raw(body(send(one, { deadline: soon(5) }), { leaf: 1 }))).toMatchObject({ status: 422, error: expect.stringMatching(/expired/) });
    expect(await spent()).toBe(0);
  });
  it("an order whose minimum would not arrive", async () => {
    expect(await raw(body(send(one, { gains: [receive(SGOV, one + 1n)] })))).toMatchObject({ status: 422, error: expect.stringMatching(/would fail.*Nothing was sent and nothing moved/) });
    expect(await spent()).toBe(0);
  });
});

describe("trouble on the way", () => {
  it("three vaults at the same moment all get served", async () => {
    const all = await Promise.all(keys.map(async (_, key) => raw(body(send(), { key }))));
    expect(all.map((r) => r.status)).toEqual([200, 200, 200]);
    for (const r of all) expect(await events(r.hash!)).toContain("Executed");
  });
  it("a node that names an old nonce does not stop the next order", async () => {
    await mined(client, (await raw(body(send(), { key: 0 }))).hash!);
    vi.resetModules();
    courier = await import("../server/courier.ts");
    pendingNonce = `0x${baseNonce.toString(16)}`;
    const r = await raw(body(send(), { key: 1 }));
    expect(await events(r.hash!)).toContain("Executed");
  });
  it("an answer lost after sending still gives the hash, and the next order goes through", async () => {
    loseAnswer = true;
    const r = await raw(body(send()));
    loseAnswer = false;
    expect(r.status).toBe(200);
    expect(await events(r.hash!)).toContain("Executed");
    expect((await raw(body(send(), { key: 1 }))).status).toBe(200);
    const taken = asked.filter((c) => c.method === "eth_sendRawTransaction").map((c) => parseTransaction(c.params[0]).nonce! - baseNonce);
    expect(new Set(taken)).toEqual(new Set([0, 1]));
  });
  it("an empty purse says so", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await client.setBalance({ address: purse, value: 1000n });
    expect(await isOpen()).toBe(false);
    expect(await raw(body(send()))).toMatchObject({ status: 503, error: expect.stringMatching(/run out of BNB for gas. Nothing was sent/) });
    expect(console.warn).toHaveBeenCalledTimes(1);
  });
  it("a silent node is not blamed on the order", async () => {
    vi.stubEnv("BSC_RPC_URL", "http://127.0.0.1:1/secret-node-key");
    expect(await isOpen()).toBe(false);
    const r = await raw(body(send()));
    expect(r).toMatchObject({ status: 502, error: expect.stringMatching(/did not answer.*Nothing was sent/) });
    expect(r.error).not.toContain("secret");
  });
});
