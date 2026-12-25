/** The guards right before the refill wallet signs a deposit, and right after a public exit. Every other unit test plays `shield` and `takeOutInPublic`. */
import { PP_ROUTER_DEPOSIT_ABI } from "@0xbow/privacy-pools-v2-sdk";
import { type Address, type Hex, encodeAbiParameters, encodeEventTopics, encodeFunctionData, erc20Abi, parseEther, toHex } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { poolAbi } from "../src/core/abi.ts";
import { POOL, PP_USDT, PP_USDT_ROUTER, PP_USDT_ZAP, USDT } from "../src/core/config.ts";
import { screened, sharesToUsdt, shield, takeOutInPublic } from "../src/core/flows.ts";
import * as pools from "../src/core/pool.ts";
import { Unconfirmed } from "../src/core/tx.ts";

vi.mock("../src/core/pool.ts", { spy: true });
const ME: Address = "0x00000000000000000000000000000000000000D1";
const THIEF: Address = "0x00000000000000000000000000000000000000bd";
const HASH = `0x${"ab".repeat(32)}` as Hex;
const NOTE = toHex(77, { size: 32 });
const usdt = parseEther("25");
const shares = ((usdt - 25n * 10n ** 12n) * 1000n) / 1006n;
const log = (o: { address?: Address; note?: bigint; asset?: Address; value?: bigint } = {}) => ({ address: o.address ?? POOL.poolVault, topics: encodeEventTopics({ abi: poolAbi, eventName: "Deposited", args: { asset: o.asset ?? PP_USDT, caller: PP_USDT_ROUTER } }), data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [o.note ?? BigInt(NOTE), o.value ?? shares]) });
const approve = (spender: Address, n: bigint, to: Address = USDT) => ({ to, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, n] }) });

let sent: { to: string; data?: string; value?: unknown }[];
let steps: string[];
let busy: boolean;
const soon = () => new Promise<void>((r) => setTimeout(r, 5));
/** `built`: what differs in the deposit that the SDK builds. `wrote`: what the pool writes down. */
function pool(o: { cap?: bigint; note?: bigint; token?: Address; amount?: bigint; to?: Address; value?: bigint; approvals?: object[]; wrote?: object[]; has?: bigint; relayer?: null; lost?: boolean; addNotes?: () => Promise<void> } = {}) {
  const proof = { pA: [1n, 2n], pB: [[1n, 2n], [3n, 4n]], pC: [1n, 2n], pubSignals: [o.note ?? BigInt(NOTE), BigInt(o.token ?? PP_USDT), o.amount ?? shares, 5n] };
  const data = encodeFunctionData({ abi: PP_ROUTER_DEPOSIT_ABI, functionName: "depositExactShares", args: [proof, { hint: HASH, data: "0x" }, "0x", o.cap ?? usdt] } as never);
  const deposit = {
    sizeSharesForBudget: async (b: bigint) => ({ shares, maxUnderlyingIn: b }),
    prepareYieldDeposit: vi.fn(async () => ({ approvalTxs: o.approvals ?? [approve(PP_USDT_ROUTER, usdt)], depositTx: { to: o.to ?? PP_USDT_ROUTER, data, value: o.value ?? 0n }, pendingNote: { commitment: NOTE } })),
  };
  const chain = {
    readContract: async ({ functionName }: { functionName: string }) => (functionName === "balanceOf" ? (o.has ?? usdt) : (shares * 1006n) / 1000n),
    waitForTransactionReceipt: async () => (o.lost ? Promise.reject(new Error("timeout")) : { logs: o.wrote ?? [log()] }),
  };
  // Everything takes a moment, so a forgotten await shows.
  const send = async (tx: (typeof sent)[number], onSent?: (h: Hex, n: number) => unknown) => {
    if (busy) throw new Error("two at once");
    busy = true;
    await onSent?.(HASH, 4);
    await soon();
    [busy] = [false, sent.push(tx)];
    return HASH;
  };
  return { session: { yieldFor: () => ({ deposit }), addNotes: o.addNotes ?? (async () => {}) }, chain, send, address: ME, relayer: o.relayer === null ? null : {} } as never;
}
beforeEach(() => {
  [sent, steps, busy] = [[], [], false];
  vi.clearAllMocks();
  vi.mocked(pools.assertMyKeystore).mockResolvedValue();
  vi.mocked(pools.assertSealed).mockResolvedValue();
});

