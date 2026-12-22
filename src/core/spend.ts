/**
 * Money that leaves the pool through the relayer: a purchase that lands in a
 * nest, or USDT sent to an address. An offer is checked in full before the user
 * sees it, and no failure after the hand-over is ever taken for "nothing happened".
 */
import {
  AddressSchema,
  type EvmPoolSession,
  FeeCommitmentExpired,
  HTTPClient,
  PAYOUT_ROUTING_ABI,
  type PoolSession,
  type PreparedSwapQuote,
  RELAY_SWAP_ROUTING_ABI,
  type RelayerInfo,
  RelayerInteractor,
  type Hex as SdkHex,
} from "@0xbow/privacy-pools-v2-sdk";
import { type Address, type Hex, type Log, type PublicClient, decodeAbiParameters, erc20Abi, isAddressEqual, numberToHex, parseAbi, parseEventLogs, zeroAddress } from "viem";
import type { Buy } from "./checks.ts";
import { ASSETS, ASSET_IDS, type AssetId, CHAIN_ID, LIFI_DIAMOND, POOL, PP_USDT, PP_USDT_ROUTER, USDT } from "./config.ts";
import { assertReceiver } from "./exit.ts";
import { DENIED, SLIPPAGE, assertTight, decodeSwap } from "./lifi.ts";
import { tbillMarket, untilWords } from "./market.ts";
import { insides, madeBy } from "./pool.ts";
import { type Prices, costBps, mostCost, readPrices } from "./prices.ts";

export type PoolReader = Pick<PublicClient, "multicall" | "getBlock" | "getBlockNumber" | "getLogs" | "getTransactionReceipt">;
type Payout = Parameters<NonNullable<ReturnType<EvmPoolSession["yieldFor"]>>["withdraw"]["prepareYieldWithdrawRelay"]>[0]["signedFeeCommitment"];

export interface Offer {
  kind: "buy" | "send";
  asset: AssetId | "usdt";
  /** The nest, or the address that gets the USDT. */
  to: Address;
  /** Pool shares that leave the pool, the relayer's fee included. */
  shares: bigint;
  /** What those shares are worth, and how much of it the relayer keeps. */
  paidUsdt: bigint;
  feeUsdt: bigint;
  expected: bigint;
  minimum: bigint;
  /** The worst case against the independent price, fees included, in hundredths of a percent. */
  costBps: number;
  inputs: Hex[];
  /** Good until then (milliseconds): the relayer keeps to it, and it is not older than two minutes. */
  expires: number;
  relayer: RelayerInfo;
  signed: { swap: PreparedSwapQuote } | { payout: Payout };
}

/** The offer ran out before it was used, and the new one is worse. Nothing was sent; ask the user again. */
export class OfferChanged extends Error {
  constructor(readonly offer: Offer) {
    super("The price changed while your proof was being made, so nothing was sent. Your money is still in the pool. Look at the new offer.");
  }
}

const STAYS = "Your money is still in the pool.";
/** The relayer's fee is mostly network gas, which does not grow with the amount: 0.06 to 0.09 USDT in December 2026. */
const FEE_PART = 200n;
const FEE_FLOOR = 10n ** 17n;
/** The SDK swaps a little less than arrives (0.3%), so that a fee that moves cannot make the swap fail. The rest goes to the nest as USDT. */
const UNSWAPPED_PPM = 4_000n;
/** For USDT sent out: Aave's rounding, and a fee that moves by a hair between two offers. */
const SEND_SLACK_BPS = 10n;
const RATE_MOST = (10n ** 18n * 125n) / 100n;
/** Making the proof takes a few seconds, on a slow phone up to half a minute. */
const PROOF_MS = 30_000;
const ROUNDS = 3;
/** An offer older than this is not trusted, whatever lifetime the relayer gives it. */
const OFFER_MS = 120_000;
/** How much less than agreed a renewed offer may promise, in hundredths of a percent, before the user is asked again. */
const DRIFT_BPS = 10n;
const CLOCK_MS = 60_000;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const strange = (what: string) => new Error(`The relayer's offer has ${what}, so Hornbill refused it. ${STAYS}`);

