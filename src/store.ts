/**
 * What stays on this device: one entry, in plain text. Whoever can open this
 * browser can use the refill wallet, and the page says so. An entry that cannot
 * be read throws: taken for empty, it could cost the words or pay twice.
 */
import { type Address, type Hex, isAddress } from "viem";
import { STORAGE_KEY as KEY } from "./core/config.ts";
import type { Attempt } from "./core/spend.ts";
import { readWords } from "./core/words.ts";

export interface SmallWallet {
  at: Address;
  /** Seconds. */
  since: number;
  /** The big wallet that filled it before, as the person named it. */
  big?: Address;
}
/** A deposit that was sent and not seen to land yet. `count`: transactions the wallet had made before it. */
export interface SentDeposit {
  hash: Hex;
  count: number;
  commitment: Hex;
  /** Seconds. */
  at: number;
}
export interface Kept {
  /** Of the refill wallet. */
  words: string;
  /** The one in use is the last. */
  small: SmallWallet[];
  /** Whoever sent USDT to the refill wallet: the person's own big wallets. */
  payers: Address[];
  /** Where money went home to. */
  homes?: Address[];
  deposit?: SentDeposit;
  /** The payment under way. */
  attempt?: Attempt;
}

const VERSION = 1;

export class Damaged extends Error {
  constructor() {
    super("What this browser kept of your refill wallet can no longer be read. Your money is safe. Open the wallet again with your 12 words.");
  }
}

function read(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    throw new Error("This browser does not let Hornbill read its storage. Allow site data for this page, then try again.");
  }
}

const address = (v: unknown): boolean => typeof v === "string" && isAddress(v, { strict: false });
const hash = (v: unknown): boolean => typeof v === "string" && /^0x[0-9a-fA-F]{64}$/.test(v);
const amount = (v: unknown): boolean => typeof v === "string" && /^\d{1,78}$/.test(v);
const count = (v: unknown): boolean => Number.isInteger(v) && (v as number) >= 0;
const maybe = (v: unknown, check: (v: unknown) => boolean) => v === undefined || check(v);
const list = (v: unknown, check: (v: any) => boolean) => Array.isArray(v) && v.every((x) => x && check(x));

function parse(text: string): Kept {
  try {
    const { version, ...k } = JSON.parse(text) as Kept & { version: number };
    const { deposit: d, attempt: a } = k;
    const ok =
      version === VERSION &&
      readWords(k.words) === k.words &&
      list(k.small, (s) => address(s.at) && count(s.since) && maybe(s.big, address)) &&
      list(k.payers, address) &&
      maybe(k.homes, (l) => list(l, address)) &&
      (!d || (hash(d.hash) && count(d.count) && hash(d.commitment) && count(d.at))) &&
      (!a || (address(a.to) && amount(a.usdt) && amount(a.shares) && hash(a.input) && count(a.at) && maybe(a.gas, (g) => g === true) && maybe(a.home, (h) => h === true) && maybe(a.outputs, (o) => list(o, hash)) && maybe(a.txHash, hash)));
    if (ok) return k;
  } catch {
    // Reported below.
  }
  throw new Damaged();
}

/** Null when nothing is kept. */
export function kept(): Kept | null {
  const text = read();
  return text === null ? null : parse(text);
}

/** Written and read back: what comes next relies on it. */
export function keep(next: Kept): void {
  const old = kept();
  if (old && old.words !== next.words) throw new Error("This browser already keeps another refill wallet. Forget that one first, if you have its 12 words.");
  if (old?.attempt && next.attempt && next.attempt.input !== old.attempt.input) throw new Error("The last payment is still open. Nothing else leaves until it is settled.");
  const text = JSON.stringify({ version: VERSION, ...next });
  try {
    parse(text);
  } catch {
    throw new Error("This could not be saved, so Hornbill stopped here. Nothing was sent.");
  }
  try {
    localStorage.setItem(KEY, text);
  } catch {
    // Reported below.
  }
  if (read() !== text) throw new Error("This browser could not save, so Hornbill stopped here. Free some space or leave private browsing, then try again.");
}

/** Only the 12 words open the refill wallet after this. */
export const forget = (): void => localStorage.removeItem(KEY);

/** Runs `fn` unless another tab is in the middle of something. Read what is stored inside `fn`, not before. */
export async function withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  if (!globalThis.navigator?.locks) throw new Error("This browser is too old to use Hornbill safely in more than one tab. Please update it.");
  return navigator.locks.request(`hornbill:${name}`, { ifAvailable: true }, (lock) => {
    if (!lock) throw new Error("Hornbill is busy with another step, perhaps in another tab. Try again in a moment.");
    return fn();
  }) as Promise<T>;
}

/** Asks the browser not to clear this page's storage by itself. False when it will not promise. */
export async function keepStorage(): Promise<boolean> {
  try {
    return (await navigator.storage.persisted()) || (await navigator.storage.persist());
  } catch {
    return false;
  }
}
