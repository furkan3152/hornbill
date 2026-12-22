/**
 * What stays on this device. Nest files are locked with their passphrase; what
 * ties them to a pool account is sealed with that account's viewing key. An entry
 * that cannot be read throws: taken for empty, it could cost a key or buy twice.
 */
import { type Address, type Hex, isAddress } from "viem";
import { type LeafStore, type NestFile, parseNestFile } from "./core/backup.ts";
import type { Buy } from "./core/checks.ts";
import type { SignedOrder } from "./core/exit.ts";
import { HSS_LEAVES } from "./core/lms.ts";
import { type Plan, follows, openPlan, parseAttempt, planSlot, sameNotes, seal, sealPlan, slotName, unseal } from "./core/plan.ts";
import type { Attempt } from "./core/spend.ts";

const NEST = "hornbill:nest:";
const ACTIVE = "hornbill:active";
const low = (a: Address) => a.toLowerCase();

const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    throw new Error("This browser does not let Hornbill read its storage. Allow site data for this page, then try again.");
  }
};
/** Written and read back: what comes next relies on it. */
const write = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* reported below */
  }
  if (read(key) !== value) throw new Error("This browser could not save, so Hornbill stopped here. Free some space or leave private browsing, then try again.");
};
const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/* Nests. Each file has an entry of its own, so two tabs cannot write over each other's. */

function nestAt(address: string): NestFile | null {
  const text = read(NEST + address.toLowerCase());
  if (text === null) return null;
  try {
    const f = parseNestFile(text);
    if (low(f.nest) === address.toLowerCase()) return f;
  } catch {
    /* reported below */
  }
  throw new Error(`The saved file of vault ${address} is damaged on this device. It was not deleted. Load your backup of that vault file to go on.`);
}

/** Every nest entry on this device, and its file where it can be read. */
function allNests(): { nest: Address; file: NestFile | null }[] {
  read(ACTIVE);
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!);
  return keys.filter((k) => k.startsWith(NEST)).sort().map((k) => {
    const nest = k.slice(NEST.length) as Address;
    try {
      return { nest, file: nestAt(nest) };
    } catch {
      return { nest, file: null };
    }
  });
}
/** Every nest on this device that can be read. */
export const nests = (): NestFile[] => allNests().flatMap((n) => n.file ?? []);
/** The nests whose entry cannot be read. Their backup brings them back. */
export const damagedNests = (): Address[] => allNests().filter((n) => !n.file).map((n) => n.nest);

/** Whether a nest is in use whose backup is proven, or whose file is damaged and waits for its backup. */
function inUse(): boolean {
  try {
    const f = activeNest();
    return f !== null && backupProven(f);
  } catch {
    return true;
  }
}

/**
 * Keeps a nest file. It takes the place of the nest in use only when that one is
 * not proven either: a new nest must not hide the savings in an old one. An older
 * entry for the same nest is set aside, never written over.
 */
export function addNest(f: NestFile): void {
  const keep = inUse();
  const file = parseNestFile(JSON.stringify(f));
  const text = JSON.stringify(file);
  const key = NEST + low(file.nest);
  const old = read(key);
  if (old !== null && old !== text) {
    let n = 1;
    while (read(`hornbill:old-nest:${low(file.nest)}:${n}`) !== null) n++;
    write(`hornbill:old-nest:${low(file.nest)}:${n}`, old);
  }
  write(key, text);
  if (!keep) setActiveNest(file.nest);
}

export function setActiveNest(nest: Address): void {
  if (!nestAt(nest)) throw new Error("This vault is not on this device.");
  write(ACTIVE, low(nest));
}

/** The nest in use, else the first one here, else null. Throws when the only ones here are damaged. */
export function activeNest(): NestFile | null {
  const a = read(ACTIVE);
  const chosen = a !== null && isAddress(a, { strict: false }) ? nestAt(a) : null;
  if (chosen) return chosen;
  const all = allNests();
  return all.find((n) => n.file)?.file ?? (all[0] ? nestAt(all[0].nest) : null);
}

