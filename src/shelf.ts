/**
 * One entry of this browser's storage. The keeper runs in a worker, which has no
 * such storage, so the page lends it this one. It is changed in one go, and only
 * by somebody who knows what stands there.
 */
import { STORAGE_KEY as KEY } from "./core/config.ts";
import { NAME } from "./name.ts";

/** Its name for some hours of 24 December 2026. */
const OLD_KEY = "hornbill:refill-wallet";

export interface Shelf {
  /** Null when there is nothing. */
  read(): string | null;
  /** Puts `next` in the place of `was`, null for nothing. False when something else stands there by now. Throws unless it has been saved. */
  swap(was: string | null, next: string | null): boolean;
}

function read(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    throw new Error(`This browser does not let ${NAME} read its storage. Allow site data for this page, then try again.`);
  }
}

/** Asks the browser not to clear this page's storage by itself. It may refuse. */
async function stay() {
  try {
    if (!(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch {
    // An old browser. The 12 words open the wallet again.
  }
}

/** When the page starts, an entry with the old name gets the new one. Two that differ both stay: the old one may have words that stand nowhere else. */
export function moveIn(): void {
  try {
    const old = localStorage.getItem(OLD_KEY);
    if (old === null) return;
    if (localStorage.getItem(KEY) === null) localStorage.setItem(KEY, old);
    if (localStorage.getItem(KEY) === old) localStorage.removeItem(OLD_KEY);
  } catch {
    // Then it stays where it is.
  }
}
const wordsIn = (text: string | null): unknown => {
  try {
    return (JSON.parse(text!) as { words?: unknown } | null)?.words;
  } catch {
    return undefined;
  }
};

/** For a program that has no storage: it forgets everything when it ends. */
export function inMemory(): Shelf {
  let text: string | null = null;
  return { read: () => text, swap: (was, next) => was === text && ((text = next), true) };
}

export const shelf: Shelf = {
  read,
  swap(was, next) {
    if (read() !== was) return false;
    try {
      if (next !== null) localStorage.setItem(KEY, next);
      else {
        localStorage.removeItem(KEY);
        // The same words must not stay under the old name. Those of another wallet do: nobody has seen them yet.
        if (wordsIn(was) && wordsIn(localStorage.getItem(OLD_KEY)) === wordsIn(was)) localStorage.removeItem(OLD_KEY);
      }
    } catch {
      // Reported below.
    }
    // What comes next relies on it, so it is read back.
    if (read() !== next) throw new Error(`This browser could not save, so ${NAME} stopped here. Free some space or leave private browsing, then try again.`);
    if (was === null) void stay();
    return true;
  },
};
