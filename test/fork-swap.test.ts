/**
 * BNB Chain mainnet fork: a live LI.FI route, sent by the pool's own RelaySwaps
 * contract, delivers real SGOVon to a vault that is not deployed yet. The vault
 * then sells half for USDT and sends the rest, both signed with LMS and sent by
 * the courier endpoint. Run with `npm run test:fork`.
 */
import { createServer } from "node:http";
import { type Address, type Hex, erc20Abi, maxUint256, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, expect, it } from "vitest";
import { POST } from "../api/courier.ts";
import { LIFI_DIAMOND, POOL, SGOV, USDT } from "../src/core/config.ts";
import { type Exit, sellBonds, sendBonds, sendByCourier } from "../src/core/exit.ts";
import { LmsKey } from "../src/core/lms.ts";
import { signCalls, vaultAddress, vaultKey } from "../src/core/vault.ts";
import { type Client, deployFactory, startAnvil } from "./support/anvil.ts";
import { upstream } from "./support/upstream.ts";

const RPC = (await upstream(8691)).url;
/** A large USDT holder (Binance hot wallet), impersonated on the fork only. */
const WHALE: Address = "0xF977814e90dA44bFA03b6295A0616a897441aceC";
const amount = parseEther("20");

let client: Client;
let stop: () => void;
beforeAll(async () => {
  ({ client, stop } = await startAnvil(8642, ["--fork-url", RPC, "--no-rate-limit"]));
}, 60_000);
afterAll(() => stop());

it("RelaySwaps -> SGOVon -> undeployed vault -> LMS withdrawal", async () => {
  const factory = await deployFactory(client);
  const key = LmsKey.fromSeed(new Uint8Array(16).fill(1), new Uint8Array(32).fill(2));
  const k = vaultKey(key);
  const vault = vaultAddress(factory, k);
  const balance = (a: Address) => client.readContract({ address: SGOV, abi: erc20Abi, functionName: "balanceOf", args: [a] });
  const done = async (hash: Hex) => expect((await client.waitForTransactionReceipt({ hash, pollingInterval: 200 })).status).toBe("success");

  for (const address of [WHALE, POOL.relaySwaps]) {
    await client.impersonateAccount({ address });
    await client.setBalance({ address, value: parseEther("1") });
  }
  await done(await client.writeContract({ account: WHALE, address: USDT, abi: erc20Abi, functionName: "transfer", args: [POOL.relaySwaps, amount] }));
  await done(await client.writeContract({ account: POOL.relaySwaps, address: USDT, abi: erc20Abi, functionName: "approve", args: [LIFI_DIAMOND, maxUint256] }));

  const url = new URL("https://li.quest/v1/quote");
  for (const [n, v] of Object.entries({ fromChain: "56", toChain: "56", fromToken: USDT, toToken: SGOV, fromAmount: String(amount), fromAddress: POOL.relaySwaps, toAddress: vault, slippage: "0.005" })) url.searchParams.set(n, v);
  const quote = (await (await fetch(url)).json()) as { estimate: { toAmountMin: string }; transactionRequest: { to: Address; data: Hex } };
  await done(await client.sendTransaction({ account: POOL.relaySwaps, to: quote.transactionRequest.to, data: quote.transactionRequest.data, gas: 3_000_000n }));

  const got = await balance(vault);
  expect(got).toBeGreaterThanOrEqual(BigInt(quote.estimate.toAmountMin));
  expect(await client.getCode({ address: vault })).toBeUndefined();

  const to: Address = "0x00000000000000000000000000000000000b0b02";
  const usdt = () => client.readContract({ address: USDT, abi: erc20Abi, functionName: "balanceOf", args: [to] });
  const courierKey = generatePrivateKey();
  const courier = privateKeyToAccount(courierKey);
  await client.setBalance({ address: courier.address, value: parseEther("0.01") });
  Object.assign(process.env, { VITE_VAULT_FACTORY: factory, BSC_RPC_URL: "http://127.0.0.1:8642", COURIER_KEY: courierKey });
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const r = await POST(new Request("http://x/", { method: "POST", body }));
    res.writeHead(r.status).end(await r.text());
  }).listen(8645);
  const send = async (leaf: number, exit: Exit) => {
    const sig = signCalls(key, leaf, vault, 56, exit.calls, 4_000_000_000n);
    const hash = await sendByCourier("http://127.0.0.1:8645", k, exit, 4_000_000_000n, sig);
    await done(hash);
    return (await client.getTransactionReceipt({ hash })).gasUsed;
  };
  try {
    const sale = await sellBonds(vault, to, got / 2n);
    const gasSale = await send(0, sale);
    await expect.poll(usdt, { timeout: 5000 }).toBeGreaterThanOrEqual(sale.minimum);
    const gasSend = await send(1, sendBonds(to, got - got / 2n));
    await expect.poll(() => balance(to), { timeout: 5000 }).toBe(got - got / 2n);
    expect(await balance(vault)).toBe(0n);
    console.log(`20 USDT -> ${got} SGOVon wei; half sold for ${await usdt()} USDT wei (${gasSale} gas, deploys the vault), half sent (${gasSend} gas)`);
  } finally {
    server.close();
  }
}, 90_000);
