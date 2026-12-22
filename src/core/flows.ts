import { type EvmPoolSession, PP_ROUTER_DEPOSIT_ABI, PoseidonHashService } from "@0xbow/privacy-pools-v2-sdk";
import { type Abi, type Address, type Hex, encodeFunctionData, erc20Abi, parseAbi, parseEther, parseEventLogs } from "viem";
import { type Bucket, CHAIN_ID, POOL, PP_USDT, PP_USDT_ROUTER, PP_USDT_ZAP, USDT } from "./config.ts";
import { type Chain, type OnSent, type Pool, type Send, assertMyKeystore, expectCall, poolAbi } from "./pool.ts";
import { LIVE, type Services } from "./record.ts";

/** USDT the router may take above today's price, so the price can drift while the user confirms (0.01%). */
const DEPOSIT_HEADROOM_PPM = 100n;
/** One share was worth 1.006 USDT in December 2026 and only grows with Aave's interest. Anything outside this is an error or an attack. */
const RATE_MIN = 10n ** 18n;
const RATE_MAX = (10n ** 18n * 125n) / 100n;
/** Aave rounds by a few wei, and its interest moves on between reading and mining. */
const REDEEM_SLACK_PPM = 100n;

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

/** What the user is asked to confirm next, or what this browser is busy with. */
export type Step = "proof" | "allow" | "deposit" | "leave" | "redeem";

const shareAbi = parseAbi(["function previewMint(uint256) view returns (uint256)", "function previewRedeem(uint256) view returns (uint256)"]);
const zapAbi = parseAbi(["function redeemToUnderlying(uint256 shares, address receiver) returns (uint256)"]);

/** For putting in. The pool contracts are trusted for the price, never a service. The range catches what they should never say. */
function sane(shares: bigint, usdt: bigint): bigint {
  if (shares <= 0n || usdt * 10n ** 18n < shares * RATE_MIN || usdt * 10n ** 18n > shares * RATE_MAX) throw new Error("The pool's price for one share looks wrong, so nothing was sent. Your money has not moved.");
  return usdt;
}

const logsOf = async (chain: Chain, hash: Hex) => {
  const receipt = await chain.waitForTransactionReceipt({ hash }).catch(() => {
    throw new Unconfirmed(hash);
  });
  return receipt.logs;
};

/** The most USDT a deposit of `shares` takes: the share's own price on chain and a hair more. The router may not ask for more. */
export async function shieldCost({ session, chain }: Pick<Pool, "session" | "chain">, shares: Bucket): Promise<bigint> {
  const wanted = parseEther(String(shares));
  const y = session.yieldFor(PP_USDT);
  if (!y) throw new Error("The USDT pool is not set up in this session.");
  const [price, quote] = await Promise.all([chain.readContract({ address: PP_USDT, abi: shareAbi, functionName: "previewMint", args: [wanted] }), y.router.quote(wanted)]);
  const most = sane(wanted, price) + (price * DEPOSIT_HEADROOM_PPM) / 1_000_000n;
  if (quote.underlyingNeeded > most) throw new Error("The pool asks for more USDT than its shares are worth, so nothing was sent. Your money has not moved.");
  return most;
}

/**
 * Deposits an exact number of pool shares, so the amount does not reveal when
 * you deposited. Resolves only when the pool itself has recorded our deposit.
 */
