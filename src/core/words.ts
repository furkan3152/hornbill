/**
 * The refill wallet: an ordinary wallet made of twelve ordinary words, on this
 * device. Any wallet app opens it with the same words, so nobody needs us
 * to get at the money.
 */
import { mnemonicToSeedSync, validateMnemonic } from "@scure/bip39";
import { type Address, type Hex, type LocalAccount, type PublicClient, keccak256 } from "viem";
import { HDKey, english, generateMnemonic, hdKeyToAccount } from "viem/accounts";
import { CHAIN_ID, GAS_PRICE_MOST } from "./config.ts";
import { sealOf } from "./seal.ts";
import { NoFee, type OnSent, type Send, type TxRequest, Unconfirmed, isNoFee, isOut, isUsedUp, withGasMargin } from "./tx.ts";

const COUNT = 12;

export const makeWords = (): string => generateMnemonic(english);
/** An account that signs on this device, and the seal on what it does in the pool. */
export type RefillWallet = LocalAccount & { seal: Hex };
/** The first account of these words, which is the one that every wallet app shows first. */
export function accountOf(words: string): RefillWallet {
  const seed = mnemonicToSeedSync(words);
  return { ...hdKeyToAccount(HDKey.fromMasterSeed(seed)), seal: sealOf(seed) };
}

/** The words as somebody typed or pasted them: with numbers, bullets or signs that nobody sees, or on a Turkish keyboard. */
export const wordsIn = (typed: string): string[] => typed.normalize("NFKD").toLowerCase().replace(/[\p{M}\u00ad\u200c\u200d\u2060]/gu, "").replace(/ı/g, "i").split(/\P{L}+/u).filter(Boolean);
/** All twelve on one line. Throws a sentence that says what is wrong. */
export function readWords(typed: string): string {
  const words = wordsIn(typed);
  if (words.length === 0) throw new Error(`Type the ${COUNT} words.`);
  if (words.length !== COUNT) throw new Error(`${words.length === 1 ? "This is 1 word" : `These are ${words.length} words`}. There should be ${COUNT}.`);
  const unknown = [...new Set(words.filter((w) => !english.includes(w)))].map((w) => `“${w.slice(0, 20)}”`);
  if (unknown.length === 1) throw new Error(`${unknown[0]} is not one of the words that wallets use. Check its spelling.`);
  if (unknown.length > 1) throw new Error(`${unknown.slice(0, -1).join(", ")} and ${unknown.at(-1)} are not words that wallets use. Check their spelling.`);
  const phrase = words.join(" ");
  if (!validateMnemonic(phrase, english)) throw new Error("These words do not belong together. One of them is wrong, or two of them have changed places.");
  return phrase;
}

/** An equal chance for each of `n`. */
const dice = (n: number) => crypto.getRandomValues(new Uint32Array(1))[0]! % n;
const shuffled = <T>(l: readonly T[]): T[] => {
  const out = [...l];
  for (let i = out.length - 1; i > 0; i--) {
    const j = dice(i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
};

export interface Question {
  /** 1 to 12. */
  place: number;
  word: string;
  choices: string[];
}
/**
 * Three of the words, to be found on the paper they were written on. The wrong
 * choices are words of the same twelve, so a list in the wrong order shows too.
 */
export function quiz(words: string): Question[] {
  const list = words.split(" ");
  return shuffled(list.map((_, i) => i))
    .slice(0, 3)
    .sort((a, b) => a - b)
    .map((i) => {
      const word = list[i]!;
      const wrong = new Set(shuffled(list));
      while (wrong.size < 4) wrong.add(english[dice(english.length)]!);
      wrong.delete(word);
      return { place: i + 1, word, choices: shuffled([word, ...[...wrong].slice(0, 3)]) };
    });
}

export type SendingChain = Pick<PublicClient, "estimateGas" | "getTransactionCount" | "getGasPrice" | "sendRawTransaction" | "getTransactionReceipt">;
const LOOK_EVERY = 1_000;
const LOOKS = 90;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The network's price for one unit of gas, as a server names it. */
export function fairPrice(price: bigint): bigint {
  if (price > GAS_PRICE_MOST) throw new Error("BNB Chain's price for this step looks wrong, so nothing was sent. Try again in a minute.");
  return price;
}

/**
 * Signs on this device and sends. Resolves once the transaction has succeeded.
 * It is written down before it goes out: when only the answer gets lost, the
 * chain still tells what became of it.
 */
export function sender(account: LocalAccount, chain: SendingChain): Send {
  let next = 0;
  return async (tx: TxRequest, onSent?: OnSent) => {
    const call = { to: tx.to as Address, data: tx.data as Hex | undefined, value: BigInt(tx.value ?? 0) };
    const [estimate, made, price] = await Promise.all([chain.estimateGas({ account: account.address, ...call }), chain.getTransactionCount({ address: account.address }), chain.getGasPrice()]);
    // Only what has landed counts: what is sent after something that got stuck then takes its place, so that no more than one of the two goes through.
    // The node that answers may be a block behind our own last transaction.
    const nonce = Math.max(made, next);
    // The network's own price in the old form: the most common look among the wallets here that take these steps one by one.
    const raw = await account.signTransaction({ ...call, type: "legacy", chainId: CHAIN_ID, nonce, gasPrice: fairPrice(price), gas: withGasMargin(estimate) });
    const hash = keccak256(raw);
    await onSent?.(hash, nonce);
    let [taken, usedUp, unpaid] = [false, false, false];
    const offer = () => chain.sendRawTransaction({ serializedTransaction: raw }).then(() => void (taken = true), (e) => void ([taken, usedUp, unpaid] = [isOut(e), isUsedUp(e), isNoFee(e)]));
    await offer();
    for (let i = 0; i < LOOKS; i++) {
      const receipt = await chain.getTransactionReceipt({ hash }).catch(() => null);
      if (receipt?.status === "success") {
        next = nonce + 1;
        return hash;
      }
      if (receipt) throw new Error("This step failed on BNB Chain. Your money has not moved.");
      // A node checks this first, so then nothing should have gone out. After any other trouble it may have.
      if (unpaid && i > 0) throw new NoFee();
      // Perhaps no node has it. The same signed bytes again can land only once.
      if (!taken && !unpaid) await offer();
      await pause(LOOK_EVERY);
    }
    throw new Unconfirmed(hash, nonce, taken && !usedUp);
  };
}
