/** What an offer, a price or an answer must look like before any money moves. No network. */
import { FeeCommitmentExpired, PAYOUT_ROUTING_ABI, RELAY_SWAP_ROUTING_ABI, type RelayerInfo, RelayerRejected } from "@0xbow/privacy-pools-v2-sdk";
import { readFileSync } from "node:fs";
import { type Address, type Hex, encodeAbiParameters, encodeEventTopics, encodeFunctionData, erc20Abi, parseAbi, parseEther, toHex, zeroAddress } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ASSETS, LIFI_DIAMOND, POOL, PP_USDT, RELAYER_ADDRESS, SGOV, USDT } from "../src/core/config.ts";
import { NEST_CODE, type NestReader, assertNest, assertReceiver, codeOf, submit } from "../src/core/exit.ts";
import { decodeSwap, quoteSwap, swapAbi } from "../src/core/lifi.ts";
import { insides, swapQuotes } from "../src/core/pool.ts";
import { FEEDS, costBps, leastFor, median30, mostCost, readPrices } from "../src/core/prices.ts";
import { type Attempt, OfferChanged, type PoolReader, boughtInto, checkPayout, offerBuy, partsFor, pickNotes, reach, relayOffer, settleAttempt } from "../src/core/spend.ts";

const NEST: Address = "0x00000000000000000000000000000000000b0b01";
const THIEF: Address = "0x00000000000000000000000000000000000000Bd";
const e = (n: number) => parseEther(String(n));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const step = (sendingAssetId: Address, receivingAssetId: Address, fromAmount: bigint, requiresDeposit: boolean) => ({ callTo: THIEF, approveTo: THIEF, sendingAssetId, receivingAssetId, fromAmount, callData: "0x" as Hex, requiresDeposit });
function route({ receiver = NEST, amount = e(25), minimum = 995n * 10n ** 15n, from = USDT, into = SGOV as Address } = {}) {
  const steps = [step(from, from, amount, true), step(from, into, (amount * 9975n) / 10_000n, false)];
  return encodeFunctionData({ abi: swapAbi, functionName: "swapTokensMultipleV3ERC20ToERC20", args: [toHex(1, { size: 32 }), "lifi-api", "", receiver, minimum, steps] });
}

describe("LI.FI's call data", () => {
  const want = { from: USDT, into: SGOV, receiver: NEST };
  it("reads the amount and the minimum of both swap functions", () => {
    expect(decodeSwap(route(), want)).toEqual({ amount: e(25), minimum: 995n * 10n ** 15n });
    const single = encodeFunctionData({ abi: swapAbi, functionName: "swapTokensSingleV3ERC20ToERC20", args: [toHex(1, { size: 32 }), "", "", NEST, 7n, step(USDT, SGOV, 5n, true)] });
    expect(decodeSwap(single, want)).toEqual({ amount: 5n, minimum: 7n });
  });
  it("refuses another receiver, other tokens, no minimum, unknown functions and hidden bytes", () => {
    expect(() => decodeSwap(route({ receiver: THIEF }), want)).toThrow("another receiver");
    expect(() => decodeSwap(route({ from: PP_USDT }), want)).toThrow("token to sell");
    expect(() => decodeSwap(route({ into: PP_USDT }), want)).toThrow("token to buy");
    expect(() => decodeSwap(route({ minimum: 0n }), want)).toThrow("no lower limit");
    expect(() => decodeSwap(`0xdeadbeef${route().slice(10)}`, want)).toThrow("does not know");
    expect(() => decodeSwap(`${route()}00`, want)).toThrow("does not know");
  });

  const answer = (o: { data?: Hex; minimum?: bigint; tool?: string; to?: Address; value?: string } = {}) => ({
    tool: o.tool ?? "good",
    estimate: { toAmount: String(e(1)), toAmountMin: String(o.minimum ?? 995n * 10n ** 15n), approvalAddress: LIFI_DIAMOND },
    transactionRequest: { to: o.to ?? LIFI_DIAMOND, data: o.data ?? route({ minimum: o.minimum }), value: o.value ?? "0x0", gasLimit: "0x100000", chainId: 56 },
  });
  const asked: URLSearchParams[] = [];
  const serve = (...answers: object[]) => {
    asked.length = 0;
    vi.stubGlobal("fetch", async (u: string) => {
      asked.push(new URL(u).searchParams);
      return Response.json(answers[Math.min(asked.length, answers.length) - 1]);
    });
    return quoteSwap({ ...want, holder: NEST, amount: e(25) });
  };
  it("asks for our limits and takes a good offer", async () => {
    expect(await serve(answer())).toMatchObject({ expected: e(1), minimum: 995n * 10n ** 15n, gas: 0x100000n });
    expect(Object.fromEntries(asked[0]!)).toMatchObject({ slippage: "0.005", maxPriceImpact: "0.01", denyExchanges: "fly,bitget,lifiIntentsDex", fromAmount: String(e(25)), toAddress: NEST });
    // LI.FI publishes swaps by that name.
    expect(asked[0]!.has("integrator")).toBe(false);
  });
  it("refuses a changed offer at once", async () => {
    await expect(serve(answer({ data: route({ receiver: THIEF }) }))).rejects.toThrow("another receiver");
    await expect(serve(answer({ data: route({ amount: e(12.5) }) }))).rejects.toThrow("another amount");
    await expect(serve(answer({ data: route({ minimum: 1n }) }))).rejects.toThrow("differs from its own offer");
    await expect(serve(answer({ minimum: 1n }))).rejects.toThrow("too loose");
    await expect(serve(answer({ to: THIEF }))).rejects.toThrow("another contract");
    await expect(serve(answer({ value: "0x1" }))).rejects.toThrow("request for BNB");
    await expect(serve({})).rejects.toThrow("incomplete");
    expect(asked).toHaveLength(1);
  });
  it("asks for another route when it cannot read one, and gives up after three", async () => {
    const odd = (tool: string) => answer({ data: "0x12345678", tool });
    await serve(odd("one"), odd("two"), answer());
    expect(asked.map((p) => p.get("denyExchanges"))).toEqual(["fly,bitget,lifiIntentsDex", "fly,bitget,lifiIntentsDex,one", "fly,bitget,lifiIntentsDex,one,two"]);
    await expect(serve(odd("one"), odd("two"), odd("three"))).rejects.toThrow("does not know");
    expect(asked).toHaveLength(3);
  });
});

