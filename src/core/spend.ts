/**
 * Money that leaves the pool in private: USDT to an address, carried out by the
 * relayer. Its terms are checked in full before the proof is made, and no failure
 * after the hand-over is ever taken for "nothing happened", unless somebody has
 * turned it away. Even then the next payment spends the same note.
 */
import { AddressSchema, type EvmPoolSession, FeeCommitmentExpired, HTTPClient, PAYOUT_ROUTING_ABI, type RelayerInfo, RelayerInteractor, type Hex as SdkHex } from "@0xbow/privacy-pools-v2-sdk";
import { type Address, type Hex, type Log, type PublicClient, decodeAbiParameters, isAddressEqual, numberToHex, parseAbi, parseEventLogs, zeroAddress } from "viem";
import { poolAbi } from "./abi.ts";
import { KNOWN_CODE, LEFT_IN, POOL, PP_USDT, PP_USDT_ROUTER, PP_USDT_ZAP, USDT } from "./config.ts";
import { type Payee, payee, payees, transfers } from "./payout.ts";
import { answered, insides } from "./pool.ts";
import type { PublicSpend } from "./record.ts";
import { NAME } from "../name.ts";
import { tooOften, whyUnloaded } from "../readable.ts";

export type PoolReader = Pick<PublicClient, "readContract" | "getBlock" | "getTransactionReceipt">;
type Terms = Parameters<NonNullable<ReturnType<EvmPoolSession["yieldFor"]>>["withdraw"]["prepareYieldWithdrawRelay"]>[0]["signedFeeCommitment"];

/** A payment as it was handed over, saved before it is. Plain values, so it can be kept as text. */
export interface Attempt {
  to: Address;
  /** What arrives, in USDT. */
  usdt: string;
  /** Pool shares that leave for it, the relayer's fee included. */
  shares: string;
  /** The note it is paid with. */
  input: Hex;
  /** Brings a little BNB along, so that a new wallet can pay its own fees. */
  gas?: true;
  /** Brings money home and is no refill, so it belongs to the big wallet's side. See nodes.ts. */
  home?: true;
  /** Seconds. */
  at: number;
  /** The notes that its proofs make, one for each try. Missing: no proof has left this device. */
  outputs?: Hex[];
  txHash?: Hex;
  /** Nobody acted on it, so any other payment may go next. But its proof has left this device, so that one has to spend the same note. */
  turnedAway?: true;
  /** BNB Chain has turned it down in every round, and its money is still in the pool. The relayer still has the proof, so it stays open all the same. */
  failed?: true;
}
export type SpendStage = "quote" | "prove" | "send" | "wait";
export type Relayed = { state: "done"; txHash: Hex; received: bigint } | { state: "open"; attempt: Attempt };

const STAYS = "Your money is still in the pool.";
const AWAY = `The payment was turned away, so nothing was sent. ${STAYS} Try again in a minute.`;
/** How our own server refuses what it does not pass on, and how a relayer refuses somebody who has asked too often. */
const TURNED_AWAY = /^HTTP (403|404|405|413|429):/;
/** The relayer's fee is mostly network gas, which does not grow with the amount: about 0.05 USDT in December 2026. */
const FEE_PART = 200n;
const FEE_FLOOR = 10n ** 17n;
/** For Aave's rounding. The fee comes on top, so it cannot change what arrives. */
const SHORT_PPM = 100n;
/** The most BNB a relayer may add. It takes USDT for it, so an offer with more is not a gift. Today it adds 0.00003 BNB. */
const GAS_MOST = 10n ** 14n;
const RATE_MOST = (10n ** 18n * 125n) / 100n;
/** After a loss at Aave a share may be worth less than 1 USDT, and that is when people want to leave. Far less than that is a lie: it would hide a high fee. */
const RATE_LEAST = (10n ** 18n * 9n) / 10n;
/** Making the proof takes a few seconds, on a slow phone up to half a minute. */
const PROOF_MS = 30_000;
const ROUNDS = 3;
/** The pool's word for a proof that was made with an older list of approved deposits. It takes only the newest one, and 0xbow writes a new one whenever it approves something. */
const OUTDATED = /InvalidASPRoot|0xbc158616/i;
/** Terms older than this are not used, whatever lifetime the relayer gives them. */
const TERMS_MS = 120_000;
const CLOCK_MS = 60_000;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const strange = (what: string) => new Error(`The relayer's offer has ${what}, so ${NAME} refused it. ${STAYS}`);