const provenKey = (f: NestFile) => `hornbill:proven:${low(f.nest)}`;
/** Whether the user has opened a saved copy of exactly this file with its passphrase. */
export const backupProven = (f: NestFile): boolean => read(provenKey(f)) === f.sealed;
/** From now on this is the nest in use. */
export function markBackupProven(f: NestFile): void {
  write(provenKey(f), f.sealed);
  setActiveNest(f.nest);
}

const leafKey = (nest: Address) => `hornbill:leaves:${low(nest)}`;
export const leaves: LeafStore = {
  get(nest) {
    const text = read(leafKey(nest));
    if (text === null) return [];
    const l = parsed(text);
    if (!Array.isArray(l) || !l.every((n) => Number.isInteger(n) && n >= 0 && n < HSS_LEAVES)) throw new Error("The list of signatures this vault has used could not be read, so nothing was signed. Your money is still in the vault: open its file in another browser to reach it.");
    return l as number[];
  },
  /** Only ever grows, whatever another tab has added meanwhile. */
  set(nest, more) {
    write(leafKey(nest), JSON.stringify([...new Set([...leaves.get(nest), ...more])]));
  },
};

/* Things under way. */

export interface Slot<T> {
  /** Null when nothing is kept. Throws when something is, but cannot be read. */
  get(): T | null;
  /** Null forgets it. */
  save(v: T | null): void;
  /** Throws away an entry that cannot be read, once the user has said so. One that can be read stays. */
  forget(): void;
}
function forgetAt(key: string, get: () => unknown) {
  try {
    if (get() === null) return;
  } catch {
    return localStorage.removeItem(key);
  }
  throw new Error("This entry can be read, so it was not forgotten. What it describes may still go through.");
}

function parseSignedOrder(x: unknown): SignedOrder | null {
  const s = (x ?? {}) as SignedOrder;
  const hex = (v: unknown) => typeof v === "string" && /^0x([0-9a-fA-F]{2})*$/.test(v);
  const n = (v: unknown) => typeof v === "string" && /^\d{1,78}$/.test(v);
  const a = (v: unknown) => typeof v === "string" && isAddress(v, { strict: false });
  const o = s.order;
  const ok =
    a(s.factory) && a(s.nest) && Number.isInteger(s.leaf) && s.leaf >= 0 && s.leaf < HSS_LEAVES && n(s.since) && (s.txHash === undefined || hex(s.txHash)) && hex(s.id) && hex(s.root) && hex(s.sig) && typeof o === "object" && o !== null && n(o.gas) && n(o.deadline) &&
    Array.isArray(o.calls) && o.calls.length > 0 && o.calls.every((c) => c && a(c.to) && n(c.value) && hex(c.data)) &&
    Array.isArray(o.gains) && o.gains.every((g) => g && a(g.token) && a(g.holder) && n(g.least));
  return ok ? s : null;
}

/** The order that was signed and not seen to land yet. Anyone could send it, so it is not secret. */
export function openOrder(nest: Address): Slot<SignedOrder> {
  const key = `hornbill:order:${low(nest)}`;
  const get = () => {
    const text = read(key);
    if (text === null) return null;
    const o = parseSignedOrder(parsed(text));
    if (!o || low(o.nest) !== low(nest)) throw new Error("The last signed order of this vault could not be read. Look at the vault on BscScan before you sign another one.");
    return o;
  };
  return {
    get,
    save(o) {
      if (o === null) return localStorage.removeItem(key);
      const old = get();
      if (old && old.sig !== o.sig) throw new Error("An order from this vault is still open. Wait until it goes through or runs out.");
      if (!parseSignedOrder(o) || low(o.nest) !== low(nest)) throw new Error("This order could not be saved, so it was not sent. Your money is still in the vault.");
      write(key, JSON.stringify(o));
    },
    forget: () => forgetAt(key, get),
  };
}

