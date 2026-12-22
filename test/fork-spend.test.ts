/**
 * Money leaving the pool through the relayer, on a fork of BNB Chain with real
 * proofs, the relayer's signed quotes and live LI.FI routes. Lies from both
 * services are refused, and a lost answer never becomes a second purchase.
 */
import { RELAY_SWAP_ROUTING_ABI } from "@0xbow/privacy-pools-v2-sdk";
import { type Address, type Hex, createWalletClient, decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodeFunctionData, erc20Abi, http, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bsc } from "viem/chains";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ASSETS, ASSET_IDS, type AssetId, PP_USDT, USDT } from "../src/core/config.ts";
import { type TxRequest, poolNotes, shield, withGasMargin } from "../src/core/flows.ts";
import { swapAbi } from "../src/core/lifi.ts";
import { type Pool, createSession, derivationPayload, openKeys, registerKeystore } from "../src/core/pool.ts";
import { type Attempt, OfferChanged, boughtInto, offerBuy, offerSend, reach, relayOffer, settleAttempt } from "../src/core/spend.ts";
import { type Client, mined, startAnvil } from "./support/anvil.ts";
import { ForkServices, localCircuits } from "./support/fork-pool.ts";
import { upstream } from "./support/upstream.ts";

const WHALE: Address = "0xF977814e90dA44bFA03b6295A0616a897441aceC";
const SHARES = parseEther("25");
const someone = () => privateKeyToAccount(generatePrivateKey()).address;
const THIEF = someone();
/** Live routes of "nordstern" and "paraswap" work on the real chain but fail on a fork after a minute or so, because its prices stand still. */
const realFetch = globalThis.fetch;
const fetchForFork = (u: string, i?: RequestInit) => realFetch(String(u).startsWith("https://li.quest") ? String(u).replace("bitget", "bitget%2Cnordstern%2Cparaswap") : u, i);
/** A block every 20 seconds: with the last one an hour old, the app would call the device's clock wrong. */
const TICK = ["--mixed-mining", "--block-time", "20"];
let client: Client;
let anotherDevice: () => Promise<Pool>;
let fork: ForkServices;
let pool: Pool;
const stops: (() => void)[] = [];

const held = (token: Address, who: Address) => client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [who] });

/** One account with nine cleared deposits of 25 shares. */
beforeAll(async () => {
  vi.stubGlobal("fetch", fetchForFork);
  const up = await upstream(8667);
  const a = await startAnvil(8668, ["--fork-url", up.url, "--no-rate-limit", ...TICK]);
  client = a.client;
  fork = await ForkServices.start(client, 8668, 8669);
  stops.push(a.stop, fork.stop, up.stop);

  const account = privateKeyToAccount(generatePrivateKey());
  const { address } = account;
  const wallet = createWalletClient({ account, chain: bsc, transport: http(fork.rpcUrl) });
  for (const who of [address, WHALE]) await client.setBalance({ address: who, value: parseEther("1") });
  await client.impersonateAccount({ address: WHALE });
  await mined(client, await client.writeContract({ account: WHALE, address: USDT, abi: erc20Abi, functionName: "transfer", args: [address, parseEther("235")] }));
  const send = async (tx: TxRequest) => {
    const call = { to: tx.to as Address, data: tx.data as Hex };
    const hash = await wallet.sendTransaction({ ...call, gas: withGasMargin(await client.estimateGas({ account: address, ...call })) });
    expect((await mined(client, hash)).status).toBe("success");
    return hash;
  };
  const keys = await openKeys(address, (p) => account.signTypedData(p as never), { registered: null });
  anotherDevice = () => createSession({ address, keys, chain: client as never, rpcUrl: fork.rpcUrl, send, circuits: localCircuits, services: fork.services });
  pool = await anotherDevice();
  await registerKeystore(pool);
  for (let i = 0; i < 9; i++) await shield(pool, 25);
  for (const n of (await poolNotes(pool.session)).waiting) await fork.approve(n.label);
  await pool.session.discoverNotes();
  expect((await poolNotes(pool.session)).ready).toHaveLength(9);
}, 170_000);
afterAll(() => stops.forEach((s) => s()));
afterEach(() => void vi.stubGlobal("fetch", fetchForFork));