/** Money sent to any of these is lost or goes in a circle. The last three are LI.FI, Multicall and the usual address for burning. */
const NEVER: Address[] = [USDT, PP_USDT, PP_USDT_ROUTER, PP_USDT_ZAP, ...Object.values(POOL), "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE", "0xcA11bde05977b3631167028862bE2a173976CA11", "0x000000000000000000000000000000000000dEaD"];
export function assertReceiver(to: Address) {
  // The lowest addresses belong to BNB Chain's own contracts.
  if (BigInt(to) < 0x10000n || NEVER.some((a) => same(a, to))) throw new Error("That address belongs to a contract and nobody could take the money out again. Nothing was sent. Choose another address.");
}

interface Note {
  commitment: Hex;
  label: Hex;
  value: string;
  status: string;
  /** Seconds, whatever its name says. */
  createdAtBlock: Hex;
  /** The transaction that made it. */
  txHash: Hex;
}
const notesOf = async (session: EvmPoolSession) => (await session.exportAccount()).notes.filter((n) => same(n.tokenId, PP_USDT)) as Note[];
const find = (notes: Note[], commitment: Hex) => notes.find((n) => same(n.commitment, commitment));

/** Another tab or device may have spent something since the last look. */
async function refresh(session: EvmPoolSession) {
  await session.discoverNotes().catch((cause) => {
    throw new Error(`The pool could not be read, so nothing was sent. ${STAYS} Try again in a minute.`, { cause });
  });
}

const pausedAbi = parseAbi(["function paused() view returns (bool)"]);
/** A paused pool turns down every payment, but the relayer may send it all the same. Then it would look as if it were still on its way. */
export async function assertRuns(client: Pick<PoolReader, "readContract">, rest: string) {
  const paused = await client.readContract({ address: POOL.poolVault, abi: pausedAbi, functionName: "paused" }).catch(() => false);
  if (paused) throw new Error(`The pool is paused: until those who run it open it again, it takes no money and makes no payment. Only the way out in public still works. ${rest}`);
}

/** Where a contract that can be given new code keeps the address of the code it runs (ERC-1967). */
const CODE_AT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
/** New code in the pool may be a repair or a theft, and nobody here has tested it. Only the way in asks this. */
export async function assertKnown(client: Pick<PublicClient, "getStorageAt">, rest: string) {
  const codes = await answered(Promise.all(KNOWN_CODE.map(([address]) => client.getStorageAt({ address, slot: CODE_AT }))));
  if (codes.some((c, i) => c?.slice(-40).toLowerCase() !== KNOWN_CODE[i]![1].slice(2).toLowerCase())) throw new Error(`The pool's code has changed since we tested it, so no money goes in until we have looked at it. ${rest}`);
}

/** The relayer's terms live by the clock, and so does the SDK: with a wrong one they look dead at birth, or alive when they are not. */
export async function assertClock(client: Pick<PoolReader, "getBlock">) {
  const { timestamp } = await client.getBlock().catch((cause) => {
    const later = tooOften(cause);
    throw new Error(later ? `${later} Nothing was sent. ${STAYS}` : `BNB Chain did not answer, so nothing was sent. ${STAYS} Try again in a minute.`, { cause });
  });
  const off = Math.abs(Date.now() - Number(timestamp) * 1000);
  if (off > CLOCK_MS) throw new Error(`Your device's clock and BNB Chain's differ by about ${Math.max(2, Math.round(off / 60_000))} minutes, so nothing was sent. ${STAYS} Set your device to the right time, then try again.`);
}

