import { type Address, type Hex, encodeFunctionData, erc20Abi, parseAbi, parseEther } from "viem";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { HSS_LEAVES, LmsKey, verifyHSS } from "../src/core/lms.ts";
import { BNB, type Call, type Gain, type Order, factoryAbi, nestAbi, nestAddress, nestKey, orderDigest, signOrder, transferCall } from "../src/core/nest.ts";
import { type Client, deployFactory, deployTestContract, mined, startAnvil } from "./support/anvil.ts";

const key = LmsKey.fromSeed(new Uint8Array(16).fill(7), new Uint8Array(32).fill(9));
const other = LmsKey.fromSeed(new Uint8Array(16).fill(8), new Uint8Array(32).fill(9));
const k = nestKey(key);
const bob: Address = "0x00000000000000000000000000000000000b0b01";
const LATER = 4_000_000_000n;
const order = (calls: Call[], gains: Gain[] = [], o: Partial<Order> = {}): Order => ({ calls, gains, gas: 200_000n, deadline: LATER, ...o });
const pay = (value: bigint, to: Address = bob) => order([{ to, value, data: "0x" }], [{ token: BNB, holder: to, least: value }]);

let client: Client;
let stop: () => void;
let factory: Address;
let nest: Address;
let snapshot: Hex;

const args = (o: Order, sig: Hex) => [k.id, k.root, o as never, sig] as const;
/** As the courier does it: a dry run first. */
const run = async (o: Order, sig: Hex) => {
  const { result } = await client.simulateContract({ address: factory, abi: factoryAbi, functionName: "deployAndExecute", args: args(o, sig) });
  return { done: result, ...(await force(o, sig)) };
};
const force = async (o: Order, sig: Hex, gas = 5_000_000n) => {
  const hash = await client.writeContract({ address: factory, abi: factoryAbi, functionName: "deployAndExecute", args: args(o, sig), gas });
  return { receipt: await mined(client, hash) };
};
const used = (leaf: number) => client.readContract({ address: nest, abi: nestAbi, functionName: "used", args: [leaf] });
const sign = (leaf: number, o: Order) => signOrder(key, leaf, nest, 56, o);

beforeAll(async () => {
  ({ client, stop } = await startAnvil(8641));
  factory = await deployFactory(client);
  nest = nestAddress(factory, k);
  await client.setBalance({ address: nest, value: parseEther("1") });
}, 30_000);
afterAll(() => stop());
beforeEach(async () => {
  if (snapshot) await client.revert({ id: snapshot });
  snapshot = await client.snapshot();
});

describe("vault address", () => {
  it("is the same offline and on chain", async () => {
    expect(await client.readContract({ address: factory, abi: factoryAbi, functionName: "nestOf", args: [k.id, k.root] })).toBe(nest);
  });
  it("the digest is the same offline and on chain, and the clone stores the key", async () => {
    await mined(client, await client.writeContract({ address: factory, abi: factoryAbi, functionName: "deploy", args: [k.id, k.root] }));
    expect(await client.readContract({ address: nest, abi: nestAbi, functionName: "digest", args: [pay(5n) as never] })).toBe(orderDigest(nest, 56, pay(5n)));
    expect(await client.readContract({ address: nest, abi: nestAbi, functionName: "key" })).toEqual([k.id, k.root]);
  });
});

describe("signatures", () => {
  it("the first, a middle and the last leaf all pay out, and each only once", async () => {
    for (const leaf of [0, 777_777, HSS_LEAVES - 1]) {
      const sig = sign(leaf, pay(5n));
      expect((await run(pay(5n), sig)).done).toBe(true);
      expect(await used(leaf)).toBe(true);
      await expect(run(pay(5n), sig)).rejects.toThrow(/LeafAlreadyUsed/);
    }
    expect(await client.getBalance({ address: bob })).toBe(15n);
    expect(() => sign(HSS_LEAVES, pay(5n))).toThrow(/out of range/);
  }, 30_000);
  it("reject a changed recipient, amount, minimum, gas or deadline", async () => {
    const sig = sign(1, pay(5n));
    const o = pay(5n);
    for (const bad of [pay(6n), pay(5n, factory), { ...o, gains: [] }, { ...o, gains: [{ ...o.gains[0]!, least: 4n }] }, { ...o, gas: 1n }, { ...o, deadline: LATER + 1n }]) await expect(run(bad, sig)).rejects.toThrow(/InvalidSignature/);
  });
  it("reject another key, another vault and another chain", async () => {
    for (const sig of [signOrder(other, 0, nest, 56, pay(5n)), signOrder(key, 0, factory, 56, pay(5n)), signOrder(key, 0, nest, 1, pay(5n))]) await expect(run(pay(5n), sig)).rejects.toThrow(/InvalidSignature/);
  }, 30_000);
  it("reject a lower key the top key never signed", async () => {
    const mine = sign(5, pay(5n)).slice(2);
    const thief = signOrder(other, 5, nest, 56, pay(5n)).slice(2);
    const cut = 2 * (4 + 2508);
    await expect(run(pay(5n), `0x${mine.slice(0, cut)}${thief.slice(cut)}`)).rejects.toThrow(/InvalidSignature/);
  });
  it("one top leaf always signs the same thing", () => {
    const [a, b] = [key.signHSS(1024, new Uint8Array(32)), key.signHSS(1025, new Uint8Array(32).fill(1))];
    expect(a.slice(0, 4 + 2508 + 56)).toEqual(b.slice(0, 4 + 2508 + 56));
    expect(verifyHSS(key.publicKey(), new Uint8Array(32), a)).toBe(true);
    expect(verifyHSS(key.publicKey(), new Uint8Array(32), b)).toBe(false);
  });
  it("reject an expired order", async () => {
    const o = { ...pay(5n), deadline: 1n };
    await expect(run(o, sign(0, o))).rejects.toThrow(/Expired/);
  });
});

