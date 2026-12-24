import { type EvmPoolSession, PP_ROUTER_DEPOSIT_ABI, PoseidonHashService } from "@0xbow/privacy-pools-v2-sdk";
import { type Abi, type Address, type Hex, encodeFunctionData, erc20Abi, parseAbi, parseEventLogs } from "viem";
import { poolAbi } from "./abi.ts";
import { CHAIN_ID, POOL, PP_USDT, PP_USDT_ROUTER, PP_USDT_ZAP, USDT } from "./config.ts";
import { type Chain, type Pool, assertMyKeystore, expectCall } from "./pool.ts";
import { LIVE, type Services } from "./record.ts";
import { NoFee, type OnSent, type TxRequest, Unconfirmed, isNoFee } from "./tx.ts";

/** The most that a deposit may cost above what its shares are worth (0.01%). The SDK's own way of sizing leaves about a hundredth of that. */
const DEPOSIT_SLACK_PPM = 100n;
/** One share was worth 1.006 USDT in December 2026 and only grows with Aave's interest. Anything outside this is an error or an attack. */
const RATE_MIN = 10n ** 18n;
const RATE_MAX = (10n ** 18n * 125n) / 100n;
/** Aave rounds by a few wei, and its interest moves on between reading and mining. */
const REDEEM_SLACK_PPM = 100n;

/** What this browser is busy with. */
export type Step = "proof" | "allow" | "deposit" | "leave" | "redeem";

const shareAbi = parseAbi(["function previewMint(uint256) view returns (uint256)", "function previewRedeem(uint256) view returns (uint256)"]);
const zapAbi = parseAbi(["function redeemToUnderlying(uint256 shares, address receiver) returns (uint256)"]);

const logsOf = async (chain: Chain, hash: Hex) => {
  const receipt = await chain.waitForTransactionReceipt({ hash }).catch(() => {
    throw new Unconfirmed(hash);
  });
  return receipt.logs;
};

/**
 * The pool shares that `budget` buys. The SDK does the sizing, and the whole
 * budget is the most the deposit may take, as with most other deposits. A limit
 * of our own would mark every user of this app on the chain. So the price is
 * checked here instead, against the token itself.
 */
export async function sharesFor({ session, chain }: Pick<Pool, "session" | "chain">, budget: bigint): Promise<bigint> {
  const { shares, maxUnderlyingIn } = await session.yieldFor(PP_USDT)!.deposit.sizeSharesForBudget(budget);
  const price = await chain.readContract({ address: PP_USDT, abi: shareAbi, functionName: "previewMint", args: [shares] });
  if (shares <= 0n || price * 10n ** 18n < shares * RATE_MIN || price * 10n ** 18n > shares * RATE_MAX) throw new Error("The pool's price for one share looks wrong, so nothing was sent. Your money has not moved.");
  if (maxUnderlyingIn !== budget || price > budget || (budget - price) * 1_000_000n > budget * DEPOSIT_SLACK_PPM) throw new Error("The pool asks for another amount than its shares are worth, so nothing was sent. Your money has not moved.");
  return shares;
}

/**
 * Deposits `usdt`. Resolves only when the pool itself has recorded our deposit.
 * `onSent` hears the note as well, before the deposit goes out. `pause` runs
 * between two transactions, so that they do not leave in the rhythm of a program.
 */