/** A chain that answers from a list. */
const HEAD = 1000n;
const now = () => BigInt(Math.floor(Date.now() / 1000));
type Answers = Record<string, (address: Address, args: readonly any[]) => unknown>;
function chain(o: Answers = {}): PoolReader & NestReader {
  const live: Answers = {
    getCurrentBlockTimestamp: () => now(),
    getSValue: () => [1031n * 10n ** 15n, false],
    decimals: () => 8,
    description: (a) => Object.values(FEEDS).find((f) => f.address === a)!.description,
    latestRoundData: (a) => [1n, ({ [FEEDS.usdt.address]: 1n, [FEEDS.btcb.address]: 90_000n, [FEEDS.wbnb.address]: 900n, [FEEDS.xaut.address]: 4_000n } as Record<string, bigint>)[a]! * 10n ** 8n, now(), now(), 1n],
    previewRedeem: (_, [shares]) => (shares * 1006n) / 1000n,
    balanceOf: () => 0n,
    ...o,
  };
  const one = ({ address, functionName, args = [] }: any) => {
    if (!live[functionName]) throw new Error(`not expected: ${functionName}`);
    return live[functionName](address, args);
  };
  return {
    multicall: async ({ contracts, allowFailure }: any) =>
      contracts.map((c: any) => {
        if (!allowFailure) return one(c);
        try {
          return { status: "success", result: one(c) };
        } catch (error) {
          return { status: "failure", error };
        }
      }),
    readContract: async (c: any) => one(c),
    getLogs: async () => live.logs?.(zeroAddress, []) ?? [],
    getTransactionReceipt: async ({ hash }: any) => one({ functionName: "receipt", args: [hash] }),
    getCode: async ({ address }: any) => live.code?.(address, []),
    getBlockNumber: async () => HEAD,
    getBlock: async () => ({ number: HEAD, timestamp: live.time ? live.time(zeroAddress, []) : now() }),
  } as never;
}

it("shares the pool's name with LI.FI, except for T-bills, which go under our own", async () => {
  const names: (string | null)[] = [];
  vi.stubGlobal("fetch", async (u: string | URL) => (names.push(new URL(u).searchParams.get("integrator")), Response.json({ message: "none" }, { status: 404 })));
  for (const { address } of Object.values(ASSETS)) await swapQuotes.getSwapQuote({ fromChainId: 56, toChainId: 56, fromToken: USDT, toToken: address, fromAddress: NEST, amount: "1", amountType: "from" } as never).catch(() => {});
  expect(new Set(names)).toEqual(new Set(["hornbill", "privacy-pools-v2"]));
  expect(names[Object.keys(ASSETS).indexOf("sgov")]).toBe("hornbill");
});