/** One purchase can spend two notes, so this is the most that can leave at once. */
export function reach(ready: { shares: bigint }[]): bigint {
  return ready
    .map((n) => n.shares)
    .sort((a, b) => (a < b ? 1 : -1))
    .slice(0, 2)
    .reduce((s, n) => s + n, 0n);
}

interface Note {
  commitment: Hex;
  label: Hex;
  value: string;
  status: string;
  spentAtBlock: Hex | null;
  /** The transaction that made it. */
  txHash: Hex;
}
const poolNotes = async (session: EvmPoolSession) => (await session.exportAccount()).notes.filter((n) => same(n.tokenId, PP_USDT)) as Note[];
const find = (notes: Note[], inputs: readonly Hex[]) => inputs.map((c) => notes.find((n) => same(n.commitment, c)));

/** Another tab or device may have spent something since the last look. */
async function refresh(session: EvmPoolSession) {
  await session.discoverNotes().catch((cause) => {
    throw new Error(`The pool could not be read, so nothing was sent. ${STAYS} Try again in a minute.`, { cause });
  });
}

/** Offers live by the clock, and so does the SDK: with a wrong one they look dead at birth, or alive when they are not. */
export async function assertClock(client: Pick<PoolReader, "getBlock">) {
  const { timestamp } = await client.getBlock().catch((cause) => {
    throw new Error(`BNB Chain did not answer, so nothing was sent. ${STAYS} Try again in a minute.`, { cause });
  });
  const off = Math.abs(Date.now() - Number(timestamp) * 1000);
  if (off > CLOCK_MS) throw new Error(`Your device's clock and BNB Chain's differ by about ${Math.max(2, Math.round(off / 60_000))} minutes, so nothing was sent. ${STAYS} Set your device to the right time, then try again.`);
}


/** One that covers the amount if there is one (smallest first), else the two largest. None when that is not enough. */
function pick<T>(ready: T[], worth: (n: T) => bigint, needed: bigint): T[] {
  const order = ready.filter((n) => worth(n) > 0n).sort((a, b) => (worth(a) < worth(b) ? -1 : 1));
  const one = order.find((n) => worth(n) >= needed);
  if (one) return [one];
  const two = order.slice(-2);
  return two.reduce((s, n) => s + worth(n), 0n) >= needed ? two : [];
}
export async function pickNotes(session: EvmPoolSession, needed: bigint): Promise<Hex[]> {
  const ready = (await poolNotes(session)).filter((n) => n.status === "ACTIVE");
  const picked = pick(ready, (n) => BigInt(n.value), needed);
  if (picked.length === 0) throw new Error("Not enough approved money in the pool for this amount.");
  return picked.map((n) => n.commitment);
}
/** How many deposits `pickNotes` would spend for this amount. 0 when they do not cover it. */
export const partsFor = (ready: { shares: bigint }[], shares: bigint): number => pick(ready, (n) => n.shares, shares).length;

const GONE = "The money of your last try is no longer there to spend: it may have gone through. Look at your balances before you try again.";
/** The notes of an earlier try. Only with exactly these can no more than one of the two tries succeed. */
async function sameNotes(session: EvmPoolSession, inputs: readonly Hex[], needed: bigint): Promise<Hex[]> {
  const found = find(await poolNotes(session), inputs);
  if (inputs.length === 0 || found.some((n) => n?.status !== "ACTIVE") || found.reduce((s, n) => s + BigInt(n!.value), 0n) < needed) throw new Error(GONE);
  return [...inputs];
}

const shareAbi = parseAbi(["function previewRedeem(uint256) view returns (uint256)"]);
/** What pool shares are worth in USDT, by the pool token's own rate on chain. */
async function inUsdt(client: PoolReader, shares: bigint, fee: bigint) {
  const [paid, kept, net] = await client.multicall({ allowFailure: false, contracts: [shares, fee, shares - fee].map((n) => ({ address: PP_USDT, abi: shareAbi, functionName: "previewRedeem", args: [n] }) as const) });
  if (paid! < shares || paid! * 10n ** 18n > shares * RATE_MOST) throw new Error(`The pool's price for one share looks wrong. ${STAYS}`);
  return { paidUsdt: paid!, feeUsdt: kept!, netUsdt: net! };
}