/** `count`: transactions the wallet had made before it. Once it has made more, this hash or its replacement is through. */
export interface SentDeposit {
  hash: Hex;
  count: number;
}

/** What belongs to one pool account. The names of the entries come from its viewing key, not from the wallet's address. */
export function accountStore(viewingKey: Hex) {
  const sealed = <T>(what: string, check: (x: unknown) => T | null, unreadable: string) => {
    const key = slotName(viewingKey, what);
    const get = (): T | null => {
      const text = read(key);
      if (text === null) return null;
      let v: T | null = null;
      try {
        v = check(unseal(text, viewingKey, what));
      } catch {
        /* reported below */
      }
      if (v === null) throw new Error(unreadable);
      return v;
    };
    return {
      get,
      save(v: T | null): void {
        if (v === null) return localStorage.removeItem(key);
        if (check(v) === null) throw new Error("This could not be saved, so Hornbill stopped here. Nothing was sent.");
        write(key, seal(v, viewingKey, what));
      },
      forget: () => forgetAt(key, get),
    };
  };

  const attempt = sealed<Attempt>("spend", parseAttempt, "The last move out of the pool could not be read. Check your vault and the pool before you try again. Nothing was sent now.");
  const bought = sealed<{ nest: string; time: number; shares: string }[]>(
    "bought",
    (x) => (Array.isArray(x) && x.every((b) => b && typeof b.nest === "string" && Number.isFinite(b.time) && /^\d{1,78}$/.test(b.shares)) ? x : null),
    "The list of your earlier buys could not be read, so the crowd cannot be checked.",
  );
  const planKey = planSlot(viewingKey);
  const getPlan = () => openPlan(read(planKey), viewingKey);

  return {
    /** A deposit that was sent and not seen to land yet. */
    deposit: sealed<SentDeposit>("deposit", (x) => (/^0x[0-9a-fA-F]{64}$/.test((x as SentDeposit)?.hash) && Number.isInteger((x as SentDeposit).count) ? (x as SentDeposit) : null), "The last deposit could not be read. Look at your wallet's history before you put in more.") as Slot<SentDeposit>,
    /** The spend under way. Another one cannot take its place: it could pay twice. */
    attempt: {
      get: attempt.get,
      save(a: Attempt | null) {
        const old = a && attempt.get();
        if (old && !sameNotes(old.inputs, a.inputs)) throw new Error("The last move out of the pool is still open. Nothing else leaves until it is confirmed.");
        attempt.save(a);
      },
      forget: attempt.forget,
    } as Slot<Attempt>,
    /** Refuses to forget an open buy, also when a page left open in another tab tries to. */
    plan: {
      get: getPlan,
      save(p: Plan | null) {
        const old = getPlan();
        if (old && !follows(old, p)) throw new Error("The plan has changed in another tab, or a buy is still open. Reload the page and look again.");
        if (p === null) return localStorage.removeItem(planKey);
        write(planKey, sealPlan(p, viewingKey));
      },
      forget: () => forgetAt(planKey, getPlan),
    } as Slot<Plan>,
    /** Throws a plan away that can no longer be read. A buy that was open then may still land. */
    dropUnreadablePlan() {
      try {
        getPlan();
      } catch {
        localStorage.removeItem(planKey);
      }
    },
    /** Every buy that reached a nest from this device, for the privacy checks. */
    buysInto: (nest: Address): Buy[] => (bought.get() ?? []).filter((b) => b.nest === low(nest)).map((b) => ({ time: b.time, shares: BigInt(b.shares) })),
    /** `time` is the attempt's, so settling one buy twice counts it once. */
    addBuy(nest: Address, b: Buy) {
      const l = bought.get() ?? [];
      if (l.some((x) => x.nest === low(nest) && x.time === b.time)) return;
      bought.save([...l, { nest: low(nest), time: b.time, shares: String(b.shares) }]);
    },
  };
}
export type AccountStore = ReturnType<typeof accountStore>;

/** Runs `fn` unless another tab is in the middle of the same thing. Read what is stored inside `fn`, not before. */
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