describe("prices", () => {
  const round = (feed: Address, answer: bigint, age = 0n) => ({ latestRoundData: (a: Address) => (a === feed ? [1n, answer, 0n, now() - age, 1n] : [1n, 10n ** 8n, 0n, now(), 1n]) });
  it("reads all of them in one go", async () => {
    expect(await readPrices(chain())).toEqual({ usdt: 10n ** 8n, asset: { sgov: (10047500000n * 1031n) / 1000n, xaut: 3980n * 10n ** 8n, btcb: 90_000n * 10n ** 8n, wbnb: 900n * 10n ** 8n } });
  });
  it("has no price for what is old, odd, unread or paused", async () => {
    const btc = FEEDS.btcb.address;
    for (const o of [round(btc, 90_000n * 10n ** 8n, 3700n), round(btc, 90_000n * 10n ** 8n, -400n), round(btc, 0n), round(btc, -5n), round(btc, 9n * 10n ** 8n)]) expect((await readPrices(chain(o))).asset.btcb).toBeNull();
    expect((await readPrices(chain({ decimals: (a) => (a === btc ? 18 : 8) }))).asset).toMatchObject({ btcb: null, wbnb: 900n * 10n ** 8n });
    const swapped = (a: Address) => (a === btc ? "BNB / USD" : Object.values(FEEDS).find((f) => f.address === a)!.description);
    expect((await readPrices(chain({ description: swapped }))).asset.btcb).toBeNull();
    for (const s of [[10n ** 18n, true], [0n, false], [3n * 10n ** 18n, false]]) expect((await readPrices(chain({ getSValue: () => s }))).asset.sgov).toBeNull();
  });
  it("a node stuck in the past does not make an old price new", async () => {
    const old = now() - 7200n;
    await expect(readPrices(chain({ getCurrentBlockTimestamp: () => old, latestRoundData: () => [1n, 10n ** 8n, 0n, old, 1n] }))).rejects.toThrow("price of USDT");
  });
  it("stops when USDT is not close to a dollar", async () => {
    for (const p of [97_000_000n, 103_000_000n]) await expect(readPrices(chain(round(FEEDS.usdt.address, p)))).rejects.toThrow("has not moved");
    await expect(readPrices(chain({ getCurrentBlockTimestamp: () => { throw new Error("down"); } }))).rejects.toThrow("price of USDT");
  });
  it("counts the worse side, and leastFor is the exact edge of the limit", async () => {
    const p = await readPrices(chain());
    expect(costBps(p, { token: "usdt", amount: e(90_000) }, { token: "btcb", amount: e(1) })).toBe(0);
    expect(costBps(p, { token: "usdt", amount: e(100) }, { token: "btcb", amount: e(0.0011) })).toBe(100);
    expect(costBps(p, { token: "usdt", amount: e(100) }, { token: "btcb", amount: e(0.0011) }, e(1))).toBe(0);
    // Gold counts for 0.5% less when it is bought, and for 0.5% more when it is sold.
    expect(costBps(p, { token: "usdt", amount: e(3980) }, { token: "xaut", amount: 1_000_000n })).toBe(50);
    expect(costBps(p, { token: "xaut", amount: 1_000_000n }, { token: "usdt", amount: e(3980) })).toBe(50);
    for (const [from, into, amount] of [["usdt", "xaut", e(25)], ["xaut", "sgov", 7_000n], ["wbnb", "usdt", e(0.03)]] as const) {
      const limit = mostCost(from, into);
      const least = leastFor(p, { token: from, amount }, into, limit)!;
      expect(costBps(p, { token: from, amount }, { token: into, amount: least })).toBeLessThanOrEqual(limit);
      expect(costBps(p, { token: from, amount }, { token: into, amount: least - 1n })).toBeGreaterThan(limit);
    }
    expect(costBps({ ...p, asset: { ...p.asset, btcb: null } }, { token: "usdt", amount: 1n }, { token: "btcb", amount: 1n })).toBeNull();
  });
  it("finds the middle of 30 days, and nothing when the history is short", async () => {
    // A round every hour; the price is 60,000 + the age in days.
    const start = now();
    const newest = (3n << 64n) + 2000n;
    const at = (id: bigint) => {
      const age = newest - id;
      return [id, (60_000n + (age * 3600n) / 86_400n) * 10n ** 8n, 0n, start - age * 3600n, id];
    };
    const history = (rounds: bigint) => chain({ latestRoundData: () => at(newest), getRoundData: (_, [id]) => { if (newest - id > rounds) throw new Error("No data present"); return at(id); } });
    expect(await median30(history(5000n), "btcb")).toBe(60_015n * 10n ** 8n);
    expect(await median30(history(200n), "btcb")).toBeNull();
    expect(await median30(history(5000n), "sgov")).toBeNull();
  });
});