const buyer = (nest: Address, asset: AssetId, shares = SHARES) => offerBuy({ session: pool.session, relayer: pool.relayer!, client, nest, asset, shares });
const relay = (offer: Awaited<ReturnType<typeof offerBuy>>, saved: (Attempt | null)[] = []) => relayOffer({ session: pool.session, client, offer, save: (a) => void saved.push(a) });
const left = async () => (await poolNotes(pool.session)).ready.reduce((s, n) => s + n.shares, 0n);
/** Changes one service's JSON answers. */
const lie = (about: (url: string) => boolean, change: (json: any) => unknown) =>
  vi.stubGlobal("fetch", async (u: string, i?: RequestInit) => {
    const r = await fetchForFork(u, i);
    return about(String(u)) && r.ok ? Response.json(change(await r.json())) : r;
  });

it.each(ASSET_IDS)("buys %s into a vault", async (asset) => {
  const nest = someone();
  const token = ASSETS[asset].address;
  const before = await left();
  const offer = await buyer(nest, asset);
  const r = await relay(offer);
  expect(r).toMatchObject({ state: "done" });
  const got = await held(token, nest);
  expect(got).toBeGreaterThanOrEqual(offer.minimum);
  expect((r as { received: bigint }).received).toBe(got);
  expect(before - (await left())).toBe(SHARES);
  console.log(`25 shares (${offer.paidUsdt} wei USDT, fee ${offer.feeUsdt}) -> ${got} ${ASSETS[asset].symbol}, minimum ${offer.minimum}, at worst ${offer.costBps} bps, loose USDT ${await held(USDT, nest)}`);
}, 60_000);

describe("lies are refused before anything is proven", () => {
  const forge = (change: (args: any[]) => void) =>
    lie((u) => u.startsWith("https://li.quest"), (q) => {
      const call = decodeFunctionData({ abi: swapAbi, data: q.transactionRequest.data });
      const args = structuredClone(call.args) as unknown as any[];
      change(args);
      q.estimate.toAmountMin = String(args[4]);
      q.transactionRequest.data = encodeFunctionData({ abi: swapAbi, functionName: call.functionName, args: args as never });
      return q;
    });
  it("LI.FI: a thief, half the amount, no real minimum, an unknown call", async () => {
    const nest = someone();
    const before = await left();
    forge((a) => (a[3] = THIEF));
    await expect(buyer(nest, "sgov")).rejects.toThrow("still in the pool");
    forge((a) => [a[5]].flat().forEach((s) => (s.fromAmount /= 2n)));
    await expect(buyer(nest, "sgov")).rejects.toThrow("another amount to swap");
    forge((a) => (a[4] = 1n));
    await expect(buyer(nest, "sgov")).rejects.toThrow("too loose");
    lie((u) => u.startsWith("https://li.quest"), (q) => ({ ...q, transactionRequest: { ...q.transactionRequest, data: `0x4630a0d8${q.transactionRequest.data.slice(10)}` } }));
    await expect(buyer(nest, "sgov")).rejects.toThrow(/still in the pool|has not moved/);
    expect(await left()).toBe(before);
  }, 60_000);
  it("the relayer: 20 of 25 shares as its fee, for a purchase and for a payout", async () => {
    const fee = String(parseEther("20"));
    lie((u) => u.includes("/relayer/") && u.includes("quote"), (j) => {
      j.feeAmount = fee;
      if (j.feeCommitment) {
        const swap = j.feeCommitment.data.length > 1000;
        if (swap) {
          const [t] = decodeAbiParameters(RELAY_SWAP_ROUTING_ABI, j.feeCommitment.data) as any;
          j.feeCommitment.data = encodeAbiParameters(RELAY_SWAP_ROUTING_ABI, [{ ...t, feeAmount: BigInt(fee) }] as any);
        } else j.feeCommitment.data = j.feeCommitment.data.slice(0, 2 + 128) + BigInt(fee).toString(16).padStart(64, "0") + j.feeCommitment.data.slice(2 + 192);
        j.feeCommitment.feeAmount = fee;
      }
      return j;
    });
    await expect(buyer(someone(), "sgov")).rejects.toThrow(/fee of 20\.\d\d USDT/);
    await expect(offerSend({ session: pool.session, relayer: pool.relayer!, client, to: someone(), shares: SHARES })).rejects.toThrow(/fee of 20\.\d\d USDT/);
  }, 60_000);
});