describe("a deposit", () => {
  it("goes out as it was asked for, in the order allow, deposit, with a break and the note written down before", async () => {
    const wrote: unknown[] = [];
    const pause = vi.fn(async () => (await soon(), void steps.push("pause")));
    expect(await shield(pool(), usdt, { onStep: (s) => steps.push(s), pause, onSent: async (...a) => (await soon(), void wrote.push(a, sent.length)) })).toBe(HASH);
    expect(sent.map((t) => t.to)).toEqual([USDT, PP_USDT_ROUTER]);
    expect(steps).toEqual(["proof", "allow", "pause", "deposit"]);
    expect(wrote).toEqual([[HASH, 4, NOTE], 1]);
    // Before the proof and once more right before the money goes: keys can change while a proof is made.
    expect(pools.assertMyKeystore).toHaveBeenCalledTimes(2);
    expect(pools.assertSealed).toHaveBeenCalledTimes(2);
    // An older, smaller allowance is set to 0 first.
    sent = [];
    await shield(pool({ approvals: [approve(PP_USDT_ROUTER, 0n), approve(PP_USDT_ROUTER, usdt)] }), usdt);
    expect(sent).toHaveLength(3);
  });
  it.each<[string, Parameters<typeof pool>[0], string]>([
    ["takes more than was asked for", { cap: usdt + 1n }, "not built as asked"],
    ["makes another note than the one that is written down", { note: 78n }, "not built as asked"],
    ["is in another kind of money", { token: USDT }, "not built as asked"],
    ["has another size", { amount: shares - 1n }, "not built as asked"],
    ["goes to another contract", { to: THIEF }, "does not expect"],
    ["carries BNB", { value: 1n }, "does not expect"],
    ["lets another contract take the USDT", { approvals: [approve(THIEF, usdt)] }, "allowance was not built as asked"],
    ["lets the router take more than this", { approvals: [approve(PP_USDT_ROUTER, 2n ** 256n - 1n)] }, "allowance was not built as asked"],
    ["allows something about another token", { approvals: [approve(PP_USDT_ROUTER, usdt, PP_USDT)] }, "does not expect"],
    ["is larger than what the wallet has", { has: usdt - 1n }, "too little USDT"],
    ["belongs to a session that can only take out", { relayer: null }, "only take money out"],
  ])("is not signed, nor its allowance, when it %s", async (_, o, why) => {
    await expect(shield(pool(o), usdt)).rejects.toThrow(why);
    expect(sent).toEqual([]);
  });
  it("proves nothing and sends nothing under keys that the pool does not know, or that lie open on the chain", async () => {
    for (const guard of [pools.assertMyKeystore, pools.assertSealed]) {
      vi.mocked(guard as () => Promise<void>).mockImplementationOnce(async () => (await soon(), Promise.reject(new Error("other keys"))));
      await expect(shield(pool(), usdt, { onStep: (s) => steps.push(s) })).rejects.toThrow("other keys");
      expect([steps, sent]).toEqual([[], []]);
    }
  });
  it("stops between the allowance and the deposit when another key stands on the chain by then", async () => {
    for (const guard of [pools.assertMyKeystore, pools.assertSealed]) {
      sent = [];
      vi.mocked(guard as () => Promise<void>).mockResolvedValueOnce().mockRejectedValueOnce(new Error("other keys"));
      await expect(shield(pool(), usdt)).rejects.toThrow("other keys");
      expect(sent.map((t) => t.to)).toEqual([USDT]);
    }
  });
  it("counts only when the pool itself has written it down", async () => {
    for (const wrote of [[], [log({ address: THIEF })], [log({ note: 78n })], [log({ asset: USDT })], [log({ value: shares - 1n })]]) await expect(shield(pool({ wrote }), usdt)).rejects.toThrow("did not record your deposit. Do not deposit again");
    await expect(shield(pool({ lost: true }), usdt)).rejects.toBeInstanceOf(Unconfirmed);
    // It is made by then, whatever the SDK says about its own list.
    expect(await shield(pool({ addNotes: () => Promise.reject(new Error("no")) }), usdt)).toBe(HASH);
  });
});