const relayer: RelayerInfo = { url: "http://relayer", name: "x", status: "active", chainId: 56, chainType: "evm", address: RELAYER_ADDRESS, processorAddress: POOL.relay };
const SHARES = e(25);
/** 25 shares are 25.15 USDT; the fee is 0.07 shares. At 103.59 USD, 0.24 SGOVon are worth 24.86 USD. */
function purchase(change: Record<string, unknown> = {}, o: { data?: Hex; fee?: bigint; minimum?: bigint; expires?: number } = {}) {
  const fee = o.fee ?? e(0.07);
  const minimum = o.minimum ?? e(0.24);
  const swapped = (((SHARES - fee) * 1006n) / 1000n * 9970n) / 10_000n;
  const swapCalldata = o.data ?? route({ amount: swapped, minimum });
  const routing = {
    swapTarget: LIFI_DIAMOND, approvalAddress: LIFI_DIAMOND, outputToken: SGOV, recipient: NEST, feeRecipient: THIEF, fallbackAddress: NEST, dustRecipient: NEST,
    feeAmount: fee, minOutputAmount: minimum, nativeGas: 0n, swapValue: 0n, gasSwapMaxInput: 0n, gasSwapCalldata: "0x", swapCalldata,
    dustRescue: { chainId: 0n, tokenId: zeroAddress, isCanonical: false, spendingPubKey: "0x", viewingPubKey: "0x" }, ...change,
  };
  const feeCommitment = { data: encodeAbiParameters(RELAY_SWAP_ROUTING_ABI, [routing] as never), asset: PP_USDT, amountSent: String(SHARES), feeAmount: String(fee), expiration: o.expires ?? Date.now() + 120_000 };
  return { selectedQuote: { relayerInfo: relayer, quote: { feeAmount: String(fee), feeCommitment } }, swapCalldata, minOutputAmount: toHex(minimum), feeAmount: String(fee), netAmount: toHex(SHARES - fee), estimatedOutput: String((minimum * 1000n) / 995n), swapTarget: LIFI_DIAMOND, approvalAddress: LIFI_DIAMOND, dustRecipient: NEST };
}
const NOTE = toHex(7, { size: 32 });
const TX = toHex(99, { size: 32 });
/** What the proof makes, and the number that shows NOTE as spent. */
const MADE = toHex(555, { size: 32 });
const nullifierOf = (c: Hex) => BigInt(c) + 1000n;
interface Note { status: string; spentAtBlock?: Hex; value: string }
function account(quotes: object[], relay: (n: Note) => Promise<unknown> = async () => { throw new Error("not expected"); }) {
  const note = { commitment: NOTE, label: "0x9" as Hex, txHash: "0x00" as Hex, tokenId: PP_USDT, value: String(e(50)), status: "ACTIVE", spentAtBlock: undefined as Hex | undefined };
  const hands: { before: ((made: Hex[]) => void) | null } = { before: null };
  const notes = [note];
  const session = {
    exportAccount: async () => ({ notes }),
    discoverNotes: vi.fn(async (): Promise<unknown> => []),
    prepareSwapQuote: vi.fn(async () => (quotes.length > 1 ? quotes.shift() : quotes[0])),
    relayWithdrawAndSwap: vi.fn(async () => (hands.before!([MADE]), relay(note))),
  };
  insides.set(session, { hands, nullifierOf });
  return { note, notes, session: session as unknown as Parameters<typeof offerBuy>[0]["session"], spies: session };
}
const buy = (quote: object, client = chain()) => offerBuy({ session: account([quote]).session, relayer, client, nest: NEST, asset: "sgov", shares: SHARES });

describe("an offer to buy", () => {
  it("adds up", async () => {
    const o = await buy(purchase());
    expect(o).toMatchObject({ kind: "buy", asset: "sgov", to: NEST, shares: SHARES, paidUsdt: e(25.15), feeUsdt: e(0.07042), minimum: e(0.24), inputs: [NOTE] });
    // 25.15 less 0.0752 unswapped and 24.795 (0.24 x 103.59 less 0.27%) is 0.28, or 1.113%.
    expect(o.costBps).toBe(112);
  });
  it("is refused when any bound field is not ours", async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ recipient: THIEF }, "another receiver"], [{ dustRecipient: THIEF }, "another receiver"], [{ outputToken: PP_USDT }, "another token"], [{ swapTarget: THIEF }, "unknown swap contract"], [{ approvalAddress: THIEF }, "unknown swap contract"],
      [{ nativeGas: 1n }, "extra steps"], [{ swapValue: 1n }, "extra steps"], [{ gasSwapMaxInput: 1n }, "extra steps"], [{ gasSwapCalldata: "0x00" }, "extra steps"], [{ feeAmount: 1n }, "two different fees"], [{ feeRecipient: zeroAddress }, "two different fees"],
      [{ minOutputAmount: 1n }, "lower limits"], [{ swapCalldata: "0x00" }, "another swap"],
    ];
    for (const [change, why] of cases) await expect(buy(purchase(change)), JSON.stringify(Object.keys(change))).rejects.toThrow(why);
    await expect(buy(purchase({}, { data: route({ receiver: THIEF, minimum: e(0.24) }) }))).rejects.toThrow("another receiver");
    await expect(buy(purchase({}, { data: "0x12345678" }))).rejects.toThrow("does not know");
    await expect(buy(purchase({}, { data: route({ amount: e(12), minimum: e(0.24) }) }))).rejects.toThrow("another amount to swap");
    await expect(buy(purchase({}, { data: route({ amount: e(26), minimum: e(0.24) }) }))).rejects.toThrow("another amount to swap");
  });
  it("is refused with a greedy fee, a bad price or no price", async () => {
    await expect(buy(purchase({}, { fee: e(20) }))).rejects.toThrow("fee of 20.12 USDT");
    await expect(buy(purchase({}, { fee: e(0.13) }))).rejects.toThrow("too much for this amount");
    await expect(buy(purchase({}, { minimum: e(0.12) }))).rejects.toThrow("too much. Your money is still in the pool");
    await expect(buy(purchase(), chain({ getSValue: () => [10n ** 18n, true] }))).rejects.toThrow("no independent price");
    await expect(buy(purchase(), chain({ previewRedeem: (_, [s]) => s * 2n }))).rejects.toThrow("price for one share");
  });
});

