/**
 * Signing for a nest, on a local chain without a fork. Every read passes through
 * the app's own RPC endpoint, so what that refuses fails here too.
 */
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { type Address, type Hex, createPublicClient, encodeFunctionData, erc20Abi, http, parseAbi, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bsc } from "viem/chains";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { LeafStore, NestFile } from "../src/core/backup.ts";
import { ASSETS, LIFI_DIAMOND, SGOV, USDT } from "../src/core/config.ts";
import { type Exit, type NestReader, type SignedOrder, StalePrice, courierOpen, orderTx, resend, settleOrder, submit, takeOut } from "../src/core/exit.ts";
import { LmsKey } from "../src/core/lms.ts";
import { factoryAbi, nestAddress, nestKey, orderDigest, signOrder, transferCall } from "../src/core/nest.ts";
import { type Client, deployFactory, deployTestContract, mined, startAnvil } from "./support/anvil.ts";

const bob: Address = "0x00000000000000000000000000000000000b0b01";
const one = parseEther("1");
const COURIER = "http://courier/";
const realFetch = globalThis.fetch;
let chain: Client;
let client: NestReader;
let factory: Address;
let snapshot: Hex;
/** What Ondo says one SGOVon holds, which moves its price. */
let sgovShares = one;
const stops: (() => void)[] = [];

/** The price feeds, which this chain does not have. */
async function feeds() {
  const { timestamp } = await chain.getBlock();
  const feed = (description: string, usd: bigint) => [description, 8, [1n, usd * 10n ** 8n, timestamp, timestamp, 1n]];
  return [timestamp, [sgovShares, false], ...feed("USDT / USD", 1n), ...feed("BTC / USD", 100_000n), ...feed("BNB / USD", 900n), ...feed("XAU / USD", 4_000n)].map((result) => ({ status: "success", result }));
}

beforeAll(async () => {
  const a = await startAnvil(8651, ["--base-fee", "0"]);
  chain = a.client;
  stops.push(a.stop);
  vi.stubEnv("BSC_RPC_URL", "http://127.0.0.1:8651");
  const rpc = await import("../server/rpc.ts");
  let visitor = 0;
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const r = await rpc.POST(new Request("http://x/", { method: "POST", body, headers: { "x-client-ip": String(visitor++) } }));
    res.writeHead(r.status).end(await r.text());
  });
  await new Promise<void>((r) => server.listen(8652, "127.0.0.1", r));
  stops.push(() => server.close());
  client = { ...createPublicClient({ chain: bsc, transport: http("http://127.0.0.1:8652", { retryCount: 0 }) }), multicall: feeds } as unknown as NestReader;

  factory = await deployFactory(chain);
  const { deployedBytecode } = JSON.parse(readFileSync("contracts/out/Mocks.sol/SilentToken.json", "utf8"));
  for (const address of [USDT, ...Object.values(ASSETS).map((x) => x.address)]) await chain.setCode({ address, bytecode: deployedBytecode.object });
  // A swap contract that pays out as much USDT as the call says.
  const swap = await deployTestContract(chain, "Mocks", "BadSwap", [USDT]);
  await chain.setCode({ address: LIFI_DIAMOND, bytecode: (await chain.getCode({ address: swap }))! });
  await mint(USDT, LIFI_DIAMOND, 100_000n * one);
  const purse = generatePrivateKey();
  await chain.setBalance({ address: privateKeyToAccount(purse).address, value: one });
  vi.stubEnv("COURIER_KEY", purse);
  vi.stubEnv("VITE_NEST_FACTORY", factory);
}, 40_000);
afterAll(() => stops.forEach((s) => s()));

let courier: typeof import("../server/courier.ts");
let asked: string[] = [];
beforeEach(async () => {
  snapshot = await chain.snapshot();
  sgovShares = one;
  asked = [];
  vi.resetModules();
  courier = await import("../server/courier.ts");
  vi.stubGlobal("fetch", async (u: string, i?: RequestInit) => {
    if (String(u) !== COURIER) return realFetch(u, i);
    asked.push(i?.method ?? "GET");
    return i?.method === "POST" ? courier.POST(new Request("http://x/", { method: "POST", body: i.body as string })) : Response.json({ open: true });
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await chain.revert({ id: snapshot });
});

const mint = async (token: Address, to: Address, amount: bigint) => mined(chain, await chain.writeContract({ address: token, abi: parseAbi(["function mint(address,uint256)"]), functionName: "mint", args: [to, amount] }));
const held = (token: Address, who: Address) => chain.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [who] });