/** A note of 20 shares that leaves in public. `loose`: the shares that lie in the wallet after the exit, when the last step has failed. */
function leaving(o: { status?: string; token?: Address; wrote?: object[]; pays?: bigint; loose?: bigint | null; scan?: Error; fails?: Error; unseen?: boolean } = {}) {
  const value = parseEther("20");
  const out = (n: { address?: Address; note?: bigint; value?: bigint; who?: Address } = {}) => ({ address: n.address ?? POOL.poolVault, topics: encodeEventTopics({ abi: poolAbi, eventName: "Ragequit", args: { ragequitter: n.who ?? ME, asset: PP_USDT } }), data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }], [n.value ?? value, n.note ?? BigInt(NOTE), 1n, 2n]) });
  const got = { address: USDT, topics: encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args: { from: THIEF, to: ME } }), data: encodeAbiParameters([{ type: "uint256" }], [value]) };
  const did: string[] = [];
  let looks = 0;
  let status = "ACTIVE";
  const session = {
    // What stands on the list before this look is old.
    discoverNotes: async () => { looks++; await soon(); if (o.scan) throw o.scan; status = o.status ?? status; },
    exportAccount: async () => ({ notes: [{ commitment: NOTE, tokenId: o.token ?? PP_USDT, value: toHex(value), status }] }),
    prepareRageQuit: async (x: { commitment: Hex }) => (await soon(), did.push("proves"), { proof: x.commitment }),
    executeRageQuit: async (x: { proof?: Hex }) => (await soon(), did.push(x.proof === NOTE ? "leaves" : "leaves without a proof"), { txHash: HASH }),
  };
  const chain = {
    readContract: async ({ functionName }: { functionName: string }) => (functionName === "balanceOf" ? (o.loose === null ? Promise.reject(new Error("down")) : (o.loose ?? value)) : functionName === "allowance" ? value : value),
    simulateContract: async () => { if (o.fails) throw o.fails; return { result: o.pays ?? value }; },
    waitForTransactionReceipt: async () => (o.unseen && did.includes("redeems") ? Promise.reject(new Error("timeout")) : { logs: did.includes("redeems") ? [got] : (o.wrote ?? [out()]) }),
  };
  const send = async (tx: { to: string }) => (await soon(), did.push(tx.to === PP_USDT_ZAP ? "redeems" : "allows"), HASH);
  return { did, out, looks: () => looks, pool: { session, chain, send, address: ME } as never };
}
describe("a public exit", () => {
  it("takes the note out and turns it into USDT, also when nobody can look at the pool any more", async () => {
    const a = leaving({ scan: new Error("down") });
    expect(await takeOutInPublic(a.pool, NOTE)).toBe(HASH);
    expect(a.did).toEqual(["proves", "leaves", "redeems"]);
    const b = leaving();
    const said: string[] = [];
    await takeOutInPublic(b.pool, NOTE, (s) => said.push(s), () => said.push("out"));
    expect(said).toEqual(["proof", "leave", "out", "redeem"]);
    expect(b.looks()).toBe(1);
  });
  it("makes no proof for a note that is gone, or that nobody knows, or under keys that the pool does not know", async () => {
    for (const o of [{ status: "SPENT" }, { status: "EXITED" }, { token: USDT }]) {
      const a = leaving(o);
      await expect(takeOutInPublic(a.pool, NOTE)).rejects.toThrow("no longer in the pool");
      expect(a.did).toEqual([]);
    }
    await expect(takeOutInPublic(leaving().pool, toHex(1, { size: 32 }))).rejects.toThrow("no longer in the pool");
    vi.mocked(pools.assertMyKeystore).mockRejectedValueOnce(new Error("other keys"));
    const a = leaving();
    await expect(takeOutInPublic(a.pool, NOTE)).rejects.toThrow("other keys");
    expect(a.did).toEqual([]);
  });
  it("counts only when the pool itself has written it down", async () => {
    const { out } = leaving();
    for (const wrote of [[], [out({ address: THIEF })], [out({ note: 1n })], [out({ value: 1n })], [out({ who: THIEF })]]) {
      const a = leaving({ wrote });
      const left = vi.fn();
      await expect(takeOutInPublic(a.pool, NOTE, undefined, left)).rejects.toThrow("did not record this withdrawal");
      expect(left).not.toHaveBeenCalled();
      expect(a.did).toEqual(["proves", "leaves"]);
    }
  });
  it("says where the money is when only the last step has failed, and what that step needs", async () => {
    const left = vi.fn();
    await expect(takeOutInPublic(leaving({ fails: new Error("paused") }).pool, NOTE, undefined, left)).rejects.toThrow("One step is left");
    expect(left).toHaveBeenCalledOnce();
    for (const loose of [parseEther("20"), null]) await expect(takeOutInPublic(leaving({ fails: new Error("paused"), loose }).pool, NOTE)).rejects.toThrow("has left the pool and is in your wallet as ppUSDT");
    await expect(takeOutInPublic(leaving({ fails: new Error("insufficient funds for gas") }).pool, NOTE)).rejects.toThrow("too little BNB");
    // Sent, and nobody has seen it land: that is not "one step is left", which would send it twice.
    await expect(takeOutInPublic(leaving({ unseen: true }).pool, NOTE)).rejects.toBeInstanceOf(Unconfirmed);
    // The shares are gone, so it was turned into something: the error itself says more.
    await expect(takeOutInPublic(leaving({ fails: new Error("paused"), loose: 0n }).pool, NOTE)).rejects.toThrow("paused");
  });
});

