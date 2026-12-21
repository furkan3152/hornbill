/** What stays on this device: encrypted vault files and the next unused leaf of each. Nothing else is stored. */
import type { Address } from "viem";
import { type LeafStore, type VaultFile, parseVaultFile } from "./core/backup.ts";

const VAULT = "unlisted:vault";
const leafKey = (v: Address) => `unlisted:leaf:${v.toLowerCase()}`;

export const leaves: LeafStore = {
  get: (v) => {
    const s = localStorage.getItem(leafKey(v));
    return s === null ? null : Number(s);
  },
  set: (v, leaf) => localStorage.setItem(leafKey(v), String(leaf)),
};

export function savedVault(): VaultFile | null {
  try {
    return parseVaultFile(localStorage.getItem(VAULT) ?? "");
  } catch {
    return null;
  }
}
export const saveVault = (f: VaultFile) => localStorage.setItem(VAULT, JSON.stringify(f));