function assertFee(feeUsdt: bigint, paidUsdt: bigint) {
  const most = paidUsdt / FEE_PART > FEE_FLOOR ? paidUsdt / FEE_PART : FEE_FLOOR;
  if (feeUsdt > most) throw new Error(`The relayer asks for a fee of ${(Number(feeUsdt / 10n ** 14n) / 10_000).toFixed(2)} USDT, which is too much for this amount. ${STAYS} Try again when the network is quieter, or move more at once.`);
}

/** Every field the proof will bind, compared with what was asked for. Returns the USDT that is swapped. */
export function checkPurchase(quote: PreparedSwapQuote, want: { nest: Address; asset: AssetId; shares: bigint }): { swapped: bigint; expected: bigint; minimum: bigint } {
  const { quote: q } = quote.selectedQuote;
  const fee = BigInt(q.feeAmount);
  const into = ASSETS[want.asset].address;
  const [r] = decodeAbiParameters(RELAY_SWAP_ROUTING_ABI, q.feeCommitment.data) as unknown as [
    Record<"swapTarget" | "approvalAddress" | "outputToken" | "recipient" | "feeRecipient" | "dustRecipient", Address> & Record<"feeAmount" | "minOutputAmount" | "nativeGas" | "swapValue" | "gasSwapMaxInput", bigint> & Record<"gasSwapCalldata" | "swapCalldata", Hex>,
  ];
  if (!same(r.recipient, want.nest) || !same(r.dustRecipient, want.nest)) throw strange("another receiver than your vault");
  if (!same(r.outputToken, into)) throw strange("another token than the one asked for");
  if (!same(r.swapTarget, LIFI_DIAMOND) || !same(r.approvalAddress, LIFI_DIAMOND) || !same(quote.swapTarget, LIFI_DIAMOND) || !same(quote.approvalAddress, LIFI_DIAMOND)) throw strange("an unknown swap contract");
  if (r.nativeGas !== 0n || r.swapValue !== 0n || r.gasSwapMaxInput !== 0n || r.gasSwapCalldata !== "0x") throw strange("extra steps nobody asked for");
  if (!same(q.feeCommitment.asset, PP_USDT) || BigInt(q.feeCommitment.amountSent) !== want.shares || BigInt(quote.netAmount) !== want.shares - fee) throw strange("another amount than the one asked for");
  if (r.feeAmount !== fee || BigInt(q.feeCommitment.feeAmount) !== fee || r.feeRecipient === zeroAddress) throw strange("two different fees");
  if (!same(r.swapCalldata, quote.swapCalldata)) throw strange("another swap than the one we checked");
  const swap = decodeSwap(r.swapCalldata, { from: USDT, into, receiver: want.nest });
  const expected = BigInt(quote.estimatedOutput);
  if (swap.minimum !== r.minOutputAmount || swap.minimum !== BigInt(quote.minOutputAmount)) throw strange("two different lower limits");
  assertTight(expected, swap.minimum);
  return { swapped: swap.amount, expected, minimum: swap.minimum };
}

/** The purchase as a trade: USDT that is not swapped still reaches the nest, so it costs nothing. */
export function priceOf(prices: Prices, asset: AssetId, o: { paidUsdt: bigint; netUsdt: bigint; swapped: bigint; minimum: bigint }): number {
  if (prices.asset[asset] === null) throw new Error(`There is no independent price for ${ASSETS[asset].symbol} right now, so it cannot be bought. ${STAYS} Try again later.`);
  const rest = o.netUsdt - o.swapped;
  if (rest < 0n || rest * 1_000_000n > o.paidUsdt * UNSWAPPED_PPM) throw strange("another amount to swap than the one asked for");
  const cost = costBps(prices, { token: "usdt", amount: o.paidUsdt }, { token: asset, amount: o.minimum }, rest)!;
  if (cost > mostCost("usdt", asset)) throw new Error(`This purchase could cost you ${(cost / 100).toFixed(2)}% at worst, which is too much. ${STAYS} Try again later, or with a larger amount.`);
  return cost;
}