describe("handing it over", () => {
  const events = parseAbi(["event Transacted(uint256[] outputCommitments, uint256[] nullifierHashes, address indexed asset, uint256 withdrawnValue, address indexed caller)"]);
  const receipt = (got: bigint, to = NEST, made = MADE, blockNumber = 5n) => ({
    status: "success",
    blockNumber,
    logs: [
      { address: POOL.poolVault, topics: encodeEventTopics({ abi: events, eventName: "Transacted", args: { asset: PP_USDT, caller: THIEF } }), data: encodeAbiParameters([{ type: "uint256[]" }, { type: "uint256[]" }, { type: "uint256" }], [[BigInt(made)], [nullifierOf(NOTE)], SHARES]) },
      { address: SGOV, topics: encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args: { from: LIFI_DIAMOND, to } }), data: toHex(got, { size: 32 }) },
    ],
  });
  let saved: (Attempt | null)[];
  const save = (a: Attempt | null) => void saved.push(a);
  beforeEach(() => {
    saved = [];
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  const settled = async <T>(p: Promise<T>) => {
    p.catch(() => {});
    await vi.advanceTimersByTimeAsync(60_000);
    return p;
  };

  it("is done when the notes are spent and the asset arrived", async () => {
    const client = chain({ receipt: () => receipt(e(0.2405)) });
    const { session, spies } = account([purchase()], async (n) => ((n.status = "SPENT"), { txHash: TX }));
    const offer = await offerBuy({ session, relayer, client, nest: NEST, asset: "sgov", shares: SHARES });
    expect(await settled(relayOffer({ session, client, offer, save }))).toEqual({ state: "done", txHash: TX, received: e(0.2405) });
    expect(saved[0]).toMatchObject({ kind: "buy", asset: "sgov", inputs: [NOTE], shares: String(SHARES), minimum: String(e(0.24)) });
    // What tells this move from every other is on disk before the relayer has it.
    expect(saved[0]!.outputs).toBeUndefined();
    expect(saved[1]!.outputs).toEqual([MADE]);
    expect(JSON.parse(JSON.stringify(saved[0]))).toEqual(saved[0]);
    expect(saved.at(-1)).toBeNull();
    expect(spies.relayWithdrawAndSwap).toHaveBeenCalledOnce();
  });
  it("a lost answer is looked up by the notes, not bought again", async () => {
    const client = chain({ receipt: () => receipt(e(0.2405)), logs: () => [{ transactionHash: TX }] });
    const { session, spies } = account([purchase()], async (n) => { Object.assign(n, { status: "SPENT", spentAtBlock: "0x5" }); throw new RelayerRejected("HTTP 504"); });
    const offer = await offerBuy({ session, relayer, client, nest: NEST, asset: "sgov", shares: SHARES });
    expect(await settled(relayOffer({ session, client, offer, save }))).toMatchObject({ state: "done", txHash: TX });
    expect(spies.relayWithdrawAndSwap).toHaveBeenCalledOnce();
    await expect(offerBuy({ session, relayer, client, nest: NEST, asset: "sgov", shares: SHARES, inputs: [NOTE] })).rejects.toThrow("may have gone through");
  });
  it("stays open while nothing is certain, and the same notes can be tried again", async () => {
    const client = chain();
    const { session, note } = account([purchase()], async () => { throw new RelayerRejected("HTTP 504"); });
    const offer = await offerBuy({ session, relayer, client, nest: NEST, asset: "sgov", shares: SHARES });
    const r = await settled(relayOffer({ session, client, offer, save }));
    expect(r.state).toBe("open");
    const attempt = saved.at(-1)!;
    expect(attempt).not.toBeNull();
    expect(await settleAttempt({ session, client, attempt })).toBe("unspent");
    note.status = "SPENT";
    expect(await settleAttempt({ session, client, attempt })).toBe("open");
    // Whatever else the nest holds says nothing about this move.
    expect(await settleAttempt({ session, client: chain({ balanceOf: () => e(0.24) }), attempt })).toBe("open");
    // Its own transaction, and nothing came of it.
    expect(await settleAttempt({ session, client: chain({ receipt: () => receipt(e(0.24), THIEF) }), attempt: { ...attempt, txHash: TX } })).toBe("lost");
    expect(await settleAttempt({ session, client: chain({ receipt: () => receipt(e(0.24)) }), attempt: { ...attempt, txHash: TX } })).toBe("done");
    expect(await settleAttempt({ session: { ...session, discoverNotes: async () => { throw new Error("down"); } } as never, client, attempt })).toBe("open");
    await expect(relayOffer({ session, client, offer: { ...offer, inputs: [toHex(8)] }, save, retryOf: attempt })).rejects.toThrow("still open");
  });
  it("an error before the hand-over leaves nothing open, but keeps an older open try", async () => {
    const client = chain();
    const { session } = account([purchase()], async () => { throw new FeeCommitmentExpired("late"); });
    const offer = await offerBuy({ session, relayer, client, nest: NEST, asset: "sgov", shares: SHARES });
    await expect(settled(relayOffer({ session, client, offer, save }))).rejects.toThrow("needs longer");
    expect(saved.at(-1)).toBeNull();
    const older = { ...saved[0]!, outputs: [toHex(44, { size: 32 })], minimum: "3" };
    await expect(settled(relayOffer({ session, client, offer, save, retryOf: older }))).rejects.toThrow("needs longer");
    expect(saved.at(-1)).toBe(older);
    // The first try may still land, so its marks stay next to the new ones.
    expect(saved.at(-2)).toMatchObject({ outputs: [...older.outputs, MADE], minimum: "3" });
  });
  it("takes a new offer when the old one ran out, and asks again only if it is worse", async () => {
    const client = chain({ receipt: () => receipt(e(0.3)) });
    const late = purchase({}, { expires: Date.now() + 5_000 });
    const better = account([late, purchase({}, { minimum: e(0.23977) })], async (n) => ((n.status = "SPENT"), { txHash: TX }));
    const offer = await offerBuy({ session: better.session, relayer, client, nest: NEST, asset: "sgov", shares: SHARES });
    expect(await settled(relayOffer({ session: better.session, client, offer, save }))).toMatchObject({ state: "done" });
    expect(saved[0]!.minimum).toBe(String(e(0.23977)));

    const worse = account([purchase({}, { minimum: e(0.23975) })]);
    const changed = await relayOffer({ session: worse.session, client, offer: { ...offer, expires: 0 }, save: () => { throw new Error("nothing to save"); } }).catch((x) => x);
    expect(changed).toBeInstanceOf(OfferChanged);
    expect(changed.offer).toMatchObject({ minimum: e(0.23975), inputs: [NOTE] });
    expect(worse.spies.relayWithdrawAndSwap).not.toHaveBeenCalled();
  });
  it("is lost when another device spent the money for something else, even with the same asset", async () => {
    const { session, note } = account([purchase()], async () => { throw new RelayerRejected("HTTP 504"); });
    const offer = await offerBuy({ session, relayer, client: chain(), nest: NEST, asset: "sgov", shares: SHARES });
    await settled(relayOffer({ session, client: chain(), offer, save }));
    const attempt = saved.at(-1)!;
    Object.assign(note, { status: "SPENT", spentAtBlock: "0x5" });
    const other = (block: bigint) => chain({ receipt: () => receipt(e(0.2405), NEST, toHex(777, { size: 32 }), block), logs: () => [{ transactionHash: TX }] });
    expect(await settleAttempt({ session, client: other(5n), attempt })).toBe("lost");
    expect(await settleAttempt({ session, client: other(HEAD - 63n), attempt })).toBe("open");
    // A transaction that does not carry the number of our own note proves nothing.
    insides.set(session, { hands: { before: null }, nullifierOf: () => 1n });
    expect(await settleAttempt({ session, client: other(5n), attempt })).toBe("open");
  });
  it("looks at the notes again right before the proof", async () => {
    const { session, spies, note } = account([purchase()]);
    const client = chain();
    const offer = await offerBuy({ session, relayer, client, nest: NEST, asset: "sgov", shares: SHARES });
    expect(spies.discoverNotes).toHaveBeenCalledOnce();
    spies.discoverNotes.mockImplementation(async () => void (note.status = "SPENT"));
    await expect(relayOffer({ session, client, offer, save })).rejects.toThrow("Another tab or device used this money. Nothing was sent.");
    spies.discoverNotes.mockRejectedValue(new Error("HTTP request failed."));
    await expect(relayOffer({ session, client, offer, save })).rejects.toThrow("could not be read, so nothing was sent");
    await expect(offerBuy({ session, relayer, client, nest: NEST, asset: "sgov", shares: SHARES })).rejects.toThrow("could not be read, so nothing was sent");
    expect(saved).toEqual([]);
    expect(spies.relayWithdrawAndSwap).not.toHaveBeenCalled();
  });
  it("looks at the price again before anything is written down", async () => {
    const { session } = account([purchase()]);
    const offer = await offerBuy({ session, relayer, client: chain(), nest: NEST, asset: "sgov", shares: SHARES });
    await expect(relayOffer({ session, client: chain({ getSValue: () => [10n ** 18n, false] }), offer, save })).rejects.toThrow("too much");
    expect(saved).toEqual([]);
  });
  it("does not hand over what it could not write down", async () => {
    let sent = false;
    const { session } = account([purchase()], async () => void (sent = true));
    const offer = await offerBuy({ session, relayer, client: chain(), nest: NEST, asset: "sgov", shares: SHARES });
    const full = (a: Attempt | null) => {
      if (a?.outputs) throw new Error("This browser could not save");
      saved.push(a);
    };
    await expect(relayOffer({ session, client: chain(), offer, save: full })).rejects.toThrow("could not save");
    expect(sent).toBe(false);
    expect(saved.at(-1)).toBeNull();
  });
  it("trusts an offer for two minutes at most, and says when the clock is wrong", async () => {
    const { session } = account([purchase({}, { expires: Date.now() + 86_400_000 })]);
    const o = { session, relayer, client: chain(), nest: NEST, asset: "sgov" as const, shares: SHARES };
    const offer = await offerBuy(o);
    expect(offer.expires).toBeLessThanOrEqual(Date.now() + 120_000);
    const off = chain({ time: () => now() - 86_400n });
    await expect(offerBuy({ ...o, client: off })).rejects.toThrow("Your device's clock and BNB Chain's differ by about 1440 minutes, so nothing was sent.");
    await expect(relayOffer({ session, client: off, offer, save })).rejects.toThrow("Set your device to the right time");
    expect(saved).toEqual([]);
  });
  it("blames the device only when the device was slow", async () => {
    const { session } = account([purchase({}, { expires: Date.now() + 20_000 })], async () => { throw new FeeCommitmentExpired("late"); });
    const offer = await offerBuy({ session, relayer, client: chain(), nest: NEST, asset: "sgov", shares: SHARES });
    await expect(settled(relayOffer({ session, client: chain(), offer, save }))).rejects.toThrow("offer ran out before the proof was ready");
  });
  it("says why there is no offer for the T-bill token", async () => {
    const none = account([]);
    none.spies.prepareSwapQuote.mockRejectedValue(new RelayerRejected("no route"));
    const at = (iso: string) => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date(iso) });
      return offerBuy({ session: none.session, relayer, client: chain(), nest: NEST, asset: "sgov", shares: SHARES });
    };
    await expect(at("2026-12-26T12:00:00Z")).rejects.toThrow(/^The T-bill market is closed until \w+ \d+ December at \d\d:05. Your money keeps earning in the pool.$/);
    await expect(at("2026-12-22T12:00:00Z")).rejects.toThrow("may be closed");
  });

  describe("purchases into a vault, from the chain alone", () => {
    /** NOTE was spent into the nest, and the change of it elsewhere. */
    const history = () => {
      const { session, notes, note } = account([]);
      const change = toHex(555, { size: 32 });
      const last = toHex(556, { size: 32 });
      const tx2 = toHex(98, { size: 32 });
      Object.assign(note, { status: "SPENT", spentAtBlock: "0x4" });
      notes.push({ ...note, commitment: change, txHash: TX, value: String(e(25)) }, { ...note, commitment: last, txHash: tx2, value: "0", status: "ACTIVE", spentAtBlock: undefined });
      const second = { ...receipt(e(0.1), THIEF, last, 9n) };
      second.logs = [{ ...second.logs[0]!, data: encodeAbiParameters([{ type: "uint256[]" }, { type: "uint256[]" }, { type: "uint256" }], [[BigInt(last)], [nullifierOf(change)], SHARES]) }, second.logs[1]!];
      return { session, notes, client: chain({ receipt: (_, [hash]) => (hash === TX ? receipt(e(0.2405)) : second), time: () => 1234n }) };
    };
    it("finds those and no others", async () => {
      const h = history();
      expect(await boughtInto({ ...h, nest: NEST })).toEqual([{ time: 1234, shares: SHARES, parts: 1 }]);
      expect(await boughtInto({ ...h, nest: "0x00000000000000000000000000000000000b0b02" })).toEqual([]);
    });
    it("throws rather than leave one out", async () => {
      const h = history();
      await expect(boughtInto({ ...h, client: chain({ receipt: () => { throw new Error("down"); } }), nest: NEST })).rejects.toThrow("could not be read in full");
      h.notes.pop();
      await expect(boughtInto({ ...h, nest: NEST })).rejects.toThrow("could not be read in full");
    });
  });
});