describe("an order that fails", () => {
  it("moves nothing, but uses up its leaf, so a public signature is never left open", async () => {
    const o = order([...pay(5n).calls, ...pay(parseEther("2")).calls]);
    const { done, receipt } = await run(o, sign(9, o));
    expect(done).toBe(false);
    expect(receipt.status).toBe("success");
    expect(await client.getBalance({ address: bob })).toBe(0n);
    expect(await used(9)).toBe(true);
  });
  it("cannot be forced by a submitter who sends too little gas", async () => {
    const o = { ...pay(5n), gas: 1_500_000n };
    const sig = sign(10, o);
    const { receipt } = await force(o, sig, 1_900_000n);
    expect(receipt.status).toBe("reverted");
    expect((await run(o, sig)).done).toBe(true);
  });
  it("nobody else can reach the calls without a signature", async () => {
    await mined(client, await client.writeContract({ address: factory, abi: factoryAbi, functionName: "deploy", args: [k.id, k.root] }));
    await expect(client.simulateContract({ address: nest, abi: nestAbi, functionName: "run", args: [pay(5n).calls as never, []] })).rejects.toThrow();
  });
});

describe("minimum arrival", () => {
  let token: Address;
  let swap: Address;
  const mint = async (to: Address, n: bigint) => mined(client, await client.writeContract({ address: token, abi: parseAbi(["function mint(address,uint256)"]), functionName: "mint", args: [to, n] }));
  const balance = (a: Address) => client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [a] });
  beforeEach(async () => {
    token = await deployTestContract(client, "Mocks", "SilentToken");
    swap = await deployTestContract(client, "Mocks", "BadSwap", [token]);
    await mint(nest, 100n);
    await mint(swap, 1000n);
  });
  const viaSwap = (to: Address, out: bigint): Call => ({ to: swap, value: 0n, data: encodeFunctionData({ abi: parseAbi(["function swap(address,uint256)"]), functionName: "swap", args: [to, out] }) });

  it("stops a token that says no without failing", async () => {
    await mined(client, await client.writeContract({ address: token, abi: parseAbi(["function pause()"]), functionName: "pause" }));
    const o = order([transferCall(token, bob, 100n)], [{ token, holder: bob, least: 100n }]);
    expect((await run(o, sign(20, o))).done).toBe(false);
    expect(await balance(nest)).toBe(100n);
  });
  it("undoes a swap that delivers too little or to someone else", async () => {
    const gains: Gain[] = [{ token, holder: bob, least: 90n }];
    const thief: Address = "0x00000000000000000000000000000000000bad01";
    for (const [i, bad] of [viaSwap(bob, 89n), viaSwap(thief, 100n)].entries()) {
      const o = order([transferCall(token, swap, 100n), bad], gains);
      expect((await run(o, sign(30 + i, o))).done).toBe(false);
      expect(await balance(nest)).toBe(100n);
      expect(await balance(thief)).toBe(0n);
    }
    const good = order([transferCall(token, swap, 100n), viaSwap(bob, 90n)], gains);
    expect((await run(good, sign(33, good))).done).toBe(true);
    expect(await balance(bob)).toBe(90n);
  }, 30_000);
  it("money the receiver already had does not count", async () => {
    await mint(bob, 500n);
    const o = order([], [{ token, holder: bob, least: 1n }]);
    expect((await run(o, sign(40, o))).done).toBe(false);
  });
});
