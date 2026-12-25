/** One transaction of the refill wallet, in the words that everything here shares. It pulls in nothing, so the front page stays light. */
import type { Hex } from "viem";

export interface TxRequest {
  to: string;
  data?: string;
  value?: string | bigint;
}
/** Hears the hash, and how many transactions the wallet had made before. The transaction goes out once this is done. */
export type OnSent = (hash: Hex, count: number) => void | Promise<void>;
/** Sends one transaction from the refill wallet. Resolves to its hash once it has succeeded. */
export type Send = (tx: TxRequest, onSent?: OnSent) => Promise<Hex>;

/**
 * Aave does more work once its clock has moved since the estimate, so an exact estimate can run out of gas.
 * The limit stays on the chain for good. Half as much again is the most common margin among the wallets that
 * take these steps one by one. One that nobody else has would mark every refill wallet as ours.
 */
export const withGasMargin = (estimate: bigint) => (estimate * 15n) / 10n;

/** The refill wallet cannot pay the network. A small wallet must not help out: that payment would tie the two together for everyone. */
export class NoFee extends Error {
  constructor() {
    super("The refill wallet has too little BNB for the network fee. Send a little more to it from your savings wallet, never from a small one. Then try again.");
  }
}
/** Also in the words of a node or a library. */
export const isNoFee = (e: unknown) => e instanceof NoFee || /insufficient funds/i.test(String((e as Error | null)?.message));

/** A node that says this has the transaction already, or a block that is newer than it. */
export const isOut = (e: unknown) => /already ?(known|imported|exists)|known transaction|nonce (is )?too low/i.test(String((e as Error | null)?.message));
/** Only that its number is used up. Another transaction may have it. */
export const isUsedUp = (e: unknown) => /nonce (is )?too low/i.test(String((e as Error | null)?.message));

/** The transaction was signed and offered, but nobody has seen it succeed or fail yet. */
export class Unconfirmed extends Error {
  readonly hash: Hex;
  /** How many transactions the wallet had made before it. Left out when it has succeeded and only its details could not be read. */
  readonly count?: number;
  /** False when no node ever said that it has it. It may have gone out all the same. */
  readonly taken: boolean;
  constructor(hash: Hex, count?: number, taken = true) {
    super(taken ? "It was sent, but BNB Chain has not confirmed it yet. Look at the transaction before you try again." : "BNB Chain has not said that it took this step, so nobody knows whether it went out. Give it a few minutes before you try again.");
    this.hash = hash;
    this.count = count;
    this.taken = taken;
  }
}