const key = LmsKey.fromSeed(new Uint8Array(16).fill(1), new Uint8Array(32).fill(1));
const k = nestKey(key);
/** One device with the nest's file. */
function device() {
  const nest = nestAddress(factory, k);
  let used: number[] = [];
  const leaves: LeafStore = { get: () => used, set: (_, l) => void (used = l) };
  const saved: (SignedOrder | null)[] = [];
  const send = (exit: Exit, o: { alone?: boolean; client?: NestReader } = {}) => submit({ client, url: COURIER, file: { factory, nest, ...k } as NestFile, key, leaves, exit, save: (x) => void saved.push(x), ...o });
  return { nest, saved, send, used: () => used };
}
const plain = (nest: Address, amount = one): Exit => ({ nest, calls: [transferCall(SGOV, bob, amount)], gains: [{ token: SGOV, holder: bob, least: amount }], gas: 200_000n, arrives: [], costBps: null, quotedAt: Date.now() });
/** Sells one SGOVon, worth 100.475 USD, for `pays`. */
const sale = (nest: Address, pays = 100n * one, least = 100n * one): Exit => ({
  nest,
  calls: [transferCall(SGOV, LIFI_DIAMOND, one), { to: LIFI_DIAMOND, value: 0n, data: encodeFunctionData({ abi: parseAbi(["function swap(address,uint256)"]), functionName: "swap", args: [bob, pays] }) }],
  gains: [{ token: USDT, holder: bob, least }],
  gas: 400_000n,
  arrives: [],
  costBps: 50,
  quotedAt: Date.now(),
  swap: { give: { token: "sgov", amount: one }, least: { token: "usdt", amount: least } },
});
const stateOf = (r: unknown) => ({ ...(r as object), order: undefined });
const signedOf = (r: unknown) => (r as { order: SignedOrder }).order;

it("asked for USDT, it takes the USDT and the BNB and leaves every other token alone", async () => {
  // USDT, the four assets, BNB.
  const has = (...held: bigint[]) => ({ multicall: async () => held, call: async () => ({}) }) as unknown as NestReader;
  const nest = nestAddress(factory, k);
  for (const as of ["token", "usdt"] as const) {
    const e = await takeOut({ client: has(50n, 7n, 1n, 1n, 1n, 3n), nest, to: bob, asset: "usdt", as });
    expect(e.arrives.map((a) => [a.symbol, a.minimum])).toEqual([["USDT", 50n], ["BNB", 3n]]);
    expect(e.calls).toEqual([transferCall(USDT, bob, 50n), { to: bob, value: 3n, data: "0x" }]);
    expect([e.costBps, e.swap]).toEqual([null, undefined]);
  }
  await expect(takeOut({ client: has(0n, 7n, 1n, 1n, 1n, 0n), nest, to: bob, asset: "usdt", as: "token" })).rejects.toThrow("nothing of this");
});

it("signs no swap whose price is old or no longer fair, and uses no one-time key for it", async () => {
  const d = device();
  await mint(SGOV, d.nest, 2n * one);
  const old = { ...sale(d.nest), quotedAt: Date.now() - 91_000 };
  await expect(d.send(old)).rejects.toThrow(StalePrice);
  await expect(d.send(old, { alone: true })).rejects.toThrow("too old");
  // The clock was set back after the price came.
  await expect(d.send({ ...old, quotedAt: Date.now() + 5_000 })).rejects.toThrow(StalePrice);
  // The T-bill token is worth 5% more now than when the minimum was agreed.
  sgovShares = (one * 105n) / 100n;
  await expect(d.send(sale(d.nest))).rejects.toThrow(StalePrice);
  expect([d.saved, d.used()]).toEqual([[], []]);
  // A plain transfer has no price that could age.
  expect(await d.send({ ...plain(d.nest), quotedAt: 0 })).toMatchObject({ state: "done" });
  sgovShares = one;
  expect(await d.send(sale(d.nest))).toMatchObject({ state: "done" });
  expect([await held(SGOV, bob), await held(USDT, bob)]).toEqual([one, 100n * one]);
}, 30_000);

