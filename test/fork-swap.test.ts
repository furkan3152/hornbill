/**
 * Everything that can happen to a nest's money after it has landed, on a fork of
 * BNB Chain with live LI.FI routes, the real tokens and the app's own courier.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { type Address, type Hex, decodeFunctionData, encodeFunctionData, erc20Abi, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import type { LeafStore, NestFile } from "../src/core/backup.ts";
import { ASSETS, ASSET_IDS, type AssetId, LIFI_DIAMOND, USDT } from "../src/core/config.ts";
import { type Exit, type NestReader, type SignedOrder, StalePrice, assertNest, nestBalances, orderTx, resend, settleOrder, submit, swapInNest, takeOut } from "../src/core/exit.ts";
import { decodeSwap, quoteSwap, swapAbi } from "../src/core/lifi.ts";
import { LmsKey } from "../src/core/lms.ts";
import { nestAddress, nestKey } from "../src/core/nest.ts";
import { type Client, deployFactory, mined, startAnvil } from "./support/anvil.ts";
import { upstream } from "./support/upstream.ts";

/** A large USDT holder (an exchange), impersonated on the fork only. */
const WHALE: Address = "0xF977814e90dA44bFA03b6295A0616a897441aceC";
/** Live routes of "nordstern", "paraswap" and "sushiswap" work on the real chain but fail on a fork after a minute or so, because its prices stand still. */
const realFetch = globalThis.fetch;
const fetchForFork = (u: string, i?: RequestInit) => realFetch(String(u).startsWith("https://li.quest") ? String(u).replace("bitget", "bitget%2Cnordstern%2Cparaswap%2Csushiswap") : u, i);
const someone = () => privateKeyToAccount(generatePrivateKey()).address;
const THIEF = someone();
let client: Client;
let factory: Address;
let url: string;
/** Drops the courier's answer after it has done its work. */
let loseAnswer = false;
const stops: (() => void)[] = [];

/** No answer means that the line is cut. */
async function serve(stops: (() => void)[], answer: (method: string, body: string) => Promise<Response | null>) {
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const r = await answer(req.method!, body);
    if (r) res.writeHead(r.status).end(await r.text());
    else res.destroy();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  stops.push(() => server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeAll(async () => {
  vi.stubGlobal("fetch", fetchForFork);
  const up = await upstream(8665);
  const a = await startAnvil(8666, ["--fork-url", up.url, "--no-rate-limit", "--base-fee", "0", "--gas-price", "50000000"]);
  client = a.client;
  factory = await deployFactory(client);
  const purse = generatePrivateKey();
  await client.setBalance({ address: privateKeyToAccount(purse).address, value: parseEther("1") });
  Object.assign(process.env, { VITE_NEST_FACTORY: factory, BSC_RPC_URL: await serve(stops, async (_, body) => {
    // Anvil suggests 20 times the usual price, which would use up the courier's day.
    const text = await (await fetchForFork("http://127.0.0.1:8666", { method: "POST", headers: { "content-type": "application/json" }, body })).text();
    if (!body.includes("eth_gasPrice")) return new Response(text);
    const ids = [JSON.parse(body)].flat().filter((c) => c.method === "eth_gasPrice").map((c) => c.id);
    const fix = (a: any) => (ids.includes(a.id) ? { ...a, result: "0x2faf080" } : a);
    const all = JSON.parse(text);
    return Response.json(Array.isArray(all) ? all.map(fix) : fix(all));
  }), COURIER_KEY: purse });
  const courier = await import("../server/courier.ts");
  let visitor = 0;
  url = await serve(stops, async (method, body) => {
    const r = method === "GET" ? await courier.GET() : await courier.POST(new Request("http://x/", { method: "POST", body, headers: { "x-client-ip": String(visitor++) } }));
    return loseAnswer && method === "POST" ? null : r;
  });
  stops.push(a.stop, up.stop);
  await client.impersonateAccount({ address: WHALE });
  await client.setBalance({ address: WHALE, value: parseEther("10") });
}, 60_000);
afterAll(() => stops.forEach((s) => s()));
afterEach(() => {
  loseAnswer = false;
  vi.stubGlobal("fetch", fetchForFork);
});

const held = (token: Address, who: Address) => client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [who] });
const allowance = (token: Address, owner: Address) => client.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, LIFI_DIAMOND] });
const done = async (hash: Hex) => expect((await mined(client, hash)).status).toBe("success");
const give = async (token: Address, to: Address, amount: bigint) => done(await client.writeContract({ account: WHALE, address: token, abi: erc20Abi, functionName: "transfer", args: [to, amount] }));