describe("shares into USDT", () => {
  const paid = (o: { token?: Address; to?: Address; value?: bigint } = {}) => ({ address: o.token ?? USDT, topics: encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args: { from: THIEF, to: o.to ?? ME } }), data: encodeAbiParameters([{ type: "uint256" }], [o.value ?? 1000n]) });
  it("asks for the payout only once the allowance stands", async () => {
    const did: string[] = [];
    await sharesToUsdt({
      address: ME,
      send: async (tx) => (await soon(), did.push(tx.to === PP_USDT ? "allows" : "redeems"), HASH),
      chain: { readContract: async ({ functionName }: { functionName: string }) => (functionName === "allowance" ? 0n : 1000n), simulateContract: async () => (did.push("tries"), { result: 1000n }), waitForTransactionReceipt: async () => ({ logs: [paid()] }) } as never,
    }, 1000n);
    expect(did).toEqual(["allows", "tries", "redeems"]);
  });
  it("counts only USDT, and only what came to this wallet, and asks about this wallet's allowance and payout alone", async () => {
    const asked: unknown[] = [];
    const run = (logs: object[]) =>
      sharesToUsdt({
        address: ME,
        send: async () => HASH,
        chain: {
          readContract: async ({ functionName, args }: { functionName: string; args: unknown[] }) => (asked.push([functionName, ...args]), 1000n),
          simulateContract: async ({ address, account, functionName, args }: { address: string; account: string; functionName: string; args: unknown[] }) => (asked.push([address, account, functionName, ...args]), { result: 1000n }),
          waitForTransactionReceipt: async () => ({ logs }),
        } as never,
      }, 1000n);
    expect(await run([paid()])).toBe(HASH);
    expect(asked).toEqual([["previewRedeem", 1000n], ["allowance", ME, PP_USDT_ZAP], [PP_USDT_ZAP, ME, "redeemToUnderlying", 1000n, ME]]);
    expect(await run([paid({ value: 400n }), paid({ value: 600n })])).toBe(HASH);
    for (const logs of [[], [paid({ token: PP_USDT })], [paid({ to: THIEF })], [paid({ value: 900n })]]) await expect(run(logs)).rejects.toThrow("Less USDT arrived");
  });
});

it("keeps a deposit on the list that the SDK itself calls refused, whatever the pool's own lists say about the others", async () => {
  const n = (commitment: Hex) => ({ commitment, label: "0x9" as Hex, shares: 1n, time: 1, since: 1 });
  const all = { ready: [n("0x1")], waiting: [n("0x2")], refused: [n("0x3")] };
  expect(await screened(all, { refused: new Set(), asks: new Set() })).toEqual(all);
});