it("takes the time from the chain, so a wrong device clock changes nothing", async () => {
  const d = device();
  await mint(SGOV, d.nest, 2n * one);
  const real = Date.now;
  const { timestamp } = await chain.getBlock();
  const lasts = async (exit: () => Exit, alone: boolean) => {
    if (!alone) courier = { ...courier, POST: async () => Response.json({ error: "no", sent: false }, { status: 503 }) };
    return BigInt(signedOf(await d.send(exit(), { alone })).order.deadline) - timestamp;
  };
  for (const hours of [26, -26]) {
    vi.spyOn(Date, "now").mockImplementation(() => real() + hours * 3_600_000);
    expect(await lasts(() => plain(d.nest), true)).toBe(600n);
    // With a clock ahead, the price feeds look too old, and prices.ts refuses.
    if (hours > 0) continue;
    expect(await lasts(() => sale(d.nest), false)).toBe(180n);
    // Sent by hand it takes longer: another account has to be picked first.
    expect(await lasts(() => sale(d.nest), true)).toBe(600n);
  }
}, 30_000);

it("tries the calls before it signs, whether the vault is built or not", async () => {
  const d = device();
  await mint(SGOV, d.nest, 5n * one);
  // The market gives less than agreed.
  const moved = sale(d.nest, 99n * one);
  for (const built of [false, true]) {
    expect((await chain.getCode({ address: d.nest })) !== undefined).toBe(built);
    await expect(d.send(moved)).rejects.toThrow(StalePrice);
    await expect(d.send(moved, { alone: true })).rejects.toThrow("price has moved");
    await expect(d.send(plain(d.nest, 6n * one))).rejects.toThrow("would refuse this order");
    if (!built) await mined(chain, await chain.writeContract({ address: factory, abi: factoryAbi, functionName: "deploy", args: [k.id, k.root] }));
  }
  expect([d.saved, d.used()]).toEqual([[], []]);
  expect(asked).not.toContain("POST");
  expect(await d.send(sale(d.nest))).toMatchObject({ state: "done" });
}, 30_000);

it("signs for enough gas, so that even the least a stranger can send makes the calls succeed", async () => {
  const d = device();
  await mint(SGOV, d.nest, one);
  // Too little for the calls, though the swap service named it.
  const signed = signedOf(await d.send({ ...sale(d.nest), gas: 70_000n }, { alone: true }));
  expect(signed.order.gas).toBe("140000");
  const { to, data } = orderTx(signed);
  const gas = await chain.estimateGas({ to, data });
  const { status } = await mined(chain, await chain.sendTransaction({ to, data, gas }));
  expect([status, (await settleOrder({ client, order: signed })).state]).toEqual(["success", "done"]);
  await expect(device().send({ ...sale(d.nest), gas: 10_000n })).rejects.toThrow(StalePrice);
}, 30_000);

it("does not lock anybody in when the node cannot try the calls, and stops when it does not answer", async () => {
  const d = device();
  await mint(SGOV, d.nest, 2n * one);
  const with3 = (answer: (id: number) => Response) => {
    const before = globalThis.fetch;
    vi.stubGlobal("fetch", async (u: string, i?: RequestInit) => {
      const c = String(u).includes("8652") ? JSON.parse(i!.body as string) : null;
      return c?.params?.length === 3 ? answer(c.id) : before(u, i);
    });
    return () => vi.stubGlobal("fetch", before);
  };
  // One node knows no code of ours, one ignores it.
  for (const answer of [{ error: { code: -32602, message: "too many arguments" } }, { result: "0x" }]) {
    const back = with3((id) => Response.json({ jsonrpc: "2.0", id, ...answer }));
    expect(await d.send(plain(d.nest))).toMatchObject({ state: "done" });
    back();
  }
  let n = 0;
  with3((id) => (n++ === 0 ? Response.json({ jsonrpc: "2.0", id, result: `0x${k.id.slice(2)}${"0".repeat(32)}${k.root.slice(2)}` }) : new Response("busy", { status: 503 })));
  const first = d.used().length;
  await expect(d.send(plain(d.nest))).rejects.toThrow(/nothing was signed/);
  expect(d.used()).toHaveLength(first);
}, 30_000);