const plainly = (e: unknown): never => {
  if (e instanceof Error && e.constructor === Error) throw e;
  throw new Error(`No offer could be made right now. ${STAYS} Try again in a minute.`, { cause: e });
};

/** LI.FI finds nobody who sells the T-bill token while Ondo's market is shut. */
const noTbills = (e: unknown): never => {
  if (e instanceof Error && e.constructor === Error) throw e;
  const { open, opens } = tbillMarket(Math.floor(Date.now() / 1000));
  throw new Error(open ? `No offer for the T-bill token right now. Its market may be closed. ${STAYS} Try again later.` : `The T-bill market is closed${untilWords(opens)}. Your money keeps earning in the pool.`, { cause: e });
};

interface Asked {
  session: EvmPoolSession;
  relayer: RelayerInfo;
  client: PoolReader;
  shares: bigint;
}
/** The notes to pay with, picked from the pool as it is now. */
async function inputsFor(o: Asked & { inputs?: readonly Hex[] }): Promise<Hex[]> {
  await Promise.all([assertClock(o.client), refresh(o.session)]);
  return o.inputs ? sameNotes(o.session, o.inputs, o.shares) : pickNotes(o.session, o.shares);
}

export async function offerBuy(o: Asked & { nest: Address; asset: AssetId; inputs?: readonly Hex[] }): Promise<Offer> {
  assertReceiver(o.nest);
  return quoteBuy({ ...o, inputs: await inputsFor(o) });
}
async function quoteBuy({ session, relayer, client, nest, asset, shares, inputs }: Asked & { nest: Address; asset: AssetId; inputs: Hex[] }): Promise<Offer> {
  const swap = await session
    .prepareSwapQuote({ relayerInfo: relayer, amount: numberToHex(shares) as SdkHex, tokenId: PP_USDT, outputToken: ASSETS[asset].address, recipientAddress: nest, dustRecipient: nest, slippage: SLIPPAGE, extraGas: false, denyExchanges: DENIED })
    .catch(asset === "sgov" ? noTbills : plainly);
  const until = Date.now() + OFFER_MS;
  const { swapped, expected, minimum } = checkPurchase(swap, { nest, asset, shares });
  const [prices, { paidUsdt, feeUsdt, netUsdt }] = await Promise.all([readPrices(client), inUsdt(client, shares, BigInt(swap.feeAmount))]);
  assertFee(feeUsdt, paidUsdt);
  const costBps = priceOf(prices, asset, { paidUsdt, netUsdt, swapped, minimum });
  return { kind: "buy", asset, to: nest, shares, paidUsdt, feeUsdt, expected, minimum, costBps, inputs, expires: Math.min(until, swap.selectedQuote.quote.feeCommitment.expiration), relayer, signed: { swap } };
}

/** The relayer's signed terms for paying out USDT, compared with what was asked for. Returns its fee in shares. */
export function checkPayout(q: { feeAmount?: unknown; feeCommitment?: Partial<Payout> } | null, want: { to: Address; shares: bigint }): { payout: Payout; fee: bigint } {
  const c = q?.feeCommitment;
  if (!c || typeof c.data !== "string" || typeof c.expiration !== "number" || typeof c.signedRelayerCommitment !== "string") throw strange("parts missing");
  const [r] = decodeAbiParameters(PAYOUT_ROUTING_ABI, c.data) as unknown as [{ recipient: Address; feeRecipient: Address; feeAmount: bigint; nativeGas: bigint }];
  if (!same(r.recipient, want.to)) throw strange("another receiver than yours");
  if (!same(String(c.asset), PP_USDT) || String(c.amountSent) !== String(want.shares)) throw strange("another amount than the one asked for");
  if (r.nativeGas !== 0n) throw strange("extra steps nobody asked for");
  if (String(r.feeAmount) !== String(c.feeAmount) || String(r.feeAmount) !== String(q.feeAmount) || r.feeAmount >= want.shares || r.feeRecipient === zeroAddress) throw strange("two different fees");
  return { payout: c as Payout, fee: r.feeAmount };
}

