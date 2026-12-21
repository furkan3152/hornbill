/**
 * The whole path on a BNB Chain mainnet fork, with real Groth16 proofs checked
 * by the deployed verifiers, a real signed relayer quote and a real LI.FI route:
 * register -> yield deposit -> approval -> swap to SGOVon in the vault -> LMS
 * withdrawal -> recover notes on a new device -> ragequit.
 */
import { type Address, type Hex, erc20Abi, http, createWalletClient, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bsc } from "viem/chains";
import { afterAll, beforeAll, expect, it } from "vitest";
import { PP_USDT, SGOV, USDT } from "../src/core/config.ts";
import { LmsKey } from "../src/core/lms.ts";
import { createSession, derivationPayload, deriveKeys, fetchRelayerDetails } from "../src/core/pool.ts";
import { moveToVault, shield, withGasMargin } from "../src/core/flows.ts";
import { factoryAbi, signCalls, transferCall, vaultAddress, vaultKey } from "../src/core/vault.ts";
import { type Client, deployFactory, startAnvil } from "./support/anvil.ts";
import { ForkServices, localCircuits, logProxy } from "./support/fork-pool.ts";

const RPC = process.env.BSC_RPC_URL ?? "https://bsc-dataseed.bnbchain.org";
const WHALE: Address = "0xF977814e90dA44bFA03b6295A0616a897441aceC";
let client: Client;
let forkBlock: bigint;
const stops: (() => void)[] = [];
beforeAll(async () => {
  const a = await startAnvil(8643, ["--fork-url", RPC, "--no-rate-limit"]);
  client = a.client;
  forkBlock = await client.getBlockNumber();
  stops.push(a.stop, await logProxy(8644, 8643, forkBlock));
}, 60_000);
afterAll(() => stops.forEach((s) => s()));

it("shield, buy T-bills into the vault, withdraw with LMS, recover, ragequit", async () => {
  const t0 = Date.now();
  const step = (m: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${m}`);
  const rpcUrl = "http://127.0.0.1:8644";
  const account = privateKeyToAccount(generatePrivateKey());
  const walletClient = createWalletClient({ account, chain: bsc, transport: http(rpcUrl) });
  const wait = (hash: Hex) => client.waitForTransactionReceipt({ hash, pollingInterval: 100 });
  const balance = (token: Address, a: Address) => client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [a] });
  await client.setBalance({ address: account.address, value: parseEther("1") });
  await client.setBalance({ address: WHALE, value: parseEther("1") });
  await client.impersonateAccount({ address: WHALE });
  await wait(await client.writeContract({ account: WHALE, address: USDT, abi: erc20Abi, functionName: "transfer", args: [account.address, parseEther("60")] }));

  const details = await fetchRelayerDetails();
  const services = new ForkServices(client, details, forkBlock);
  const keys = deriveKeys(account.address, await account.signTypedData(derivationPayload(account.address)));
  const open = () => createSession({ address: account.address, keys, rpcUrl, details, wallet: { type: "viem", walletClient } as never, storage: { type: "memory" }, circuits: localCircuits, services: { asp: services.asp() as never, relayer: services.relayerInteractor() as never, forkBlock } });
  const { session, relayer } = await open();
  step("session");

  expect(await session.isKeystoreRegistered()).toBe(false);
  await session.registerKeystore();
  expect(await session.isKeystoreRegistered()).toBe(true);
  step("registered");

  await shield(session, 50, async (tx) => {
    const call = { to: tx.to as Address, data: tx.data as Hex, value: BigInt(tx.value ?? 0) };
    const gas = withGasMargin(await client.estimateGas({ account: account.address, ...call }));
    const hash = await walletClient.sendTransaction({ ...call, gas });
    const r = await wait(hash);
    expect(r.status).toBe("success");
    return hash;
  });
  let notes = (await session.exportAccount()).notes;
  expect(notes).toMatchObject([{ status: "PENDING", tokenId: PP_USDT }]);
  step("deposited 50 shares");

  await services.approve(notes[0]!.label as Hex);
  await session.discoverNotes();
  notes = (await session.exportAccount()).notes;
  expect(notes[0]!.status).toBe("ACTIVE");
  step("approved");

  const factory = await deployFactory(client);
  const key = LmsKey.fromSeed(crypto.getRandomValues(new Uint8Array(16)), crypto.getRandomValues(new Uint8Array(32)));
  const k = vaultKey(key);
  const vault = vaultAddress(factory, await client.readContract({ address: factory, abi: factoryAbi, functionName: "implementation" }), k);
  const moved = await moveToVault({ session, relayer, vault, shares: 25, onStage: (s) => step(s) });
  const bonds = await balance(SGOV, vault);
  expect(bonds).toBeGreaterThanOrEqual(moved.minimum);
  step(`vault holds ${bonds} SGOVon wei and ${await client.getBalance({ address: vault })} wei BNB, tx ${moved.txHash}`);

  const to: Address = "0x00000000000000000000000000000000000b0b03";
  const calls = [transferCall(SGOV, to, bonds)];
  await wait(await client.writeContract({ address: factory, abi: factoryAbi, functionName: "deployAndExecute", args: [k.id, k.root, calls, 4_000_000_000n, signCalls(key, 0, vault, 56, calls, 4_000_000_000n)] }));
  expect(await balance(SGOV, to)).toBe(bonds);
  step("LMS withdrawal");

  const fresh = (await open()).session;
  await fresh.discoverNotes();
  const left = (await fresh.exportAccount()).notes.filter((n) => n.status === "ACTIVE");
  expect(left.map((n) => BigInt(n.value))).toEqual([parseEther("25")]);
  step("new device found the change note");

  await fresh.rageQuit({ commitment: left[0]!.commitment });
  expect(await balance(PP_USDT, account.address)).toBe(parseEther("25"));
  step("ragequit paid the rest back");
}, 170_000);