export async function shield(pool: Pool, usdt: bigint, { onStep, onSent, pause }: { onStep?: (s: Step) => void; onSent?: (hash: Hex, count: number, commitment: Hex) => void; pause?: () => Promise<void> } = {}): Promise<Hex> {
  if (!pool.relayer) throw new Error("This session can only take money out. Open your account again to put money in.");
  const { session, chain, send, address } = pool;
  await assertMyKeystore(pool);
  if ((await chain.readContract({ address: USDT, abi: erc20Abi, functionName: "balanceOf", args: [address] })) < usdt) throw new Error("The refill wallet has too little USDT for this amount. Nothing was sent.");
  const value = await sharesFor(pool, usdt);

  onStep?.("proof");
  const { approvalTxs, depositTx, pendingNote } = await session.yieldFor(PP_USDT)!.deposit.prepareYieldDeposit({ value, maxUnderlyingIn: usdt });
  const [proof, , , cap] = expectCall(depositTx as TxRequest, PP_USDT_ROUTER, PP_ROUTER_DEPOSIT_ABI as Abi, "depositExactShares") as [{ pubSignals: readonly bigint[] }, unknown, unknown, bigint];
  const [commitment, token, amount] = proof.pubSignals;
  if (cap !== usdt || commitment !== BigInt(pendingNote.commitment) || token !== BigInt(PP_USDT) || amount !== value) throw new Error("The deposit was not built as asked, so nothing was sent. Your money has not moved.");
  for (const tx of approvalTxs as TxRequest[]) {
    const [spender, allowed] = expectCall(tx, USDT, erc20Abi, "approve") as [Address, bigint];
    // An older, smaller allowance is set to 0 first.
    if (spender.toLowerCase() !== PP_USDT_ROUTER.toLowerCase() || (allowed !== usdt && allowed !== 0n)) throw new Error("The USDT allowance was not built as asked, so nothing was sent. Your money has not moved.");
  }

  for (const tx of approvalTxs as TxRequest[]) {
    onStep?.("allow");
    await send(tx);
    await pause?.();
  }
  // The proof and the approval take a while, and nothing can be taken out under other keys.
  await assertMyKeystore(pool);
  onStep?.("deposit");
  const txHash = await send(depositTx as TxRequest, onSent && ((hash, count) => onSent(hash, count, pendingNote.commitment as Hex)));

  const made = parseEventLogs({ abi: poolAbi, eventName: "Deposited", logs: await logsOf(chain, txHash) });
  if (!made.some((l) => l.address.toLowerCase() === POOL.poolVault.toLowerCase() && l.args.outputCommitment === commitment && l.args.asset.toLowerCase() === PP_USDT.toLowerCase() && l.args.depositedValue === value)) {
    throw new Error(`The transaction went through, but the pool did not record your deposit. Do not deposit again. Look at transaction ${txHash}.`);
  }
  // The deposit is made by now. If this fails, the next scan finds the note on chain.
  await session.addNotes([{ pendingNote, txHash }]).catch(() => {});
  return txHash;
}

export interface PoolNote {
  commitment: Hex;
  label: Hex;
  shares: bigint;
  /** When the note was made, in seconds. */
  time: number;
  /** When the deposit behind it was made. What a payment left over is older than its note. */
  since: number;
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
  const { notes } = await session.exportAccount();
  const mine = notes.filter((n) => n.tokenId.toLowerCase() === PP_USDT.toLowerCase() && BigInt(n.value) > 0n);
  // A deposit gives its label to everything that is ever left of it.
  const since = (label: string) => Math.min(...notes.filter((n) => n.label === label).map((n) => Number(n.createdAtBlock)));
  const pick = (status: string) => mine.filter((n) => n.status === status).map((n) => ({ commitment: n.commitment as Hex, label: n.label as Hex, shares: BigInt(n.value), time: Number(n.createdAtBlock), since: since(n.label) }));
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
 * address to the deposit. The same company runs the relayer, which sees the IP
 * address again next to a small wallet. So nothing is asked while the pool is within
 * its promised time, nor about a deposit on the public list of cleared ones, which
 * is read whole. Without that list nothing is asked at all.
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

/** Takes one note out in public, to the wallet that owns it, as USDT. It needs neither the pool's index nor the relayer. */
export async function takeOutInPublic(pool: Pool, commitment: Hex, onStep?: (s: Step) => void): Promise<Hex> {
  const { session, chain, address } = pool;
  // Fresher is better, but this way out must not depend on it: the pool itself refuses a spent deposit.
  await session.discoverNotes().catch(() => {});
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
    throw new Error(`Your money has left the pool and is in your wallet as ppUSDT. One step is left: turn it into USDT.${isNoFee(e) ? ` ${new NoFee().message}` : ""}`, { cause: e });
  }
}
