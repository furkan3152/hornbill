/**
 * The whole path on a fork of BNB Chain, with real proofs checked by the
 * deployed verifiers, the relayer's signed quote and a live LI.FI route: open an
 * account, put USDT in, buy T-bills into a new nest, find everything again on
 * another device, take the T-bills out as USDT and the rest back in public.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { type Address, type Hex, createWalletClient, erc20Abi, http, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bsc } from "viem/chains";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { type LeafStore, createNest, openNest, parseNestFile } from "../src/core/backup.ts";
import { ASSETS, USDT } from "../src/core/config.ts";
import { assertNest, nestBalances, submit, takeOut } from "../src/core/exit.ts";
import { type TxRequest, poolNotes, shield, takeOutInPublic, withGasMargin } from "../src/core/flows.ts";
import { createSession, derivationPayload, openKeys, readRegistration, registerKeystore } from "../src/core/pool.ts";
import { offerBuy, relayOffer } from "../src/core/spend.ts";
import { type Client, deployFactory, mined, startAnvil } from "./support/anvil.ts";
import { ForkServices, localCircuits } from "./support/fork-pool.ts";
import { upstream } from "./support/upstream.ts";

const WHALE: Address = "0xF977814e90dA44bFA03b6295A0616a897441aceC";
const PASS = "correct horse battery";
/** Live routes of "nordstern" and "paraswap" work on the real chain but fail on a fork after a minute or so, because its prices stand still. */
const realFetch = globalThis.fetch;
const fetchForFork = (u: string, i?: RequestInit) => realFetch(String(u).startsWith("https://li.quest") ? String(u).replace("bitget", "bitget%2Cnordstern%2Cparaswap") : u, i);
/** A block every 20 seconds: with the last one an hour old, the app would call the device's clock wrong. */
const TICK = ["--mixed-mining", "--block-time", "20"];
let client: Client;
let fork: ForkServices;
const stops: (() => void)[] = [];
beforeAll(async () => {
  vi.stubGlobal("fetch", fetchForFork);
  const up = await upstream(8667);
  const a = await startAnvil(8668, ["--fork-url", up.url, "--no-rate-limit", "--base-fee", "0", ...TICK]);
  client = a.client;
  fork = await ForkServices.start(client, 8668, 8669);
  stops.push(a.stop, fork.stop, up.stop);
}, 60_000);
afterAll(() => stops.forEach((s) => s()));

it("USDT in, T-bills in a vault, a new device, everything out again", async () => {
  const t0 = Date.now();
  const step = (m: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${m}`);
  const account = privateKeyToAccount(generatePrivateKey());
  const { address } = account;
  const wallet = createWalletClient({ account, chain: bsc, transport: http(fork.rpcUrl) });
  const usdt = (who: Address) => client.readContract({ address: USDT, abi: erc20Abi, functionName: "balanceOf", args: [who] });
  for (const who of [address, WHALE]) await client.setBalance({ address: who, value: parseEther("1") });
  await client.impersonateAccount({ address: WHALE });
  await mined(client, await client.writeContract({ account: WHALE, address: USDT, abi: erc20Abi, functionName: "transfer", args: [address, parseEther("60")] }));

  const send = async (tx: TxRequest) => {
    const call = { to: tx.to as Address, data: tx.data as Hex };
    const hash = await wallet.sendTransaction({ ...call, gas: withGasMargin(await client.estimateGas({ account: address, ...call })) });
    expect((await mined(client, hash)).status).toBe("success");
    return hash;
  };
  /** Each call is a new device: nothing is kept but the wallet. */
  const open = async () => {
    const keys = await openKeys(address, (p: ReturnType<typeof derivationPayload>) => account.signTypedData(p as never), { registered: await readRegistration(client as never, address) });
    return createSession({ address, keys, chain: client as never, rpcUrl: fork.rpcUrl, send, circuits: localCircuits, services: fork.services });
  };
  const pool = await open();
  await registerKeystore(pool);
  await shield(pool, 50);
  const { waiting } = await poolNotes(pool.session);
  expect(waiting).toMatchObject([{ shares: parseEther("50") }]);
  step("deposited 50 shares");
  await fork.approve(waiting[0]!.label);
  await pool.session.discoverNotes();

  const factory = await deployFactory(client);
  process.env.VITE_NEST_FACTORY = factory;
  const file = parseNestFile(JSON.stringify(await createNest(factory, PASS)));
  await assertNest(client, file);
  const offer = await offerBuy({ session: pool.session, relayer: pool.relayer!, client, nest: file.nest, asset: "sgov", shares: parseEther("25") });
  step(`offer: ${offer.expected} SGOVon, at least ${offer.minimum}, fee ${offer.feeUsdt}, at worst ${offer.costBps} bps`);
  expect(await relayOffer({ session: pool.session, client, offer, save: () => {}, onStage: step })).toMatchObject({ state: "done" });
  const inNest = await nestBalances(client, file.nest);
  expect(inNest.asset.sgov).toBeGreaterThanOrEqual(offer.minimum);
  expect(inNest).toMatchObject({ bnb: 0n });

  const later = await open();
  const { ready } = await poolNotes(later.session);
  expect(ready).toMatchObject([{ shares: parseEther("25") }]);
  step("a new device found the change");

  const purse = generatePrivateKey();
  await client.setBalance({ address: privateKeyToAccount(purse).address, value: parseEther("1") });
  Object.assign(process.env, { BSC_RPC_URL: "http://127.0.0.1:8668", COURIER_KEY: purse });
  const courier = await import("../server/courier.ts");
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const r = req.method === "GET" ? await courier.GET() : await courier.POST(new Request("http://x/", { method: "POST", body }));
    res.writeHead(r.status).end(await r.text());
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  stops.push(() => server.close());
  const to = privateKeyToAccount(generatePrivateKey()).address;
  const exit = await takeOut({ client, nest: file.nest, to, asset: "sgov", as: "usdt" });
  let used: number[] = [];
  const leaves: LeafStore = { get: () => used, set: (_, l) => void (used = l) };
  const out = await submit({ client, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, file, key: await openNest(file, PASS), leaves, exit, save: () => {} });
  expect(out).toMatchObject({ state: "done" });
  expect(await usdt(to)).toBeGreaterThanOrEqual(exit.arrives[0]!.minimum);
  expect(await nestBalances(client, file.nest)).toMatchObject({ usdt: 0n, bnb: 0n });
  step(`25 shares came out as ${await usdt(to)} wei USDT`);

  const before = await usdt(address);
  await takeOutInPublic(later, ready[0]!.commitment);
  expect((await usdt(address)) - before).toBeGreaterThan(parseEther("25"));
  step("the rest is back in the wallet");
}, 170_000);
