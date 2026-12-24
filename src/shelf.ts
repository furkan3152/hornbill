/**
 * One entry of this browser's storage. The keeper runs in a worker, which has no
 * such storage, so the page lends it this one. It is changed in one go, and only
 * by somebody who knows what stands there.
 */
import { STORAGE_KEY as KEY } from "./core/config.ts";
import { NAME } from "./name.ts";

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
      if (next === null) localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, next);
    } catch {
      // Reported below.
    }
    // What comes next relies on it, so it is read back.
    if (read() !== next) throw new Error(`This browser could not save, so ${NAME} stopped here. Free some space or leave private browsing, then try again.`);
    if (was === null) void stay();
    return true;
  },
};
