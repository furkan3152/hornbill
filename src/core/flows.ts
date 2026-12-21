import type { EvmPoolSession, Hex as SdkHex, RelayerInfo } from "@0xbow/privacy-pools-v2-sdk";
import { type Address, type Hex, encodeFunctionData, erc20Abi, numberToHex, parseAbi, parseEther } from "viem";
import { type Bucket, PP_USDT, PP_USDT_ZAP, SGOV } from "./config.ts";

/** USDT the router may take above its quote, so the price can drift while the user confirms (0.01%). */
const DEPOSIT_HEADROOM_PPM = 100n;
const QUOTE_ATTEMPTS = 3;

export interface TxRequest {
  to: string;
  data?: string;
  value?: string | bigint;
}

/** Aave does more work once its clock has moved since the estimate, so an exact estimate can run out of gas. */
export const withGasMargin = (estimate: bigint) => (estimate * 13n) / 10n;

/** The transaction went out, but nobody has seen it succeed or fail yet. */
export class Unconfirmed extends Error {
  constructor(readonly hash: Hex) {
    super("It was sent, but BNB Chain has not confirmed it yet. Look at the transaction before you try again.");
  }
}

function yieldSessions(session: EvmPoolSession) {
  const y = session.yieldFor(PP_USDT);
  if (!y) throw new Error("The relayer no longer lists the USDT yield pool.");
  return y;
}

/** What `shares` cost in USDT right now, including the headroom. */
export async function shieldCost(session: EvmPoolSession, shares: Bucket): Promise<bigint> {
  const { underlyingNeeded } = await yieldSessions(session).router.quote(parseEther(String(shares)));
  return underlyingNeeded + (underlyingNeeded * DEPOSIT_HEADROOM_PPM) / 1_000_000n;
}

/**
 * `send` submits one transaction and resolves once it has succeeded.
 * Deposits an exact number of pool shares, so the amount does not reveal when you deposited.
 */
export async function shield(session: EvmPoolSession, shares: Bucket, send: (tx: TxRequest) => Promise<Hex>): Promise<Hex> {
  const prepared = await yieldSessions(session).deposit.prepareYieldDeposit({
    value: parseEther(String(shares)),
    maxUnderlyingIn: await shieldCost(session, shares),
  });
  for (const tx of prepared.approvalTxs) await send(tx as TxRequest);
  const txHash = await send(prepared.depositTx as TxRequest);
  // The deposit is made by now. If this fails, the next scan finds the note on chain.
  await session.addNotes([{ pendingNote: prepared.pendingNote, txHash }]).catch(console.error);
  return txHash;
}

/** Ready notes and waiting notes, in pool shares. */
export async function poolNotes(session: EvmPoolSession) {
  const mine = (await session.exportAccount()).notes.filter((n) => n.tokenId.toLowerCase() === PP_USDT.toLowerCase());
  const pick = (status: string) => mine.filter((n) => n.status === status).map((n) => ({ commitment: n.commitment as Hex, label: n.label as Hex, shares: BigInt(n.value) }));
  return { ready: pick("ACTIVE"), waiting: pick("PENDING"), refused: pick("REJECTED") };
}

/** The two largest notes: a purchase can spend no more than these at once. */
export function reach(ready: { shares: bigint }[]): bigint {
  return ready
    .map((n) => n.shares)
    .sort((a, b) => (a < b ? 1 : -1))
    .slice(0, 2)
    .reduce((s, n) => s + n, 0n);
}

/** Turns pool shares that sit in the wallet into USDT: the last two steps of taking a deposit back. */
export async function sharesToUsdt(shares: bigint, owner: Address, send: (tx: TxRequest) => Promise<Hex>): Promise<Hex> {
  await send({ to: PP_USDT, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [PP_USDT_ZAP, shares] }) });
  return send({ to: PP_USDT_ZAP, data: encodeFunctionData({ abi: parseAbi(["function redeemToUnderlying(uint256,address) returns (uint256)"]), functionName: "redeemToUnderlying", args: [shares, owner] }) });
}

/** Takes one note out in public, to the wallet that owns it, as USDT. Works without the ASP, the relayer or this app's server. */
export async function takeOutInPublic(session: EvmPoolSession, commitment: Hex, owner: Address, send: (tx: TxRequest) => Promise<Hex>): Promise<Hex> {
  const note = (await session.exportAccount()).notes.find((n) => n.commitment === commitment);
  if (!note) throw new Error("This deposit is no longer in the pool.");
  const receipt = await session.rageQuit({ commitment: note.commitment });
  if (!receipt.status) throw new Error("The withdrawal reverted. Your money is still in the pool.");
  try {
    return await sharesToUsdt(BigInt(note.value), owner, send);
  } catch (e) {
    throw new Error("Your money has left the pool and is in your wallet as ppUSDT. One step is left: turn it into USDT.", { cause: e });
  }
}

export type MoveStage = "quote" | "prove" | "retry";

/**
 * Spends pool shares and delivers T-bill tokens to the vault in one relayed
 * transaction. The proof commits to the quoted route, so an expired quote means
 * a new quote and a new proof.
 */
export async function moveToVault(o: { session: EvmPoolSession; relayer: RelayerInfo; vault: Address; shares: number; onStage?: (s: MoveStage) => void }) {
  const amount = numberToHex(parseEther(String(o.shares)));
  for (let attempt = 1; ; attempt++) {
    o.onStage?.("quote");
    const quote = await o.session.prepareSwapQuote({ relayerInfo: o.relayer, amount, tokenId: PP_USDT, outputToken: SGOV, recipientAddress: o.vault, slippage: 0.005, extraGas: true });
    const inputs = await pickNotes(o.session, parseEther(String(o.shares)));
    o.onStage?.("prove");
    try {
      const receipt = await o.session.relayWithdrawAndSwap({
        inputCommitments: inputs,
        amount: quote.netAmount as SdkHex,
        tokenId: PP_USDT,
        recipientAddress: o.vault,
        outputToken: SGOV,
        minOutputAmount: quote.minOutputAmount,
        swapCalldata: quote.swapCalldata,
        selectedQuote: quote.selectedQuote,
        swapTarget: quote.swapTarget,
        approvalAddress: quote.approvalAddress,
        dustRecipient: quote.dustRecipient,
        extraGas: true,
      });
      if (!receipt.status) throw new Error("The swap reverted. Your money is still in the pool.");
      return { txHash: receipt.txHash as Hex, minimum: BigInt(quote.minOutputAmount), estimated: BigInt(quote.estimatedOutput) };
    } catch (e) {
      if ((e as Error).name !== "FeeCommitmentExpired" || attempt >= QUOTE_ATTEMPTS) throw e;
      o.onStage?.("retry");
    }
  }
}

/** One note that covers the amount if there is one (smallest first), else the two largest. */
async function pickNotes(session: EvmPoolSession, needed: bigint) {
  const active = (await session.exportAccount()).notes
    .filter((n) => n.status === "ACTIVE" && n.tokenId.toLowerCase() === PP_USDT.toLowerCase())
    .sort((a, b) => (BigInt(a.value) < BigInt(b.value) ? -1 : 1));
  const one = active.find((n) => BigInt(n.value) >= needed);
  if (one) return [one.commitment];
  const two = active.slice(-2);
  if (two.reduce((s, n) => s + BigInt(n.value), 0n) < needed) throw new Error("Not enough approved money in the pool for this amount.");
  return two.map((n) => n.commitment);
}