it("without our server it signs and saves, and any wallet can send the order", async () => {
  const d = device();
  await mint(SGOV, d.nest, one);
  vi.stubGlobal("fetch", async (u: string, i?: RequestInit) => (String(u) === COURIER ? Promise.reject(new TypeError("down")) : realFetch(u, i)));
  expect(await courierOpen(COURIER)).toBe(false);
  await expect(d.send(plain(d.nest))).rejects.toThrow("nothing was signed");
  expect(d.used()).toEqual([]);

  const r = await d.send(plain(d.nest), { alone: true });
  expect(r).toMatchObject({ state: "open", why: expect.stringContaining("nobody has sent it") });
  const signed = d.saved.at(-1)!;
  expect(signed).toEqual(signedOf(r));
  const { chainId, value, ...tx } = orderTx(JSON.parse(JSON.stringify(signed)));
  expect([chainId, value, tx.to]).toEqual([56, "0", factory]);
  await mined(chain, await chain.sendTransaction(tx));
  expect(await settleOrder({ client, order: signed })).toMatchObject({ state: "done" });
  expect(await held(SGOV, bob)).toBe(one);
}, 30_000);

it("only our server's clear word counts as refused", async () => {
  const d = device();
  await mint(SGOV, d.nest, one);
  const say = (r: () => Response | Promise<Response>) => vi.stubGlobal("fetch", async (u: string, i?: RequestInit) => (String(u) !== COURIER ? realFetch(u, i) : i?.method === "POST" ? r() : Response.json({ open: true })));
  say(() => Response.json({ error: "No money. Nothing was sent.", sent: false }, { status: 503 }));
  const r = await d.send(plain(d.nest));
  expect(stateOf(r)).toEqual({ state: "open", why: "No money. Nothing was sent.", refused: true, order: undefined });
  const order = signedOf(r);
  const again = (o = order) => resend({ client, url: COURIER, order: o, save: () => {} }).then(stateOf);
  // It may be out already.
  expect(await again({ ...order, txHash: `0x${"11".repeat(32)}` })).not.toHaveProperty("refused");
  say(() => Response.json({ error: "This signature was used before." }, { status: 422 }));
  expect(await again()).not.toHaveProperty("refused");
}, 30_000);

it("our server tells the app itself when it sent nothing, and never says to sign again", async () => {
  const d = device();
  await mint(SGOV, d.nest, one);
  const signed = signedOf(await d.send(plain(d.nest), { alone: true }));
  // The money is gone before the courier looks.
  const gone = signOrder(key, 7, d.nest, 56, { ...plain(d.nest), deadline: BigInt(signed.order.deadline) });
  await mined(chain, await chain.writeContract({ address: factory, abi: factoryAbi, functionName: "deployAndExecute", args: [k.id, k.root, { ...plain(d.nest), deadline: BigInt(signed.order.deadline) }, gone], gas: 5_000_000n }));
  await mint(USDT, d.nest, 2n * one);
  const r = await resend({ client, url: COURIER, order: signed, save: () => {} });
  expect(stateOf(r)).toMatchObject({ state: "open", why: expect.stringContaining("would fail"), refused: true });
  expect(readFileSync("server/courier.ts", "utf8")).not.toMatch(/sign (it )?again|sign a new|new price/i);
}, 30_000);

/** An order signed by hand, with a deadline the app would not choose. */
async function byHand(leaf: number, seconds: bigint, amount = one) {
  const nest = nestAddress(factory, k);
  const { number, timestamp } = await chain.getBlock();
  const { calls, gains, gas } = plain(nest, amount);
  const order = { calls, gains, gas, deadline: timestamp + seconds };
  const signed: SignedOrder = { factory, nest, ...k, leaf, since: String(number), sig: signOrder(key, leaf, nest, 56, order), order: JSON.parse(JSON.stringify(order, (_, x) => (typeof x === "bigint" ? String(x) : x))) };
  return { signed, digest: orderDigest(nest, 56, order) };
}
const later = async (blocks: number, interval: number) => chain.mine({ blocks, interval });