/** The smallest note that covers the amount and leaves something behind. */
export async function pickNote(session: EvmPoolSession, shares: bigint): Promise<Hex> {
  const able = (await notesOf(session)).filter((n) => n.status === "ACTIVE" && BigInt(n.value) >= shares + LEFT_IN);
  if (able.length === 0) throw new Error("Not enough approved money in the pool for this amount.");
  return able.reduce((a, b) => (BigInt(b.value) < BigInt(a.value) ? b : a)).commitment;
}
/** The note of an earlier try. Only with exactly this one can no more than one of the two succeed. */
async function sameNote(session: EvmPoolSession, input: Hex, least: bigint, most: (value: bigint) => bigint): Promise<Hex> {
  const note = find(await notesOf(session), input);
  if (note?.status === "REJECTED" || note?.status === "PENDING") throw new Error(`0xbow no longer approves the deposit that your last try was to come from, so it was turned away and nothing was sent. ${STAYS}`);
  if (note?.status !== "ACTIVE") throw new Error("The money of your last try is no longer there to spend: it may have gone through. Look at your balances before you try again.");
  if (BigInt(note.value) < least) throw new Error(`After your last try only the part of your money that it was to use can leave the pool next. That is enough for ${most(BigInt(note.value))} USDT at most, so nothing was sent.`);
  return input;
}

const shareAbi = parseAbi(["function previewDeposit(uint256) view returns (uint256)", "function previewRedeem(uint256) view returns (uint256)"]);

/** The relayer's signed terms, compared with what was asked for. `net`: the shares whose worth arrives. */
export function checkPayout(q: { feeAmount?: unknown; feeCommitment?: Partial<Terms> } | null, want: { to: Address; net: bigint; gas: boolean }): { signed: Terms; shares: bigint; fee: bigint } {
  const c = q?.feeCommitment;
  if (!c || typeof c.data !== "string" || typeof c.expiration !== "number" || typeof c.signedRelayerCommitment !== "string") throw strange("parts missing");
  let r: { recipient: Address; feeRecipient: Address; feeAmount: bigint; nativeGas: bigint };
  try {
    [r] = decodeAbiParameters(PAYOUT_ROUTING_ABI, c.data) as unknown as [typeof r];
  } catch {
    throw strange("parts missing");
  }
  if (!same(r.recipient, want.to)) throw strange("another receiver than yours");
  if (String(r.feeAmount) !== String(c.feeAmount) || String(r.feeAmount) !== String(q.feeAmount) || r.feeRecipient === zeroAddress) throw strange("two different fees");
  const shares = want.net + r.feeAmount;
  if (!same(String(c.asset), PP_USDT) || String(c.amountReceived) !== String(want.net) || String(c.amountSent) !== String(shares)) throw strange("another amount than the one asked for");
  if (want.gas ? r.nativeGas <= 0n || r.nativeGas > GAS_MOST : r.nativeGas !== 0n) throw strange(want.gas ? "another amount of BNB than the usual one" : "extra steps nobody asked for");
  return { signed: c as Terms, shares, fee: r.feeAmount };
}

export const interactor = (relayer: RelayerInfo, retryAttempts?: number) => new RelayerInteractor({ relayers: [relayer], httpClient: new HTTPClient({ retryAttempts }), addressSchema: AddressSchema });

const TRIES = 4;
/**
 * Hands the proof over, and the same one again while nobody answers: the pool takes it
 * only once. The SDK would do that as well, but not say so. A refusal that comes after
 * a try without an answer does not say what became of that one.
 */
