import { type Address, type Hex, parseEther } from "viem";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LmsKey } from "../src/core/lms.ts";
import { type Call, factoryAbi, signCalls, vaultAbi, vaultAddress, vaultDigest, vaultKey } from "../src/core/vault.ts";
import { type Client, deployFactory, startAnvil } from "./support/anvil.ts";

const key = LmsKey.fromSeed(new Uint8Array(16).fill(7), new Uint8Array(32).fill(9));
const other = LmsKey.fromSeed(new Uint8Array(16).fill(8), new Uint8Array(32).fill(9));
const k = vaultKey(key);
const bob: Address = "0x00000000000000000000000000000000000b0b01";
const LATER = 4_000_000_000n;
const pay = (value: bigint, to: Address = bob): Call[] => [{ to, value, data: "0x" }];

let client: Client;
let stop: () => void;
let factory: Address;
let vault: Address;
let snapshot: Hex;

const run = (calls: Call[], sig: Hex, deadline = LATER) =>
  client.simulateContract({ address: factory, abi: factoryAbi, functionName: "deployAndExecute", args: [k.id, k.root, calls, deadline, sig] })
    .then(({ request }) => client.writeContract(request))
    .then((hash) => client.waitForTransactionReceipt({ hash, pollingInterval: 50 }));

beforeAll(async () => {
  ({ client, stop } = await startAnvil(8641));
  factory = await deployFactory(client);
  const implementation = await client.readContract({ address: factory, abi: factoryAbi, functionName: "implementation" });
  vault = vaultAddress(factory, implementation, k);
  await client.setBalance({ address: vault, value: parseEther("1") });
}, 30_000);
afterAll(() => stop());
beforeEach(async () => {
  if (snapshot) await client.revert({ id: snapshot });
  snapshot = await client.snapshot();
});

describe("vault address", () => {
  it("is the same offline and on chain", async () => {
    expect(await client.readContract({ address: factory, abi: factoryAbi, functionName: "vaultOf", args: [k.id, k.root] })).toBe(vault);
  });
  it("digest is the same offline and on chain, and the clone stores the key", async () => {
    await client.writeContract({ address: factory, abi: factoryAbi, functionName: "deploy", args: [k.id, k.root] });
    expect(await client.readContract({ address: vault, abi: vaultAbi, functionName: "digest", args: [pay(5n), LATER] })).toBe(vaultDigest(vault, 56, pay(5n), LATER));
    expect(await client.readContract({ address: vault, abi: vaultAbi, functionName: "key" })).toEqual([k.id, k.root]);
  });
});

describe("withdrawal", () => {
  it("deploys on first use and pays out", async () => {
    expect(await client.getCode({ address: vault })).toBeUndefined();
    const receipt = await run(pay(5n), signCalls(key, 0, vault, 56, pay(5n), LATER));
    expect(receipt.status).toBe("success");
    expect(await client.getBalance({ address: bob })).toBe(5n);
    expect(await client.readContract({ address: vault, abi: vaultAbi, functionName: "nextLeaf" })).toBe(1);
  });
  it("rejects a replay, and any leaf below the last one", async () => {
    const sig = signCalls(key, 3, vault, 56, pay(5n), LATER);
    await run(pay(5n), sig);
    await expect(run(pay(5n), sig)).rejects.toThrow(/LeafAlreadyUsed/);
    await expect(run(pay(5n), signCalls(key, 2, vault, 56, pay(5n), LATER))).rejects.toThrow(/LeafAlreadyUsed/);
    await run(pay(5n), signCalls(key, 4, vault, 56, pay(5n), LATER));
  });
  it("rejects a changed recipient, amount or deadline", async () => {
    const sig = signCalls(key, 0, vault, 56, pay(5n), LATER);
    await expect(run(pay(6n), sig)).rejects.toThrow(/InvalidSignature/);
    await expect(run(pay(5n, factory), sig)).rejects.toThrow(/InvalidSignature/);
    await expect(run(pay(5n), sig, LATER + 1n)).rejects.toThrow(/InvalidSignature/);
  });
  it("rejects another key, another vault and another chain", async () => {
    await expect(run(pay(5n), signCalls(other, 0, vault, 56, pay(5n), LATER))).rejects.toThrow(/InvalidSignature/);
    await expect(run(pay(5n), signCalls(key, 0, factory, 56, pay(5n), LATER))).rejects.toThrow(/InvalidSignature/);
    await expect(run(pay(5n), signCalls(key, 0, vault, 1, pay(5n), LATER))).rejects.toThrow(/InvalidSignature/);
  });
  it("rejects an expired instruction", async () => {
    await expect(run(pay(5n), signCalls(key, 0, vault, 56, pay(5n), 1n), 1n)).rejects.toThrow(/Expired/);
  });
  it("is all or nothing when a call fails", async () => {
    const calls = [...pay(5n), ...pay(parseEther("2"))];
    await expect(run(calls, signCalls(key, 0, vault, 56, calls, LATER))).rejects.toThrow();
    expect(await client.getBalance({ address: bob })).toBe(0n);
  });
  it("accepts the last leaf once, then nothing", async () => {
    const sig = signCalls(key, 1023, vault, 56, pay(5n), LATER);
    await run(pay(5n), sig);
    await expect(run(pay(5n), sig)).rejects.toThrow(/LeafAlreadyUsed/);
    expect(() => signCalls(key, 1024, vault, 56, pay(5n), LATER)).toThrow(/no signatures left/);
  });
});