/** Buys an asset on the fork the way a purchase delivers it. A live route may not fit the older fork, so a few are tried. */
async function buyFor(to: Address, asset: AssetId, usdt: bigint) {
  await done(await client.writeContract({ account: WHALE, address: USDT, abi: erc20Abi, functionName: "approve", args: [LIFI_DIAMOND, usdt] }));
  for (let i = 0; i < 4; i++) {
    const swap = await quoteSwap({ from: USDT, into: ASSETS[asset].address, amount: usdt, holder: WHALE, receiver: to });
    if ((await mined(client, await client.sendTransaction({ account: WHALE, to: LIFI_DIAMOND, data: swap.data, gas: 3_000_000n }))).status === "success") return;
  }
  throw new Error(`No live route for ${asset} works on this fork`);
}
function newNest() {
  const key = LmsKey.fromSeed(crypto.getRandomValues(new Uint8Array(16)), crypto.getRandomValues(new Uint8Array(32)));
  const k = nestKey(key);
  const file = { factory, nest: nestAddress(factory, k), ...k } as NestFile;
  let used: number[] = [];
  const leaves: LeafStore = { get: () => used, set: (_, l) => void (used = l) };
  const saved: (SignedOrder | null)[] = [];
  return { file, nest: file.nest, saved, send: (exit: Exit, reader: NestReader = client) => submit({ client: reader, url, file, key, leaves, exit, save: (o) => void saved.push(o) }) };
}
type Nest = ReturnType<typeof newNest>;
async function sendDone(n: Nest, exit: Exit) {
  const r = await n.send(exit);
  expect(r, JSON.stringify({ ...r, order: undefined })).toMatchObject({ state: "done" });
  expect(n.saved.at(-1)).toBeNull();
  const { gasUsed } = await mined(client, (r as { txHash: Hex }).txHash);
  return gasUsed;
}

it.each(ASSET_IDS)("takes %s out as USDT and as itself, with the loose USDT and BNB", async (asset) => {
  const { address: token, symbol } = ASSETS[asset];
  const [sold, moved] = [newNest(), newNest()];
  await assertNest(client, sold.file);
  const had = await held(token, WHALE);
  await buyFor(WHALE, asset, parseEther("40"));
  const half = ((await held(token, WHALE)) - had) / 2n;
  for (const { nest } of [sold, moved]) {
    await give(token, nest, half);
    await give(USDT, nest, parseEther("0.075"));
    await client.setBalance({ address: nest, value: 30_000_000_000_000n });
  }

  const [a, b] = [someone(), someone()];
  const sale = await takeOut({ client, nest: sold.nest, to: a, asset, as: "usdt" });
  expect(sale.arrives.map((x) => x.symbol)).toEqual(["USDT", "BNB"]);
  const gasSale = await sendDone(sold, sale);
  expect(await held(USDT, a)).toBeGreaterThanOrEqual(sale.arrives[0]!.minimum);
  expect(await client.getBalance({ address: a })).toBe(30_000_000_000_000n);

  const move = await takeOut({ client, nest: moved.nest, to: b, asset, as: "token" });
  expect(move).toMatchObject({ costBps: null, arrives: [{ symbol, minimum: half }, { symbol: "USDT" }, { symbol: "BNB" }] });
  const gasMove = await sendDone(moved, move);
  expect([await held(token, b), await held(USDT, b)]).toEqual([half, parseEther("0.075")]);

  for (const { nest } of [sold, moved]) {
    const { asset: left, usdt, bnb } = await nestBalances(client, nest);
    // LI.FI may hand back what its own rounding left over.
    expect(left[asset]).toBeLessThanOrEqual(nest === sold.nest ? 10n : 0n);
    expect([usdt, bnb]).toEqual([0n, 0n]);
    expect(await allowance(token, nest)).toBe(0n);
  }
  console.log(`${symbol}: sale costs at most ${sale.costBps} bps, signed ${sale.gas} gas, used ${gasSale}; move signed ${move.gas}, used ${gasMove}`);
}, 90_000);