export async function shield(pool: Pool, shares: Bucket, onStep?: (s: Step) => void, onSent?: OnSent): Promise<Hex> {
  if (!pool.relayer) throw new Error("This session can only take money out. Open your account again to put money in.");
  const { session, chain, address, send } = pool;
  await assertMyKeystore(pool);
  const value = parseEther(String(shares));
  const most = await shieldCost(pool, shares);
  if ((await chain.readContract({ address: USDT, abi: erc20Abi, functionName: "balanceOf", args: [address] })) < most) throw new Error("Your wallet has too little USDT for this amount.");

  onStep?.("proof");
  const { approvalTxs, depositTx, pendingNote } = await session.yieldFor(PP_USDT)!.deposit.prepareYieldDeposit({ value, maxUnderlyingIn: most });
  const [proof, , , cap] = expectCall(depositTx as TxRequest, PP_USDT_ROUTER, PP_ROUTER_DEPOSIT_ABI as Abi, "depositExactShares") as [{ pubSignals: readonly bigint[] }, unknown, unknown, bigint];
  const [commitment, token, amount] = proof.pubSignals;
  if (cap !== most || commitment !== BigInt(pendingNote.commitment) || token !== BigInt(PP_USDT) || amount !== value) throw new Error("The deposit was not built as asked, so nothing was sent. Your money has not moved.");
  for (const tx of approvalTxs as TxRequest[]) {
    const [spender, allowed] = expectCall(tx, USDT, erc20Abi, "approve") as [Address, bigint];
    // An older, smaller allowance is set to 0 first.
    if (spender.toLowerCase() !== PP_USDT_ROUTER.toLowerCase() || (allowed !== most && allowed !== 0n)) throw new Error("The USDT allowance was not built as asked, so nothing was sent. Your money has not moved.");
  }

  for (const tx of approvalTxs as TxRequest[]) {
    onStep?.("allow");
    await send(tx);
  }
  // The proof and the approval can take minutes, and nothing can be taken out under other keys.
  await assertMyKeystore(pool);
  onStep?.("deposit");
  const txHash = await send(depositTx as TxRequest, onSent);

  const made = parseEventLogs({ abi: poolAbi, eventName: "Deposited", logs: await logsOf(chain, txHash) });
  if (!made.some((l) => l.address.toLowerCase() === POOL.poolVault.toLowerCase() && l.args.outputCommitment === commitment && l.args.asset.toLowerCase() === PP_USDT.toLowerCase() && l.args.depositedValue === value)) {
    throw new Error(`The transaction went through, but the pool did not record your deposit. Do not deposit again. Look at transaction ${txHash}.`);
  }
  // The deposit is made by now. If this fails, the next scan finds the note on chain.
  await session.addNotes([{ pendingNote, txHash }]).catch(console.error);
  return txHash;
}

export interface PoolNote {
  commitment: Hex;
  label: Hex;
  shares: bigint;
  /** When the pool took it in, in seconds. */
  time: number;
  /** The pool asks its owner for more before it decides. */
  asks?: true;
}
export interface PoolNotes {
  ready: PoolNote[];
  waiting: PoolNote[];
  refused: PoolNote[];
}

/** This account's money in the pool. A deposit that was used up leaves an empty note behind, which is nothing to anyone. */
export async function poolNotes(session: EvmPoolSession): Promise<PoolNotes> {
  const mine = (await session.exportAccount()).notes.filter((n) => n.tokenId.toLowerCase() === PP_USDT.toLowerCase() && BigInt(n.value) > 0n);
  const pick = (status: string) => mine.filter((n) => n.status === status).map((n) => ({ commitment: n.commitment as Hex, label: n.label as Hex, shares: BigInt(n.value), time: Number(n.createdAtBlock) }));
  return { ready: pick("ACTIVE"), waiting: pick("PENDING"), refused: pick("REJECTED") };
}

/** The pool promises an answer within 7 days. */
const ASK_AFTER = 7 * 86_400;
/** Answers so far. The same question is not repeated within the hour. */
const asked = new Map<Hex, { at: number; status: unknown }>();
const ASK_AGAIN = 3_600_000;
/**
 * Finds out which waiting deposits the pool has refused, or wants to know more about.
 * The index has to be asked about each by its label, and that ties this device's IP
 * address to the deposit. The same company runs the relayer, which sees the address
 * again next to a nest. So nothing is asked while the pool is within its promised
 * time, nor about a deposit on the public list of cleared ones, which is read whole.
 * Without that list nothing is asked at all.
 */