export async function offerSend(o: Asked & { to: Address; inputs?: readonly Hex[] }): Promise<Offer> {
  assertReceiver(o.to);
  return quoteSend({ ...o, inputs: await inputsFor(o) });
}
async function quoteSend({ relayer, client, to, shares, inputs }: Asked & { to: Address; inputs: Hex[] }): Promise<Offer> {
  // "send" fixes what leaves the pool, so a round amount stays round. The SDK only asks for what arrives.
  const quote = await new HTTPClient().post(`${relayer.url}/v1/quote/evm/${CHAIN_ID}/send`, { asset: PP_USDT, amount: String(shares), recipient: to, extraGas: false, commit: true }).catch(plainly);
  const until = Date.now() + OFFER_MS;
  const { payout, fee } = checkPayout(quote as Parameters<typeof checkPayout>[0], { to, shares });
  const { paidUsdt, feeUsdt, netUsdt } = await inUsdt(client, shares, fee);
  assertFee(feeUsdt, paidUsdt);
  const minimum = netUsdt - (netUsdt * SEND_SLACK_BPS) / 10_000n;
  return { kind: "send", asset: "usdt", to, shares, paidUsdt, feeUsdt, expected: netUsdt, minimum, costBps: Number(((paidUsdt - minimum) * 10_000n + paidUsdt - 1n) / paidUsdt), inputs, expires: Math.min(until, payout.expiration), relayer, signed: { payout } };
}

/** What was handed over, saved before it is. Plain values, so it can be kept as text. */
export interface Attempt {
  kind: "buy" | "send";
  asset: AssetId | "usdt";
  to: Address;
  shares: string;
  inputs: Hex[];
  minimum: string;
  /** Seconds. */
  at: number;
  /** The notes that its proofs make, one or two for each try. Missing: no proof has left this device. */
  outputs?: Hex[];
  txHash?: Hex;
}
export type SpendStage = "quote" | "prove" | "send" | "wait";
export type Relayed = { state: "done"; txHash: Hex; received: bigint } | { state: "open"; attempt: Attempt };

const tokenOf = (a: AssetId | "usdt") => (a === "usdt" ? USDT : ASSETS[a].address);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Proves a purchase and hands it over. The SDK also waits for the transaction. */
async function relayPurchase(session: EvmPoolSession, offer: Offer, swap: PreparedSwapQuote, before: (made: Hex[]) => void): Promise<Hex> {
  const { hands } = insides.get(session)!;
  hands.before = before;
  try {
    const receipt = await session.relayWithdrawAndSwap({
      inputCommitments: offer.inputs as SdkHex[],
      amount: swap.netAmount,
      tokenId: PP_USDT,
      recipientAddress: offer.to,
      outputToken: ASSETS[offer.asset as AssetId].address,
      minOutputAmount: swap.minOutputAmount,
      swapCalldata: swap.swapCalldata,
      selectedQuote: swap.selectedQuote,
      swapTarget: swap.swapTarget,
      approvalAddress: swap.approvalAddress,
      dustRecipient: offer.to,
      extraGas: false,
    } as Parameters<PoolSession["relayWithdrawAndSwap"]>[0]);
    return receipt.txHash as Hex;
  } finally {
    hands.before = null;
  }
}

/**
 * Proves and hands over a payout. The proof fixes the receiver, the fee, the
 * amount and the router, whose contracts turn the shares into USDT at the pool
 * token's own rate. It does not fix `minUnderlyingOut`: the relayer could lower
 * it, but not the rate. So what arrived is looked up afterwards.
 */