it("changes one asset into another and USDT into an asset, inside the vault", async () => {
  const n = newNest();
  await give(USDT, n.nest, parseEther("60"));
  const first = await swapInNest({ client, nest: n.nest, from: "usdt", into: "sgov", amount: parseEther("40") });
  await sendDone(n, first);
  let has = await nestBalances(client, n.nest);
  expect(has.asset.sgov).toBeGreaterThanOrEqual(first.arrives[0]!.minimum);
  expect(has.usdt).toBe(parseEther("20"));

  const part = has.asset.sgov / 2n;
  const kept = has.asset.sgov - part;
  const second = await swapInNest({ client, nest: n.nest, from: "sgov", into: "btcb", amount: part });
  await sendDone(n, second);
  has = await nestBalances(client, n.nest);
  expect(has.asset.sgov - kept).toBeLessThanOrEqual(10n);
  expect(has.usdt).toBe(parseEther("20"));
  expect(has.asset.btcb).toBeGreaterThanOrEqual(second.arrives[0]!.minimum);
  expect(await allowance(ASSETS.sgov.address, n.nest)).toBe(0n);
  await expect(swapInNest({ client, nest: n.nest, from: "sgov", into: "btcb", amount: kept + 100n })).rejects.toThrow("does not hold");
}, 90_000);

it("signs nothing when LI.FI names a thief, half the amount, no real minimum or an unknown call", async () => {
  const n = newNest();
  await buyFor(n.nest, "btcb", parseEther("40"));
  const to = someone();
  const forge = (change: (args: any[]) => void) =>
    vi.stubGlobal("fetch", async (u: string, i?: RequestInit) => {
      const r = await fetchForFork(u, i);
      if (!String(u).startsWith("https://li.quest")) return r;
      const q = (await r.json()) as any;
      const call = decodeFunctionData({ abi: swapAbi, data: q.transactionRequest.data });
      const args = structuredClone(call.args) as unknown as any[];
      change(args);
      if (args[4] === 1n) q.estimate.toAmountMin = "1";
      q.transactionRequest.data = args[3] ? encodeFunctionData({ abi: swapAbi, functionName: call.functionName, args: args as never }) : `0x4630a0d8${q.transactionRequest.data.slice(10)}`;
      return Response.json(q);
    });
  const out = () => takeOut({ client, nest: n.nest, to, asset: "btcb", as: "usdt" });
  forge((a) => (a[3] = THIEF));
  await expect(out()).rejects.toThrow("another receiver");
  forge((a) => [a[5]].flat().forEach((s) => (s.fromAmount /= 2n)));
  await expect(out()).rejects.toThrow("another amount");
  forge((a) => (a[4] = 1n));
  await expect(out()).rejects.toThrow("too loose");
  forge((a) => (a[3] = null));
  await expect(out()).rejects.toThrow("does not know");
  expect(n.saved).toEqual([]);
}, 60_000);