export async function screened(notes: PoolNotes, services: Services = LIVE): Promise<PoolNotes> {
  const late = notes.waiting.filter((n) => Date.now() / 1000 - n.time > ASK_AFTER);
  if (late.length === 0) return notes;
  const poseidon = await PoseidonHashService.create();
  const get = async (path: string): Promise<any> => {
    const res = await fetch(`${services.asp}/${path}`, { credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error("The pool's public index did not answer.");
    return res.json();
  };
  const cleared = await get(`association-set/leaves?chainId=${CHAIN_ID}&entrypoint=${POOL.entrypoint}`).then((r) => new Set((r.leaves as string[]).map(BigInt)), () => null);
  if (!cleared) return notes;
  const said = new Map<Hex, unknown>();
  await Promise.all(
    late.map(async ({ commitment, label }) => {
      const id = BigInt(poseidon.hash([label]));
      if (cleared.has(id)) return;
      const known = asked.get(label);
      if (!known || Date.now() - known.at > ASK_AGAIN) asked.set(label, { at: Date.now(), status: (await get(`labels/${id}/status`))?.status });
      said.set(commitment, asked.get(label)!.status);
    }).map((p) => p.catch(() => {})),
  );
  const refused = (n: PoolNote) => said.get(n.commitment) === "rejected";
  return {
    ready: notes.ready,
    waiting: notes.waiting.filter((n) => !refused(n)).map((n) => (said.get(n.commitment) === "poi_required" ? { ...n, asks: true } : n)),
    refused: [...notes.refused, ...notes.waiting.filter(refused)],
  };
}

/** Whether one of these deposits was taken back in public. */
export async function takenBack(session: EvmPoolSession, commitments: readonly Hex[]): Promise<boolean> {
  const { notes } = await session.exportAccount();
  return commitments.some((c) => notes.some((n) => n.status === "EXITED" && BigInt(n.commitment) === BigInt(c)));
}

/** Turns pool shares that sit in the wallet into USDT: the last two steps of taking a deposit back. */
export async function sharesToUsdt({ chain, address, send }: Pick<Pool, "chain" | "address" | "send">, shares: bigint, onStep?: (s: Step) => void): Promise<Hex> {
  // No range here: after a loss at Aave a share may be worth less, and that is when people must be able to leave.
  const fair = await chain.readContract({ address: PP_USDT, abi: shareAbi, functionName: "previewRedeem", args: [shares] });
  if (fair <= 0n) throw new Error("The pool pays nothing for these shares right now, so nothing was sent. They are still yours, as ppUSDT in your wallet.");
  const least = fair - (fair * REDEEM_SLACK_PPM) / 1_000_000n - 10n;
  const allowed = await chain.readContract({ address: PP_USDT, abi: erc20Abi, functionName: "allowance", args: [address, PP_USDT_ZAP] });
  if (allowed !== shares) {
    onStep?.("allow");
    await send({ to: PP_USDT, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [PP_USDT_ZAP, shares] }) });
  }
  // The contract takes no minimum, so it is tried first and checked again afterwards.
  const redeem = { abi: zapAbi, functionName: "redeemToUnderlying", args: [shares, address] } as const;
  const { result } = await chain.simulateContract({ address: PP_USDT_ZAP, account: address, ...redeem });
  if (result < least) throw new Error("The pool would pay back less USDT than your shares are worth, so nothing was sent. Your money is in your wallet as ppUSDT.");
  onStep?.("redeem");
  const txHash = await send({ to: PP_USDT_ZAP, data: encodeFunctionData(redeem) });
  const got = parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: await logsOf(chain, txHash) })
    .filter((l) => l.address.toLowerCase() === USDT.toLowerCase() && l.args.to.toLowerCase() === address.toLowerCase())
    .reduce((s, l) => s + l.args.value, 0n);
  if (got < least) throw new Error(`Less USDT arrived in your wallet than expected. Look at transaction ${txHash}.`);
  return txHash;
}

/** Takes one note out in public, to the wallet that owns it, as USDT. Works without the ASP, the relayer or this app's server. */
export async function takeOutInPublic(pool: Pool, commitment: Hex, onStep?: (s: Step) => void): Promise<Hex> {
  const { session, chain, address } = pool;
  // Fresher is better, but this way out must not depend on it: the pool itself refuses a spent deposit.
  await session.discoverNotes().catch((e) => console.warn(e));
  const note = (await session.exportAccount()).notes.find((n) => n.commitment === commitment);
  if (!note || note.tokenId.toLowerCase() !== PP_USDT.toLowerCase() || note.status === "SPENT" || note.status === "EXITED") throw new Error("This deposit is no longer in the pool. Look at your balances before you go on.");
  await assertMyKeystore(pool);
  onStep?.("proof");
  const prepared = await session.prepareRageQuit({ commitment: note.commitment });
  onStep?.("leave");
  const receipt = await session.executeRageQuit(prepared);
  const out = parseEventLogs({ abi: poolAbi, eventName: "Ragequit", logs: await logsOf(chain, receipt.txHash as Hex) });
  if (!out.some((l) => l.address.toLowerCase() === POOL.poolVault.toLowerCase() && l.args.commitment === BigInt(commitment) && l.args.value === BigInt(note.value) && l.args.ragequitter.toLowerCase() === address.toLowerCase())) {
    throw new Error("The pool did not record this withdrawal. Your money is still in the pool.");
  }
  try {
    return await sharesToUsdt(pool, BigInt(note.value), onStep);
  } catch (e) {
    if (e instanceof Unconfirmed) throw e;
    const loose = await chain.readContract({ address: PP_USDT, abi: erc20Abi, functionName: "balanceOf", args: [address] }).catch(() => null);
    if (loose !== null && loose < BigInt(note.value)) throw e;
    throw new Error("Your money has left the pool and is in your wallet as ppUSDT. One step is left: turn it into USDT.", { cause: e });
  }
}