async function relayPayout(session: EvmPoolSession, offer: Offer, payout: Payout, before: (made: Hex[]) => void): Promise<Hex> {
  const { relayParams, quotedUnderlyingOut } = await session.yieldFor(PP_USDT)!.withdraw.prepareYieldWithdrawRelay({ inputCommitments: offer.inputs as SdkHex[], amount: offer.shares, amountOut: offer.shares, recipient: offer.to, signedFeeCommitment: payout });
  if (!same(relayParams.processorAddress ?? "", PP_USDT_ROUTER) || quotedUnderlyingOut < offer.minimum) throw new Error(`The pool would pay out less USDT than agreed, so nothing was sent. ${STAYS}`);
  const relayer = new RelayerInteractor({ relayers: [offer.relayer], httpClient: new HTTPClient(), addressSchema: AddressSchema });
  before(madeBy(relayParams as unknown as Parameters<typeof madeBy>[0]));
  return (await relayer.relayWithdrawal(offer.relayer, { ...relayParams, minUnderlyingOut: numberToHex(offer.minimum) as SdkHex })) as Hex;
}

const again = (session: EvmPoolSession, client: PoolReader, { kind, asset, to, shares, inputs, relayer }: Offer) =>
  kind === "buy" ? quoteBuy({ session, client, relayer, nest: to, asset: asset as AssetId, shares, inputs }) : quoteSend({ session, client, relayer, to, shares, inputs });

/** The market may have moved while the user was reading. USDT sent out has no price to look at. */
async function assertStillFair(client: PoolReader, { asset, to, shares, paidUsdt, feeUsdt, minimum, signed }: Offer) {
  if (!("swap" in signed) || asset === "usdt") return;
  const { swapped } = checkPurchase(signed.swap, { nest: to, asset, shares });
  priceOf(await readPrices(client), asset, { paidUsdt, netUsdt: paidUsdt - feeUsdt, swapped, minimum });
}

/**
 * Makes the proof and hands it to the relayer. Throws only while nothing has
 * been handed over. After that it is "done" when the chain shows it, or "open".
 * `retryOf` is an open attempt this offer repeats with the same notes.
 */
export async function relayOffer({ session, client, offer: agreed, save, onStage, retryOf }: { session: EvmPoolSession; client: PoolReader; offer: Offer; save: (a: Attempt | null) => void; onStage?: (s: SpendStage) => void; retryOf?: Attempt }): Promise<Relayed> {
  if (retryOf && ([...retryOf.inputs].sort().join().toLowerCase() !== [...agreed.inputs].sort().join().toLowerCase() || retryOf.asset !== agreed.asset || !same(retryOf.to, agreed.to))) throw new Error("Your last try is still open, and this is not the same one. Nothing was sent.");
  await assertClock(client);
  let offer = agreed;
  for (let round = 1; ; round++) {
    if (offer.expires - Date.now() < PROOF_MS) {
      onStage?.("quote");
      offer = await again(session, client, offer);
      // USDT sent out has no price to wait for, only a fee that moves by a hair.
      if (offer.kind === "buy" ? offer.minimum * 10_000n < agreed.minimum * (10_000n - DRIFT_BPS) : offer.expected < agreed.minimum) throw new OfferChanged(offer);
      offer = { ...offer, minimum: offer.kind === "buy" ? offer.minimum : agreed.minimum };
    }
    await Promise.all([refresh(session), assertStillFair(client, offer)]);
    if (find(await poolNotes(session), offer.inputs).some((n) => n?.status !== "ACTIVE")) throw new Error(retryOf ? GONE : "Another tab or device used this money. Nothing was sent.");

    let attempt: Attempt = {
      kind: offer.kind,
      asset: offer.asset,
      to: offer.to,
      shares: String(offer.shares),
      inputs: offer.inputs,
      minimum: retryOf && BigInt(retryOf.minimum) < offer.minimum ? retryOf.minimum : String(offer.minimum),
      at: Math.floor(Date.now() / 1000),
      // The first try may still land, and that would be this one landing too.
      ...(retryOf?.outputs && { outputs: retryOf.outputs }),
    };
    save(attempt);
    onStage?.("prove");
    const started = Date.now();
    let handed = false;
    const before = (made: Hex[]) => {
      attempt = { ...attempt, outputs: [...(attempt.outputs ?? []), ...made] };
      save(attempt);
      handed = true;
      onStage?.("send");
    };
    let txHash: Hex | undefined;
    try {
      txHash = "swap" in offer.signed ? await relayPurchase(session, offer, offer.signed.swap, before) : await relayPayout(session, offer, offer.signed.payout, before);
    } catch (e) {
      // The SDK looks at the time once more before it sends, and raises this one only then.
      const late = e instanceof FeeCommitmentExpired;
      if (!handed || late) {
        save(retryOf ?? null);
        if (!late) throw e instanceof Error && e.constructor === Error ? e : new Error(`The proof could not be made, so nothing was sent. ${STAYS}`, { cause: e });
        if (round === ROUNDS)
          throw new Error(offer.expires - started >= PROOF_MS ? `This device needs longer for the proof than the relayer waits, so nothing was sent. ${STAYS} Try again, or use a faster device.` : `The relayer's offer ran out before the proof was ready, so nothing was sent. ${STAYS} Check that your device's clock is right, then try again.`, { cause: e });
        offer = { ...offer, expires: 0 };
        continue;
      }
      console.error(e);
    }
    return follow(session, client, txHash && /^0x[0-9a-fA-F]{64}$/.test(txHash) ? { ...attempt, txHash } : attempt, save, onStage);
  }
}