it("finds an order that landed long after it was signed, in steps the RPC endpoint allows", async () => {
  const d = device();
  await mint(SGOV, d.nest, one);
  const { signed } = await byHand(5, 20_000n);
  const { to, data } = orderTx(signed);
  const { logs } = await mined(chain, await chain.sendTransaction({ to, data }));
  const since = BigInt(signed.since);
  const start = BigInt(signed.order.deadline) - 20_000n;
  const read: [bigint, bigint][] = [];
  /** The same chain, with a block each second and the order's event moved to another block. */
  const far = (landed: bigint | null, head: bigint) =>
    ({
      ...client,
      getBlock: async (o?: { blockNumber?: bigint }) => ({ number: o?.blockNumber ?? since + head, timestamp: start + (o?.blockNumber ? o.blockNumber - since : head) }),
      getCode: async () => "0x01",
      readContract: async () => true,
      getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
        read.push([fromBlock - since, toBlock - since]);
        return landed !== null && since + landed >= fromBlock && since + landed <= toBlock ? logs : [];
      },
    }) as unknown as NestReader;
  expect(await settleOrder({ client: far(19_500n, 500_000n), order: signed })).toEqual({ state: "done", txHash: logs[0]!.transactionHash });
  expect(read).toEqual([[0n, 9_999n], [10_000n, 19_999n]]);
  read.length = 0;
  // Nothing after the deadline can be this order, so the search ends there.
  expect(await settleOrder({ client: far(null, 500_000n), order: signed })).toEqual({ state: "settled" });
  expect(read.at(-1)).toEqual([20_000n, 29_999n]);
  expect(await settleOrder({ client: far(null, 15_000n), order: signed })).toEqual({ state: "open" });
}, 60_000);

it("no order stays open for ever: its key was used for something else, or it ran out", async () => {
  const d = device();
  await mint(SGOV, d.nest, 2n * one);
  const [mine, other, unused] = [await byHand(5, 1_000n), await byHand(5, 1_000n, 5n), await byHand(6, 1_000n)];
  expect(mine.digest).not.toBe(other.digest);
  const { to, data } = orderTx(other.signed);
  await mined(chain, await chain.sendTransaction({ to, data }));
  expect((await settleOrder({ client, order: other.signed })).state).toBe("done");
  for (const s of [mine, unused]) expect(await settleOrder({ client, order: s.signed })).toEqual({ state: "open" });
  await later(1, 0);
  // At the deadline itself it is too early to be sure.
  await chain.setNextBlockTimestamp({ timestamp: BigInt(mine.signed.order.deadline) + 5n });
  await later(1, 0);
  expect(await settleOrder({ client, order: unused.signed })).toEqual({ state: "open" });
  await later(2, 20);
  expect(await settleOrder({ client, order: mine.signed })).toEqual({ state: "settled" });
  expect(await settleOrder({ client, order: unused.signed })).toEqual({ state: "expired" });
}, 60_000);

it("a second device with the same file never signs with a key the chain has seen", async () => {
  const [phone, laptop] = [device(), device()];
  await mint(SGOV, phone.nest, 2n * one);
  // Both draw the same key first. The laptop has to draw again.
  const draws = [77, 77, 78];
  const random = crypto.getRandomValues.bind(crypto);
  vi.spyOn(crypto, "getRandomValues").mockImplementation(((a: Uint32Array) => (a instanceof Uint32Array ? a.fill(draws.shift()!) : random(a))) as never);
  expect(await phone.send(plain(phone.nest))).toMatchObject({ state: "done" });
  expect(await laptop.send(plain(phone.nest, one / 2n))).toMatchObject({ state: "done" });
  expect([phone.used(), laptop.used(), draws]).toEqual([[77], [78], []]);
  expect(await held(SGOV, bob)).toBe((one * 3n) / 2n);
}, 30_000);
