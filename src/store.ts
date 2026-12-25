/**
 * What stays on this device: one entry, in plain text. Whoever can open this
 * browser can use the refill wallet, and the page says so. An entry that cannot
 * be read throws: taken for empty, it could cost the words or pay twice.
 */
import { type Address, type Hex, isAddress } from "viem";
import type { Attempt } from "./core/spend.ts";
import { readWords } from "./core/words.ts";
import { NAME } from "./name.ts";
import type { Shelf } from "./shelf.ts";
import type { Far } from "./threads/wire.ts";

export interface SmallWallet {
  at: Address;
  /** Seconds. */
  since: number;
  /** The big wallet that filled it before, as the person named it. */
  big?: Address;
  /** The start of the day that was drawn for its next refill, in seconds. */
  day?: number;
}
/** A deposit that was sent and not seen to land yet. `count`: transactions the wallet had made before it. */
export interface SentDeposit {
  hash: Hex;
  count: number;
  commitment: Hex;
  /** Seconds. */
  at: number;
}
/** Another step of the refill wallet that nobody has seen land. `commitment`: the deposit that it takes out in public. */
export type SentStep = Omit<SentDeposit, "commitment"> & { commitment?: Hex };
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
  step?: SentStep;
  /** The payment under way. */
  attempt?: Attempt;
}

const VERSION = 1;

export class Damaged extends Error {
  constructor() {
    super("What this browser kept of your refill wallet can no longer be read. Your money is safe. Open the wallet again with your 12 words.");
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
    const { deposit: d, step: s, attempt: a } = k;
    const ok =
      version === VERSION &&
      readWords(k.words) === k.words &&
      list(k.small, (s) => address(s.at) && count(s.since) && maybe(s.big, address) && maybe(s.day, count)) &&
      list(k.payers, address) &&
      maybe(k.homes, (l) => list(l, address)) &&
      (!d || (hash(d.hash) && count(d.count) && hash(d.commitment) && count(d.at))) &&
      (!s || (hash(s.hash) && count(s.count) && maybe(s.commitment, hash) && count(s.at))) &&
      (!a || (address(a.to) && amount(a.usdt) && amount(a.shares) && hash(a.input) && count(a.at) && maybe(a.gas, (g) => g === true) && maybe(a.home, (h) => h === true) && maybe(a.outputs, (o) => list(o, hash)) && maybe(a.txHash, hash) && maybe(a.turnedAway, (t) => t === true) && maybe(a.failed, (f) => f === true)));
    if (ok) return k;
  } catch {
    // Reported below.
  }
  throw new Damaged();
}

function written(next: Kept): string {
  const text = JSON.stringify({ version: VERSION, ...next });
  try {
    parse(text);
  } catch {
    throw new Error(`This could not be saved, so ${NAME} stopped here. Nothing was sent.`);
  }
  return text;
}
const readable = (text: string): Kept | null => {
  try {
    return parse(text);
  } catch {
    return null;
  }
};

export interface Store {
  /** Null when nothing is kept. */
  kept(): Promise<Kept | null>;
  /**
   * Puts what `to` makes of the entry in its place, in one go: when another tab was
   * faster, `to` runs again on what that one has left there. Gives back what is kept
   * then. `broken`: an entry that can no longer be read counts as none.
   */
  change(to: (old: Kept | null) => Kept | null, o?: { broken?: boolean }): Promise<Kept | null>;
  /** Runs `work` unless somebody else is in the middle of something of this name. */
  withLock<T>(name: string, work: () => Promise<T>): Promise<T>;
}

export const storeOn = (shelf: Shelf | Far<Shelf>): Store => ({
  async kept() {
    const text = await shelf.read();
    return text === null ? null : parse(text);
  },
  async change(to, { broken = false } = {}) {
    for (;;) {
      const text = await shelf.read();
      const old = text === null ? null : broken ? readable(text) : parse(text);
      const next = to(old);
      if (next === old && (old || text === null)) return old;
      if (old && next && old.words !== next.words) throw new Error("This browser already keeps another refill wallet. Forget that one first, if you have its 12 words.");
      if (old?.attempt && next?.attempt && next.attempt.input !== old.attempt.input) throw new Error("The last payment is still open. Nothing else leaves until it is settled.");
      if (await shelf.swap(text, next && written(next))) return next;
    }
  },
  withLock,
});

/** Another tab is in the middle of something. */
export class Busy extends Error {
  constructor() {
    super(`${NAME} is busy with another step, perhaps in another tab. Try again in a moment.`);
  }
}

/** Also among the tabs of this browser. */
export async function withLock<T>(name: string, work: () => Promise<T>): Promise<T> {
  if (!globalThis.navigator?.locks) throw new Error(`This browser is too old to use ${NAME} safely in more than one tab. Please update it.`);
  return navigator.locks.request(`refill-wallet:${name}`, { ifAvailable: true }, (lock) => {
    if (!lock) throw new Busy();
    return work();
  }) as Promise<T>;
}
