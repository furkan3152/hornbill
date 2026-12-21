/**
 * BNB Chain mainnet fork: a live LI.FI route, sent by the pool's own RelaySwaps
 * contract, delivers real SGOVon to a vault that is not deployed yet. The vault
 * then pays it out with an LMS signature. Run with `npm run test:fork`.
 */
import { type Address, type Hex, erc20Abi, maxUint256, parseEther } from "viem";
import { afterAll, beforeAll, expect, it } from "vitest";
import { LIFI_DIAMOND, POOL, SGOV, USDT } from "../src/core/config.ts";
import { LmsKey } from "../src/core/lms.ts";
import { factoryAbi, signCalls, transferCall, vaultAddress, vaultKey } from "../src/core/vault.ts";
import { type Client, deployFactory, startAnvil } from "./support/anvil.ts";

const RPC = process.env.BSC_RPC_URL ?? "https://bsc-dataseed.bnbchain.org";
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
  const vault = vaultAddress(factory, await client.readContract({ address: factory, abi: factoryAbi, functionName: "implementation" }), k);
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
  const calls = [transferCall(SGOV, to, got)];
  const hash = await client.writeContract({ address: factory, abi: factoryAbi, functionName: "deployAndExecute", args: [k.id, k.root, calls, 4_000_000_000n, signCalls(key, 0, vault, 56, calls, 4_000_000_000n)] });
  await done(hash);
  const gas = (await client.getTransactionReceipt({ hash })).gasUsed;
  console.log(`20 USDT -> ${got} SGOVon wei in the vault; first withdrawal used ${gas} gas`);
  expect(await balance(to)).toBe(got);
  expect(await balance(vault)).toBe(0n);
}, 90_000);