it("pays USDT out to an address with no link to the wallet", async () => {
  const to = someone();
  const before = await left();
  const offer = await offerSend({ session: pool.session, relayer: pool.relayer!, client, to, shares: SHARES });
  const saved: (Attempt | null)[] = [];
  const r = await relay(offer, saved);
  expect(r).toMatchObject({ state: "done" });
  expect(saved[0]).toMatchObject({ kind: "send", asset: "usdt", to, shares: String(SHARES) });
  expect(saved.at(-1)).toBeNull();
  const got = await held(USDT, to);
  expect(got).toBeGreaterThanOrEqual(offer.minimum);
  expect((r as { received: bigint }).received).toBe(got);
  expect(before - (await left())).toBe(SHARES);
  console.log(`25 shares -> ${got} wei USDT, fee ${offer.feeUsdt}, at worst ${offer.costBps} bps`);
}, 60_000);

it("a lost answer from the relayer buys exactly once", async () => {
  const nest = someone();
  const before = await left();
  const offer = await buyer(nest, "btcb");
  let posted = 0;
  vi.stubGlobal("fetch", async (u: string, i?: RequestInit) => {
    if (!String(u).endsWith("/relay-swap")) return fetchForFork(u, i);
    // The relayer does its work once; what it says never gets back.
    if (posted++ === 0) await fetchForFork(u, i);
    return new Response("{}", { status: 504 });
  });
  const saved: (Attempt | null)[] = [];
  const r = await relay(offer, saved);
  expect(r).toMatchObject({ state: "done" });
  const got = await held(ASSETS.btcb.address, nest);
  expect((r as { received: bigint }).received).toBe(got);
  const attempt = saved.findLast((a) => a)!;
  expect(attempt).toMatchObject({ outputs: [expect.any(String)] });
  expect(attempt.txHash).toBeUndefined();
  expect(await settleAttempt({ session: pool.session, client, attempt })).toBe("done");

  // The user, or a plan, tries once more with what was saved.
  vi.stubGlobal("fetch", fetchForFork);
  await expect(offerBuy({ session: pool.session, relayer: pool.relayer!, client, nest, asset: "btcb", shares: SHARES, inputs: attempt.inputs })).rejects.toThrow("may have gone through");
  await expect(relay({ ...offer, expires: Date.now() + 60_000 })).rejects.toThrow("Another tab or device used this money. Nothing was sent.");
  expect(await held(ASSETS.btcb.address, nest)).toBe(got);
  expect(before - (await left())).toBe(SHARES);
}, 90_000);

