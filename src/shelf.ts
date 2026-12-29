/**
 * One entry of this browser's storage. The keeper runs in a worker, which has no
 * such storage, so the page lends it this one. It is changed in one go, and only
 * by somebody who knows what stands there.
 */
import { STORAGE_KEY as KEY, TEST_KEY } from "./core/config.ts";
import { NAME } from "./name.ts";

/** Its name for some hours of 24 December 2026. */
const OLD_KEY = "hornbill:refill-wallet";

export interface Shelf {
  /** Null when there is nothing. */
  read(): string | null;
  /** Puts `next` in the place of `was`, null for nothing. False when something else stands there by now. Throws unless it has been saved. */
  swap(was: string | null, next: string | null): boolean;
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

export function shelfAt(key: string): Shelf {
  const read = (): string | null => {
    try {
      return localStorage.getItem(key);
    } catch {
      throw new Error(`This browser does not let ${NAME} read its storage. Allow site data for this page, then try again.`);
    }
  };
  return {
    read,
    swap(was, next) {
      if (read() !== was) return false;
      try {
        if (next !== null) localStorage.setItem(key, next);
        else {
          localStorage.removeItem(key);
          // The same words must not stay under the old name. Those of another wallet do: nobody has seen them yet.
          if (key === KEY && wordsIn(was) && wordsIn(localStorage.getItem(OLD_KEY)) === wordsIn(was)) localStorage.removeItem(OLD_KEY);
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
}
export const shelf = shelfAt(KEY);

/** Every entry of the test network. */
export const testKeys = () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter((k) => k.startsWith(TEST_KEY));
/** The one for this copy of the test network. What was kept for an earlier copy goes: its money is gone with it. The refill wallet with real money has another name, and nothing here touches it. */
export function testShelf(id: string): Shelf {
  const mine = TEST_KEY + id;
  try {
    for (const k of testKeys()) if (k !== mine) localStorage.removeItem(k);
  } catch {
    // Reported when it is read.
  }
  return shelfAt(mine);
}