it("the vault itself stops a swap that pays someone else, and says so", async () => {
  const n = newNest();
  await buyFor(n.nest, "wbnb", parseEther("40"));
  const before = await held(ASSETS.wbnb.address, n.nest);
  const to = someone();
  const exit = await takeOut({ client, nest: n.nest, to, asset: "wbnb", as: "usdt" });
  // As if every check in the app had been fooled: the signed call pays the thief.
  const stolen = await quoteSwap({ from: ASSETS.wbnb.address, into: USDT, amount: before, holder: n.nest, receiver: THIEF });
  expect(decodeSwap(stolen.data, { from: ASSETS.wbnb.address, into: USDT, receiver: THIEF }).amount).toBe(before);
  const forged = { ...exit, calls: exit.calls.map((c) => (c.to === LIFI_DIAMOND ? { ...c, data: stolen.data } : c)) };
  // The app tries the calls first and signs nothing.
  await expect(n.send(forged)).rejects.toThrow(StalePrice);
  expect(n.saved).toEqual([]);

  // As if the node could not try them: the courier does, and does not send it, so the leaf is still unused.
  const r = await n.send(forged, { ...client, call: async () => ({ data: undefined }) } as unknown as NestReader);
  expect(r).toMatchObject({ state: "open", why: expect.stringContaining("would fail"), refused: true });
  const { order } = r as { order: SignedOrder };
  expect(await settleOrder({ client, order })).toEqual({ state: "open" });

  // Someone sends it anyway.
  const { to: at, data } = orderTx(order);
  await done(await client.sendTransaction({ to: at, data, gas: 6_000_000n }));
  expect(await settleOrder({ client, order })).toMatchObject({ state: "failed" });
  expect([await held(ASSETS.wbnb.address, n.nest), await held(USDT, THIEF)]).toEqual([before, 0n]);
}, 60_000);

it("a lost answer from our server is looked up on the chain, and sending again moves nothing twice", async () => {
  const n = newNest();
  await give(USDT, n.nest, parseEther("5"));
  const to = someone();
  const exit = await takeOut({ client, nest: n.nest, to, asset: "usdt", as: "token" });
  loseAnswer = true;
  expect(await n.send(exit)).toMatchObject({ state: "done" });
  const signed = n.saved[0]!;
  expect(signed.txHash).toBeUndefined();
  expect(await held(USDT, to)).toBe(parseEther("5"));

  loseAnswer = false;
  await give(USDT, n.nest, parseEther("5"));
  expect(await resend({ client, url, order: JSON.parse(JSON.stringify(signed)), save: () => {} })).toMatchObject({ state: "done" });
  expect([await held(USDT, to), await held(USDT, n.nest)]).toEqual([parseEther("5"), parseEther("5")]);
}, 60_000);

it("leaves the BNB behind for a receiver that refuses it, and knows when an order can no longer run", async () => {
  const n = newNest();
  await give(USDT, n.nest, parseEther("5"));
  await client.setBalance({ address: n.nest, value: 1000n });
  const to = someone();
  await client.setCode({ address: to, bytecode: "0x5f5ffd" });
  const exit = await takeOut({ client, nest: n.nest, to, asset: "usdt", as: "token" });
  expect(exit.arrives.map((a) => a.symbol)).toEqual(["USDT"]);
  await expect(takeOut({ client, nest: someone(), to, asset: "sgov", as: "usdt" })).rejects.toThrow("nothing of this");

  vi.stubGlobal("fetch", async (u: string, i?: RequestInit) => (String(u) === url && i?.method === "POST" ? Promise.reject(new Error("cut")) : fetchForFork(u, i)));
  const r = await n.send(exit);
  expect(r).toMatchObject({ state: "open", why: "Our server did not answer." });
  vi.stubGlobal("fetch", fetchForFork);
  const { order } = r as { order: SignedOrder };
  await client.increaseTime({ seconds: 700 });
  await client.mine({ blocks: 1 });
  expect(await settleOrder({ client, order })).toEqual({ state: "expired" });
  expect(await held(USDT, n.nest)).toBe(parseEther("5"));
}, 60_000);