const LOOKS = 12;
async function follow(session: EvmPoolSession, client: PoolReader, attempt: Attempt, save: (a: Attempt | null) => void, onStage?: (s: SpendStage) => void): Promise<Relayed> {
  save(attempt);
  onStage?.("wait");
  for (let i = 0; i < LOOKS; i++) {
    if (i > 0) await pause(2500);
    const found = await look(session, client, attempt).catch(() => null);
    if (found?.state !== "done") continue;
    save(null);
    return found;
  }
  return { state: "open", attempt };
}

const vaultAbi = parseAbi(["event Transacted(uint256[] outputCommitments, uint256[] nullifierHashes, address indexed asset, uint256 withdrawnValue, address indexed caller)"]);

/** One transaction that took this account's money out of the pool. */
interface Leaving {
  hash: Hex;
  block: bigint;
  logs: Log[];
  shares: bigint;
  /** How many notes it spent, and which ones it made. */
  parts: number;
  made: readonly bigint[];
}
/**
 * The transaction that spent a note, proven by the number that this account's key
 * alone gives. Nobody's word is taken for it. Every spend of a deposit leaves
 * change, so the change notes of the same deposit name the transactions to look at.
 */
async function leavingOf(session: EvmPoolSession, client: PoolReader, notes: Note[], spent: Note, hint?: Hex): Promise<Leaving | null> {
  const nullifier = insides.get(session)!.nullifierOf(spent.commitment);
  const seen = new Set<Hex>();
  const search = async (hashes: Hex[]): Promise<Leaving | null> => {
    for (const hash of hashes) {
      if (seen.has(hash)) continue;
      seen.add(hash);
      const receipt = await client.getTransactionReceipt({ hash }).catch(() => null);
      if (receipt?.status !== "success") continue;
      const log = parseEventLogs({ abi: vaultAbi, logs: receipt.logs }).find((l) => same(l.address, POOL.poolVault) && isAddressEqual(l.args.asset, PP_USDT) && l.args.nullifierHashes.includes(nullifier));
      if (log) return { hash, block: receipt.blockNumber, logs: receipt.logs, shares: log.args.withdrawnValue, parts: log.args.nullifierHashes.length, made: log.args.outputCommitments };
    }
    return null;
  };
  const known = await search([...(hint ? [hint] : []), ...notes.filter((n) => n.commitment !== spent.commitment && n.txHash && same(n.label, spent.label)).map((n) => n.txHash)]);
  if (known || !spent.spentAtBlock) return known;
  const block = BigInt(spent.spentAtBlock);
  return search((await client.getLogs({ address: POOL.poolVault, event: vaultAbi[0], fromBlock: block, toBlock: block })).map((l) => l.transactionHash));
}