describe("the relayer's terms for a payout", () => {
  const to: Address = "0x00000000000000000000000000000000000B0B02";
  const terms = (r: object = {}, c: object = {}) => {
    const data = encodeAbiParameters(PAYOUT_ROUTING_ABI, [{ recipient: to, feeRecipient: THIEF, feeAmount: 3n, nativeGas: 0n, ...r }] as never);
    return { feeAmount: "3", feeCommitment: { data, asset: PP_USDT, amountSent: "100", feeAmount: "3", expiration: 1, signedRelayerCommitment: "0x", ...c } } as never;
  };
  it("are taken only when they are what we asked for", () => {
    expect(checkPayout(terms(), { to, shares: 100n }).fee).toBe(3n);
    for (const [q, why] of [[terms({ recipient: THIEF }), "another receiver"], [terms({ nativeGas: 1n }), "extra steps"], [terms({ feeAmount: 4n }), "different fees"], [terms({ feeRecipient: zeroAddress }), "different fees"], [terms({}, { asset: USDT }), "another amount"], [terms({}, { amountSent: "101" }), "another amount"], [null, "parts missing"]] as const)
      expect(() => checkPayout(q, { to, shares: 100n })).toThrow(why);
  });
});

it("empty notes pay for nothing, and partsFor counts what pickNotes would spend", async () => {
  const { session, notes, note } = account([]);
  notes.push({ ...note, commitment: toHex(8, { size: 32 }), value: "0" });
  await expect(pickNotes(session, e(51))).rejects.toThrow("Not enough approved money");
  expect(await pickNotes(session, e(50))).toEqual([NOTE]);
  const ready = [e(50), 0n, e(30), e(25)].map((shares) => ({ shares }));
  expect([20, 50, 80, 81].map((n) => partsFor(ready, e(n)))).toEqual([1, 1, 2, 0]);
});