it("while the relayer is silent the try stays open, and the same notes pay for the next one", async () => {
  const nest = someone();
  const before = await left();
  const offer = await buyer(nest, "wbnb");
  let kept: { u: string; i?: RequestInit } | null = null;
  vi.stubGlobal("fetch", async (u: string, i?: RequestInit) => {
    if (!String(u).endsWith("/relay-swap")) return fetchForFork(u, i);
    kept = { u: String(u), i };
    return new Response("{}", { status: 504 });
  });
  const first = await relay(offer);
  expect(first).toMatchObject({ state: "open" });
  const { attempt } = first as { attempt: Attempt };
  expect(await settleAttempt({ session: pool.session, client, attempt })).toBe("unspent");
  vi.stubGlobal("fetch", fetchForFork);

  const next = await offerBuy({ session: pool.session, relayer: pool.relayer!, client, nest, asset: "wbnb", shares: SHARES, inputs: attempt.inputs });
  const second = await relayOffer({ session: pool.session, client, offer: next, save: () => {}, retryOf: attempt }).catch((e) => e);
  expect(second).toMatchObject({ state: "done" });
  const got = await held(ASSETS.wbnb.address, nest);
  // Now the relayer finds the first proof after all. The pool takes no note twice.
  const { u, i } = kept!;
  const late = (await (await fetchForFork(u, i)).json()) as { txHash?: Hex };
  if (late.txHash) expect((await mined(client, late.txHash)).status).toBe("reverted");
  expect(await held(ASSETS.wbnb.address, nest)).toBe(got);
  expect(before - (await left())).toBe(SHARES);
}, 120_000);

it("asks again when the offer ran out and the new one is worse", async () => {
  const offer = await buyer(someone(), "sgov");
  const before = await left();
  const e = await relay({ ...offer, expires: 0, minimum: offer.minimum * 2n }).catch((x) => x);
  expect(e).toBeInstanceOf(OfferChanged);
  expect(e.offer.minimum).toBeLessThan(offer.minimum * 2n);
  expect(await left()).toBe(before);
  expect(reach((await poolNotes(pool.session)).ready)).toBeGreaterThanOrEqual(SHARES);
  await expect(buyer(someone(), "sgov", parseEther("250"))).rejects.toThrow("Not enough");
  expect(await held(PP_USDT, pool.address)).toBe(0n);
}, 60_000);

it("two devices: neither spends what the other has spent, nor takes the other's purchase for its own", async () => {
  const nest = someone();
  const other = await anotherDevice();
  const first = await buyer(nest, "btcb");
  const twin = await offerBuy({ session: other.session, relayer: other.relayer!, client, nest, asset: "btcb", shares: SHARES });
  expect(twin.inputs).toEqual(first.inputs);
  const before = await left();

  // The other device's proof is made, and never reaches the relayer.
  vi.stubGlobal("fetch", async (u: string, i?: RequestInit) => (String(u).endsWith("/relay-swap") ? new Response("{}", { status: 504 }) : fetchForFork(u, i)));
  const stuck = await relayOffer({ session: other.session, client, offer: twin, save: () => {} });
  expect(stuck.state).toBe("open");
  const { attempt } = stuck as { attempt: Attempt };
  vi.stubGlobal("fetch", fetchForFork);
  expect(await relay(await buyer(nest, "btcb"))).toMatchObject({ state: "done" });
  const got = await held(ASSETS.btcb.address, nest);

  // The same asset reached the same nest, paid with the same deposit, and still it was not this move.
  expect(await settleAttempt({ session: other.session, client, attempt })).toBe("open");
  await client.mine({ blocks: 64 });
  expect(await settleAttempt({ session: other.session, client, attempt })).toBe("lost");
  await expect(relayOffer({ session: other.session, client, offer: { ...twin, expires: Date.now() + 100_000 }, save: () => { throw new Error("nothing to save"); } })).rejects.toThrow("Another tab or device used this money. Nothing was sent.");
  expect(await held(ASSETS.btcb.address, nest)).toBe(got);
  expect(before - (await left())).toBe(SHARES);

  // A device that has never seen the purchase finds it on the chain, whichever device made it.
  const seen = [await boughtInto({ session: other.session, client, nest }), await boughtInto({ session: (await anotherDevice()).session, client, nest }), await boughtInto({ session: pool.session, client, nest })];
  for (const l of seen) expect(l).toEqual([{ time: expect.any(Number), shares: SHARES, parts: 1 }]);
  expect(await boughtInto({ session: other.session, client, nest: someone() })).toEqual([]);
}, 170_000);