async function handOver(relayer: RelayerInfo, params: Parameters<RelayerInteractor["relayWithdrawal"]>[1]): Promise<string> {
  for (let tries = 1; ; tries++) {
    try {
      return await interactor(relayer, 0).relayWithdrawal(relayer, params);
    } catch (e) {
      const answered = e instanceof FeeCommitmentExpired || /^HTTP \d{3}:/.test((e as Error).message);
      if (answered && tries === 1) throw e;
      if (answered || tries === TRIES) throw new Error("The relayer did not answer.", { cause: e });
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

interface Asked {
  client: PoolReader;
  relayer: RelayerInfo;
  to: Address;
  /** What arrives. The fee comes on top. */
  usdt: bigint;
  /** Also bring a little BNB, for a wallet that has none. */
  gas: boolean;
}
/** Asks the relayer for its terms. From here on 0xbow knows the receiver and the amount. They run out within a minute, so nothing is asked after them that can be asked before. */
async function askTerms({ client, relayer, to, usdt, gas }: Asked) {
  const rate = (functionName: "previewDeposit" | "previewRedeem", n: bigint) => client.readContract({ address: PP_USDT, abi: shareAbi, functionName, args: [n] });
  const net = await rate("previewDeposit", usdt);
  const arrives = await rate("previewRedeem", net);
  if (arrives * 10n ** 18n < net * RATE_LEAST || arrives * 10n ** 18n > net * RATE_MOST || arrives * 1_000_000n < usdt * 999_990n || arrives * 1_000_000n > usdt * 1_000_010n) throw new Error(`The pool's price for one share looks wrong. ${STAYS}`);
  const said = await interactor(relayer)
    .getWithdrawalQuote(relayer, { asset: PP_USDT, amount: String(net), recipient: to, extraGas: gas, commit: true })
    .catch((cause) => {
      throw new Error(TURNED_AWAY.test(cause.message) ? AWAY : `The relayer made no offer. ${STAYS} Try again in a minute.`, { cause });
    });
  const until = Date.now() + TERMS_MS;
  const { signed, shares, fee } = checkPayout(said as Parameters<typeof checkPayout>[0], { to, net, gas });
  // At the same price. Nobody is asked for the worth of the fee: whoever tells it may be the one who gets it.
  const kept = (fee * arrives) / net;
  const most = usdt / FEE_PART > FEE_FLOOR ? usdt / FEE_PART : FEE_FLOOR;
  if (kept > most) throw new Error(`The relayer asks for a fee of ${(Number(kept / 10n ** 14n) / 10_000).toFixed(2)} USDT, which is too much for this amount. ${STAYS} Try again when the network is quieter.`);
  return { signed, shares, expires: Math.min(until, signed.expiration) };
}

/** The notes a proof makes. Their numbers are random, so they tell this proof from every other. */
const madeBy = (p: { proof: { publicSignals: readonly string[] }; inputNullifierNumber: number; outputCommitmentNumber: number }) =>
  p.proof.publicSignals.slice(p.inputNullifierNumber, p.inputNullifierNumber + p.outputCommitmentNumber).map((s) => numberToHex(BigInt(s), { size: 32 }));

/**
 * Pays from the pool. Throws only while nothing has been handed over, or when it
 * was turned away. After that it is "done" when the chain shows it, or "open".
 * `repeats` is an open attempt, or one that was turned away. This one tries it again
 * or, with another receiver or sum, takes its place, and spends the same note either
 * way: of two that spend one note, at most one can go through, whatever became of the
 * first. A payment that the pool turns down is tried again here in the same way.
 * `still` throws when the screen on which this was pressed is out of date. It is asked
 * once the newest list is there, and only when this could be a second payment.
 */
export async function payOut(o: Asked & { session: EvmPoolSession; home?: boolean; save: (a: Attempt | null) => void | Promise<void>; still?: () => Promise<void>; onStage?: (s: SpendStage) => void; repeats?: Attempt }): Promise<Relayed> {
  const { session, client, relayer, to, usdt, gas, home, save, still, onStage } = o;
  let { repeats } = o;
  /** What was written before the payment was handed over is enough to find it again, so a full disk stops nothing after that. */
  const note = async (a: Attempt | null) => {
    try {
      await save(a);
    } catch {
      // The next look tries again.
    }
  };
  assertReceiver(to);
  const again = (a: Attempt) => same(a.to, to) && BigInt(a.usdt) === usdt;
  // As long as no proof of it has left this device, it binds nobody, nor does the note it was going to spend.
  if (repeats && !repeats.outputs) {
    repeats = undefined;
    await save(null);
  }
  /** Another payment that may still go through. When nothing comes of this one, that one stays written down. */
  const older = repeats && !repeats.turnedAway && !again(repeats) ? repeats : null;
  await assertClock(client);
  await assertRuns(client, `Nothing was sent. ${STAYS}`);
  rounds: for (let round = 1; ; round++) {
    onStage?.("quote");
    await refresh(session);
    // One that was turned away binds nobody either: another device may have paid the same from another note.
    if (!repeats || repeats.turnedAway) await still?.();
    const { signed, shares, expires } = await askTerms(o);
    // If the fee has risen since the same payment was tried, a little less stays behind: better than a try that nobody can repeat.
    const fee = BigInt(signed.feeAmount);
    const most = (value: bigint) => (usdt * (value - LEFT_IN - fee)) / ((shares - fee) * 10n ** 18n);
    const input = repeats ? await sameNote(session, repeats.input, again(repeats) ? shares : shares + LEFT_IN, most) : await pickNote(session, shares);

    let attempt: Attempt = {
      to,
      usdt: String(usdt),
      shares: String(shares),
      input,
      ...(gas && { gas: true as const }),
      ...(home && { home: true as const }),
      at: Math.floor(Date.now() / 1000),
      // The first try may still land, and that would be this one landing too.
      ...(repeats?.outputs && again(repeats) && { outputs: repeats.outputs }),
    };
    // An open one stays written down until the proof that takes its place is there.
    if (!older) await save(attempt);
    onStage?.("prove");
    const started = Date.now();
    let handed = false;
    let txHash: string | undefined;
    try {
      const { relayParams, quotedUnderlyingOut } = await session.yieldFor(PP_USDT)!.withdraw.prepareYieldWithdrawRelay({ inputCommitments: [input] as SdkHex[], amount: shares, amountOut: shares, recipient: to, signedFeeCommitment: signed, extraGas: gas });
      if (!same(relayParams.processorAddress ?? "", PP_USDT_ROUTER) || quotedUnderlyingOut < usdt - (usdt * SHORT_PPM) / 1_000_000n) throw new Error(`The pool would pay out less USDT than agreed, so nothing was sent. ${STAYS}`);
      if (Date.now() >= expires) throw new FeeCommitmentExpired("The terms ran out during the proof.");
      attempt = { ...attempt, outputs: [...(attempt.outputs ?? []), ...madeBy(relayParams as unknown as Parameters<typeof madeBy>[0])] };
      await save(attempt);
      handed = true;
      onStage?.("send");
      // The proof fixes the receiver, the fee, the amount and the contract that turns shares into USDT at the
      // token's own rate. It does not fix the lower limit: that goes out as the SDK sets it, like everybody
      // else's, because another one would mark every payment of this app.
      txHash = await handOver(relayer, relayParams);
    } catch (e) {
      // The SDK looks at the time once more before it sends, and raises this one only then.
      const late = e instanceof FeeCommitmentExpired;
      if (!handed || late) {
        await note(repeats ?? null);
        const why = whyUnloaded(e)?.replace(" Nothing was sent.", "");
        if (why) throw new Error(`${why} Nothing was sent. ${STAYS}`, { cause: e });
        if (!late) throw e instanceof Error && e.constructor === Error ? e : new Error(`The proof could not be made, so nothing was sent. ${STAYS}`, { cause: e });
        if (round < ROUNDS) continue;
        throw new Error(expires - started >= PROOF_MS ? `The proof took longer than the relayer waits, so nothing was sent. ${STAYS} Your connection or your device may be too slow for it. Try again, or use a faster one.` : `The relayer's offer ran out before the proof was ready, so nothing was sent. ${STAYS} Your connection may be too slow, or your device's clock may be wrong. Check both, then try again.`, { cause: e });
      }
      const words = e instanceof Error ? e.message : "";
      const [away, outdated] = [TURNED_AWAY.test(words), OUTDATED.test(words)];
      // Nothing comes of either, but an earlier one that is still open stays so.
      if (away || outdated) {
        if (older) await note(older);
        else if (!repeats || repeats.turnedAway) await note((attempt = { ...attempt, turnedAway: true }));
      }
      if (away || (older && outdated && round === ROUNDS)) throw new Error(AWAY, { cause: e });
      if (round < ROUNDS && outdated) {
        repeats = older ?? attempt;
        continue;
      }
    }
    if (txHash && /^0x[0-9a-fA-F]{64}$/.test(txHash)) attempt = { ...attempt, txHash: txHash as Hex };
    await note(attempt);
    onStage?.("wait");
    for (let i = 0; i < LOOKS; i++) {
      if (i > 0) await new Promise((r) => setTimeout(r, LOOK_EVERY));
      const found = await look(session, client, attempt).catch(() => null);
      if (found?.state === "done") {
        await note(null);
        return found;
      }
      if (found?.state === "unspent" && attempt.txHash && (await client.getTransactionReceipt({ hash: attempt.txHash }).catch(() => null))?.status === "reverted") {
        if (round === ROUNDS) {
          await note((attempt = { ...attempt, failed: true }));
          break;
        }
        repeats = attempt;
        continue rounds;
      }
    }
    if (attempt.turnedAway) throw new Error(AWAY);
    return { state: "open", attempt };
  }
}
const LOOKS = 12;
const LOOK_EVERY = 2_500;

/** One transaction that took this account's money out of the pool. */
interface Leaving {
  hash: Hex;
  logs: Log[];
  shares: bigint;
  /** The notes it made. */
  made: readonly bigint[];
}
const listedFor = (session: EvmPoolSession, spent: Note) => {
  const { nullifierOf, latest } = insides.get(session)!;
  const nullifier = nullifierOf(spent.commitment);
  return { nullifier, listed: latest()?.spends.find((s) => s.nullifiers.includes(String(nullifier))) };
};
/**
 * What this account put into a payment on the list has to be what left the pool and what came back to
 * it. If it is not, the list has written the note's number into a row where it does not belong.
 */
function addsUp(session: EvmPoolSession, mine: Note[], row: PublicSpend): boolean {
  const { nullifierOf } = insides.get(session)!;
  const made = row.outputs.map(BigInt);
  const worth = (its: (n: Note) => boolean) => mine.reduce((s, n) => s + (its(n) ? BigInt(n.value) : 0n), 0n);
  return worth((n) => row.nullifiers.includes(String(nullifierOf(n.commitment)))) === row.shares + worth((n) => made.includes(BigInt(n.commitment)));
}
/** Whether the public list alone bears out that this account spent every note which counts as spent. Nobody is asked, not even who was paid. */
export async function bearsOut(session: EvmPoolSession): Promise<boolean> {
  const mine = await notesOf(session);
  return mine.filter((n) => n.status === "SPENT").every((n) => {
    const { listed } = listedFor(session, n);
    // What only moved inside the pool has no sum on the list. See payments().
    return !!listed && (listed.shares === 0n || addsUp(session, mine, listed));
  });
}
/**
 * The transaction that spent a note, proven by the number that this account's key
 * alone gives. Nobody's word is taken for it. The pool's public list names it. One
 * that is newer than the list is known by its hash, or by the change it left. The
 * deposit's own transaction is never asked for: the public knows it by the refill
 * wallet.
 */
async function leavingOf(session: EvmPoolSession, client: PoolReader, notes: Note[], spent: Note, hint?: Hex): Promise<Leaving | null> {
  const { nullifier, listed } = listedFor(session, spent);
  const later = notes.filter((n) => same(n.label, spent.label) && BigInt(n.createdAtBlock) > BigInt(spent.createdAtBlock)).sort((a, b) => (BigInt(a.createdAtBlock) < BigInt(b.createdAtBlock) ? -1 : 1));
  for (const hash of new Set([listed?.hash, hint, ...later.map((n) => n.txHash)])) {
    const receipt = hash && (await client.getTransactionReceipt({ hash }).catch(() => null));
    if (!receipt || receipt.status !== "success") continue;
    const log = parseEventLogs({ abi: poolAbi, eventName: "Transacted", logs: receipt.logs }).find((l) => same(l.address, POOL.poolVault) && isAddressEqual(l.args.asset, PP_USDT) && l.args.nullifierHashes.includes(nullifier));
    if (log) return { hash, logs: receipt.logs, shares: log.args.withdrawnValue, made: log.args.outputCommitments };
  }
  return null;
}

/** The USDT that `to` got in a transaction. */
const arrived = (logs: Log[], to: Address): bigint => transfers(logs).reduce((s, l) => s + (same(l.args.to, to) ? l.args.value : 0n) - (same(l.args.from, to) ? l.args.value : 0n), 0n);

/** Seconds after which a payment on the pool's public list stays there. BNB Chain settles within a few. */
const FINAL = 60;
type Found = { state: "open" | "unspent" | "lost" } | { state: "done"; txHash: Hex; received: bigint };
/**
 * The note decides. It can be spent once. So as long as it is there the attempt
 * has not happened, and the payment that spent it settles the attempt: it made
 * this attempt's own notes, or it was another one and this attempt never can
 * happen. Nobody is asked about another one, because only the device that made it
 * knows which wallet it belongs to.
 */
async function look(session: EvmPoolSession, client: PoolReader, a: Attempt): Promise<Found> {
  await session.discoverNotes();
  const mine = await notesOf(session);
  const note = find(mine, a.input);
  if (note?.status === "ACTIVE") return { state: "unspent" };
  if (note?.status === "EXITED") return { state: "lost" };
  if (note?.status !== "SPENT") return { state: "open" };
  const its = (made: readonly bigint[]) => !!a.outputs?.some((o) => made.includes(BigInt(o)));
  const { listed } = listedFor(session, note);
  const another = !!listed && !its(listed.outputs.map(BigInt));
  if (another && !addsUp(session, mine, listed)) return { state: "open" };
  const tx = another ? null : await leavingOf(session, client, mine, note, a.txHash);
  const received = tx && its(tx.made) ? arrived(tx.logs, a.to) : 0n;
  if (received > 0n) return { state: "done", txHash: tx!.hash, received };
  if (!listed || !(another || tx)) return { state: "open" };
  const { timestamp } = await client.getBlock();
  return { state: Number(timestamp) - listed.time >= FINAL ? "lost" : "open" };
}

/**
 * What became of an attempt. "unspent": it has taken nothing so far, but the
 * relayer still holds the proof and no contract makes it expire. So try again
 * only with the same note: then at most one of the two can succeed.
 * "lost": its money left the pool for good and did not bring what this attempt
 * was for, so it can never happen any more. Almost always another device did that.
 */
export async function settleAttempt({ session, client, attempt }: { session: EvmPoolSession; client: PoolReader; attempt: Attempt }): Promise<Found["state"]> {
  return (await look(session, client, attempt).catch(() => ({ state: "open" }) as const)).state;
}

export interface Payment extends Payee {
  /** What left the pool, fee included, as everyone can see it. */
  shares: bigint;
  /** Seconds. */
  time: number;
  hash: Hex;
  /** The notes that it spent. No other payment ever can. */
  spent?: readonly Hex[];
}
/**
 * Everything this account ever paid out in private, whichever device did it,
 * oldest first. The pool's public list has everybody's payments, and only this
 * account's key tells which are its own. `ask` says who got each, for the whole
 * list, so nobody hears which payments belong together. What it says is added to
 * `known`, and it is not asked again until something is missing there: who asks
 * right after a payment has probably made it. Throws when any of it cannot be
 * read: a shorter list would make the crowd look larger than it is.
 */
export async function payments(session: EvmPoolSession, client: PoolReader, ask: (hashes: readonly Hex[]) => Promise<(Payee | null)[]> = payees, known = new Map<Hex, Payee>()): Promise<Payment[]> {
  const unread = (cause?: unknown) => new Error("Your earlier payments could not be read in full.", { cause });
  try {
    const mine = await notesOf(session);
    const spent = mine.filter((n) => n.status === "SPENT").map((note) => ({ note, listed: listedFor(session, note).listed }));
    // A move inside the pool, which another app with the same keys can make, pays nobody. The pool writes it down without an asset, so nobody could say who got it.
    for (const { listed } of spent) if (listed?.shares === 0n) known.set(listed.hash, { to: null, usdt: 0n });
    if (spent.some(({ listed }) => listed && !known.has(listed.hash))) {
      const all = insides.get(session)!.latest()!.spends.filter((s) => same(s.asset, PP_USDT)).map((s) => s.hash);
      (await ask(all)).forEach((who, i) => who && known.set(all[i]!, who));
    }
    const paid = new Map<Hex, Payment>();
    for (const { note, listed } of spent) {
      const tx = listed ? null : await leavingOf(session, client, mine, note);
      // Its change has to be known too. Otherwise what was paid with that change is missing.
      const made = listed?.outputs.map(BigInt) ?? tx?.made ?? [];
      const change = mine.find((m) => made.includes(BigInt(m.commitment)));
      const who = listed ? known.get(listed.hash) : tx && payee(tx.logs);
      if (!change || !who || (listed?.shares && !addsUp(session, mine, listed))) throw unread();
      const { hash, shares } = (listed ?? tx)!;
      paid.set(hash, { ...who, shares, time: listed?.time ?? Number(change.createdAtBlock), hash, spent: [...(paid.get(hash)?.spent ?? []), note.commitment] });
    }
    return [...paid.values()].sort((a, b) => a.time - b.time);
  } catch (e) {
    throw unread(e);
  }
}