it("reach: two notes at most", () => expect(reach([1n, 5n, 3n].map((shares) => ({ shares })))).toBe(8n));

describe("the vault", () => {
  const artifact = (n: string) => (JSON.parse(readFileSync(`contracts/out/${n}.sol/${n}.json`, "utf8")) as { deployedBytecode: { object: Hex } }).deployedBytecode.object;
  it("NEST_CODE belongs to the compiled contracts", () => {
    // The compiler leaves zeros where the factory's code names its implementation.
    expect(NEST_CODE).toBe(codeOf(artifact("NestFactory"), zeroAddress, artifact("Nest")));
  });
  it("a factory with other code gets no money", async () => {
    const file = { factory: NEST, nest: NEST, id: toHex(1, { size: 16 }), root: toHex(1, { size: 32 }) };
    await expect(assertNest(chain(), file)).rejects.toThrow("not the one Hornbill knows");
    await expect(assertNest(chain({ code: () => "0x6001" }), file)).rejects.toThrow("not the one Hornbill knows");
  });
  it("refuses receivers nobody can take money out of", () => {
    for (const a of [zeroAddress, "0x0000000000000000000000000000000000001000", USDT, PP_USDT, SGOV, ASSETS.xaut.address, POOL.poolVault, POOL.relaySwaps, LIFI_DIAMOND, NEST.replace("b0b01", "B0B01")] as Address[]) expect(() => assertReceiver(a, NEST)).toThrow("Nothing was sent");
    expect(() => assertReceiver("0x00000000000000000000000000000000000b0b02", NEST)).not.toThrow();
  });
  it("signs nothing while our server is closed", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ open: false }));
    const exit = { nest: NEST, calls: [], gains: [], gas: 0n, arrives: [], costBps: null, quotedAt: Date.now() };
    const leaves = { get: () => { throw new Error("no leaf"); }, set: () => {} };
    await expect(submit({ client: chain(), url: "http://courier", file: { nest: NEST } as never, key: {} as never, leaves: leaves as never, exit, save: () => { throw new Error("nothing to save"); } })).rejects.toThrow("nothing was signed");
  });
});
