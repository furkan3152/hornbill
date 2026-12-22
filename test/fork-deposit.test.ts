/**
 * Money into the pool and back out, on a fork of BNB Chain with real proofs,
 * through the production wallet code. Every attack here must be refused.
 */
import { AddressSchema, HTTPClient, RelayerInteractor } from "@0xbow/privacy-pools-v2-sdk";
import { type Address, type Hex, createWalletClient, encodeFunctionData, erc20Abi, http, numberToHex, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bsc } from "viem/chains";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { PP_USDT, PP_USDT_ROUTER, PP_USDT_ZAP, USDT } from "../src/core/config.ts";
import { poolNotes, shield, takeOutInPublic } from "../src/core/flows.ts";
import { type Pool, createSession, derivationPayload, openKeys, readRegistration, registerKeystore } from "../src/core/pool.ts";
import { type Client, mined, startAnvil } from "./support/anvil.ts";
import { ForkServices, localCircuits } from "./support/fork-pool.ts";
import { upstream } from "./support/upstream.ts";

const WHALE: Address = "0xF977814e90dA44bFA03b6295A0616a897441aceC";
const THIEF: Address = "0x00000000000000000000000000000000000000Bd";
let client: Client;
let fork: ForkServices;
let wallet: typeof import("../src/wallet.ts");
const stops: (() => void)[] = [];
const realFetch = globalThis.fetch;

beforeAll(async () => {
  const up = await upstream(8662);
  const a = await startAnvil(8663, ["--fork-url", up.url, "--no-rate-limit"]);
  client = a.client;
  fork = await ForkServices.start(client, 8663, 8664);
  stops.push(a.stop, fork.stop, up.stop);
  vi.stubGlobal("location", { origin: "http://127.0.0.1:8664" });
  wallet = await import("../src/wallet.ts");
}, 60_000);
afterAll(() => stops.forEach((s) => s()));

const usdt = (a: Address) => client.readContract({ address: USDT, abi: erc20Abi, functionName: "balanceOf", args: [a] });
const allowance = (token: Address, owner: Address, spender: Address) => client.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, spender] });

/** A browser wallet with some BNB and USDT, spoken to only through the app's own wallet.ts. */
async function person(money: string) {
  const account = privateKeyToAccount(generatePrivateKey());
  const w = createWalletClient({ account, chain: bsc, transport: http(fork.rpcUrl) });
  await client.setBalance({ address: account.address, value: parseEther("1") });
  await client.setBalance({ address: WHALE, value: parseEther("1") });
  await client.impersonateAccount({ address: WHALE });
  await mined(client, await client.writeContract({ account: WHALE, address: USDT, abi: erc20Abi, functionName: "transfer", args: [account.address, parseEther(money)] }));
  const sent: { to: Address; data: Hex }[] = [];
  const provider = {
    request: async ({ method, params }: { method: string; params?: any }) => {
      if (method === "eth_accounts") return [account.address];
      if (method === "eth_chainId") return "0x38";
      if (method !== "eth_sendTransaction") throw new Error(method);
      const { to, data, value, gas } = params[0];
      sent.push({ to, data });
      const hash = await w.sendTransaction({ to, data, value: BigInt(value), gas: BigInt(gas) });
      await mined(client, hash);
      return hash;
    },
  };
  const { address } = account;
  const sign = (p: object) => account.signTypedData(p as never);
  const chain = wallet.chain;
  const keys = async () => openKeys(address, sign, { registered: await readRegistration(chain, address) });
  const open = async (more: object = {}) => createSession({ address, keys: await keys(), chain, rpcUrl: fork.rpcUrl, send: wallet.sender(provider, address), circuits: localCircuits, services: fork.services, ...more });
  return { address, account, sent, open, keys };
}

it("does not open when the relayer names another router", async () => {
  const p = await person("1");
  vi.stubGlobal("fetch", async (u: string, i?: RequestInit) => {
    const r = await realFetch(u, i);
    if (!String(u).endsWith("/v1/details")) return r;
    return new Response((await r.text()).replaceAll(PP_USDT_ROUTER, THIEF).replaceAll(PP_USDT_ROUTER.toLowerCase(), THIEF), { headers: { "content-type": "application/json" } });
  });
  await expect(p.open()).rejects.toThrow("other contracts");
  vi.stubGlobal("fetch", realFetch);
});