/** What `to` got of one token in a transaction. */
const arrived = (logs: Log[], token: Address, to: Address): bigint =>
  parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs })
    .filter((l) => same(l.address, token))
    .reduce((s, l) => s + (same(l.args.to, to) ? l.args.value : 0n) - (same(l.args.from, to) ? l.args.value : 0n), 0n);

/** Blocks after which a transaction stays where it is. BNB Chain settles within a few; this is about half a minute. */
const FINAL = 64n;
type Found = { state: "open" | "unspent" | "lost" } | { state: "done"; txHash: Hex; received: bigint };
/**
 * The notes decide. A pool transaction spends all of an attempt's notes or none,
 * and none twice. So as long as one is there to spend the attempt has not
 * happened, and the transaction that spent one of them settles it: it made this
 * attempt's own notes, or it was another one and this attempt never can happen.
 */
async function look(session: EvmPoolSession, client: PoolReader, a: Attempt): Promise<Found> {
  await session.discoverNotes();
  const mine = await poolNotes(session);
  const inputs = find(mine, a.inputs);
  const spent = inputs.find((n) => n?.status === "SPENT");
  // Taken out in public also means that it did not happen.
  if (!spent) return { state: inputs.some((n) => n?.status === "ACTIVE" || n?.status === "EXITED") ? "unspent" : "open" };
  const tx = await leavingOf(session, client, mine, spent, a.txHash);
  if (!tx) return { state: "open" };
  const received = a.outputs?.some((o) => tx.made.includes(BigInt(o))) ? arrived(tx.logs, tokenOf(a.asset), a.to) : 0n;
  if (received > 0n) return { state: "done", txHash: tx.hash, received };
  return { state: (await client.getBlockNumber()) - tx.block >= FINAL ? "lost" : "open" };
}

/**
 * What became of an attempt. "unspent": it has taken nothing so far, but the
 * relayer still holds the proof and no contract makes it expire. So try again
 * only with the same notes: then at most one of the two can succeed.
 * "lost": its money left the pool for good and did not bring what this attempt
 * was for, so it can never happen any more. Almost always another device did that.
 */
export async function settleAttempt({ session, client, attempt }: { session: EvmPoolSession; client: PoolReader; attempt: Attempt }): Promise<"done" | "open" | "unspent" | "lost"> {
  return (await look(session, client, attempt).catch(() => ({ state: "open" }) as const)).state;
}

/**
 * Every time this account sent money from the pool into that nest, whichever
 * device did it, oldest first. Throws when any of it cannot be read: a shorter
 * list would make the crowd look larger than it is.
 */
export async function boughtInto({ session, client, nest }: { session: EvmPoolSession; client: PoolReader; nest: Address }): Promise<Buy[]> {
  const unread = (cause?: unknown) => new Error("Your earlier purchases into this vault could not be read in full.", { cause });
  try {
    await session.discoverNotes();
    const mine = await poolNotes(session);
    const all = new Map<Hex, Leaving>();
    await Promise.all(
      mine.filter((n) => n.status === "SPENT").map(async (n) => {
        const tx = await leavingOf(session, client, mine, n);
        // Its change has to be known too. Otherwise what was bought with that change is missing.
        if (!tx || !tx.made.some((c) => mine.some((m) => BigInt(m.commitment) === c))) throw unread();
        all.set(tx.hash, tx);
      }),
    );
    const into = [...all.values()].filter((tx) => [USDT, ...ASSET_IDS.map(tokenOf)].some((token) => arrived(tx.logs, token, nest) > 0n));
    const buys = await Promise.all(into.map(async ({ block, shares, parts }) => ({ time: Number((await client.getBlock({ blockNumber: block })).timestamp), shares, parts })));
    return buys.sort((a, b) => a.time - b.time);
  } catch (e) {
    throw unread(e);
  }
}