it("deposits, is approved, and pays out through the relayer; refuses deposits under other keys", async () => {
  const p = await person("60");
  const pool = await p.open();
  await expect(shield(pool, 25)).rejects.toThrow("not registered");
  await registerKeystore(pool);
  expect(p.sent).toHaveLength(2);
  await registerKeystore(pool);
  expect(p.sent).toHaveLength(2);

  await shield(pool, 25);
  expect(await allowance(USDT, p.address, PP_USDT_ROUTER)).toBeLessThan(parseEther("0.01"));
  const { waiting } = await poolNotes(pool.session);
  expect(waiting).toMatchObject([{ shares: parseEther("25") }]);

  // The same account, but keys from another signature: a deposit under them could never leave.
  const stranger = await person("1");
  const wrong: Pool = { ...pool, keys: await stranger.keys() };
  const before = p.sent.length;
  await expect(shield(wrong, 25)).rejects.toThrow("other keys");
  const on = await readRegistration(wallet.chain, p.address);
  await expect(openKeys(stranger.address, (x) => stranger.account.signTypedData(x), { registered: on })).rejects.toThrow("other keys");
  expect(p.sent).toHaveLength(before);

  await fork.approve(waiting[0]!.label);
  await pool.session.discoverNotes();
  const { ready } = await poolNotes(pool.session);
  expect(ready).toHaveLength(1);

  // The stand-in for the relayer's withdrawal, as the buying side uses it.
  const relayers = new RelayerInteractor({ relayers: [pool.relayer!], httpClient: new HTTPClient(), addressSchema: AddressSchema } as never);
  const friend = privateKeyToAccount(generatePrivateKey()).address;
  const quote = await relayers.getWithdrawalQuote(pool.relayer!, { asset: PP_USDT, commit: true, recipient: friend, extraGas: false, amount: numberToHex(parseEther("10")) } as never);
  const amount = BigInt(quote.feeCommitment.amountSent);
  const { relayParams, minUnderlyingOut } = await pool.session.yieldFor(PP_USDT)!.withdraw.prepareYieldWithdrawRelay({ inputCommitments: [ready[0]!.commitment], amount, amountOut: amount, recipient: friend, signedFeeCommitment: quote.feeCommitment });
  const hash = await relayers.relayWithdrawal(pool.relayer!, relayParams);
  expect((await mined(client, hash as Hex)).status).toBe("success");
  expect(await usdt(friend)).toBeGreaterThanOrEqual(minUnderlyingOut);

  // A few wei of the first allowance are left, so it is set to 0 before the next exact one.
  p.sent.length = 0;
  await shield(pool, 25);
  expect(p.sent.map((t) => t.to)).toEqual([USDT, USDT, PP_USDT_ROUTER]);
}, 120_000);

it("takes a deposit back in public while the relayer and the index are both down", async () => {
  const p = await person("60");
  const pool = await p.open();
  await registerKeystore(pool);
  await shield(pool, 25);
  const down = { asp: "http://127.0.0.1:1", relayer: "http://127.0.0.1:1" };
  await expect(p.open({ services: down })).rejects.toThrow();
  const exit = await p.open({ services: down, exitOnly: true });
  expect(exit.relayer).toBeNull();
  await expect(shield(exit, 25)).rejects.toThrow("only take money out");
  const { waiting, ready } = await poolNotes(exit.session);
  const [note] = [...waiting, ...ready];
  expect(note).toMatchObject({ shares: parseEther("25") });
  const had = await usdt(p.address);
  await takeOutInPublic(exit, note!.commitment);
  const back = (await usdt(p.address)) - had;
  expect(back).toBeGreaterThan(parseEther("25"));
  expect(back).toBeLessThan(parseEther("26"));
  expect(await allowance(PP_USDT, p.address, PP_USDT_ZAP)).toBe(0n);
}, 120_000);

it("does not take a cancelled or replaced transaction for a confirmed one, but accepts a higher fee", async () => {
  const p = await person("1");
  const w = createWalletClient({ account: p.account, chain: bsc, transport: http(fork.rpcUrl) });
  const data = encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [PP_USDT_ROUTER, 5n] });
  await client.setAutomine(false);
  const swapFor = async (nonce: number, other: { to: Address; data?: Hex }) => {
    const first = await w.sendTransaction({ to: USDT, data, nonce, gas: 100_000n, gasPrice: 2_000_000_000n });
    const waiting = wallet.confirmed(first, "failed").then((h) => ({ h }), (e: Error) => ({ e }));
    await new Promise((r) => setTimeout(r, 3000));
    const second = await w.sendTransaction({ ...other, nonce, gas: 100_000n, gasPrice: 9_000_000_000n });
    await client.mine({ blocks: 1 });
    return { second, ...(await waiting) } as { second: Hex; h?: Hex; e?: Error };
  };
  expect((await swapFor(0, { to: p.address })).e?.message).toContain("cancelled in your wallet");
  expect((await swapFor(1, { to: THIEF })).e?.message).toContain("another transaction in place");
  const higher = await swapFor(2, { to: USDT, data });
  expect(higher.h).toBe(higher.second);
  await client.setAutomine(true);
}, 60_000);
