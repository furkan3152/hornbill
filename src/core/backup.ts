/**
 * The vault key's life on this device: created at random, kept only encrypted
 * with the user's passphrase, and never used twice for the same leaf
 * on it. Two devices that hold the same file are kept apart by lanes, below.
 */
import { gcm } from "@noble/ciphers/aes.js";
import { scryptAsync } from "@noble/hashes/scrypt.js";
import { type Address, bytesToHex, hexToBytes } from "viem";
import type { Hex } from "viem";
import { LEAVES } from "./lms.ts";

export const MIN_PASSPHRASE = 10;
/** Leaves skipped after a restore: the backup file cannot know what was signed after it was saved. */
export const RESTORE_SKIP = 16;
/**
 * A device signs only with leaves of its own lane: 0 where the vault was made,
 * a random other one after a restore. Two restored copies can still draw the
 * same lane (1 in 7), so one device at a time stays the rule.
 */
export const LANES = 8;
const SCRYPT = { N: 2 ** 17, r: 8, p: 1, dkLen: 32 };

export interface VaultFile {
  app: "hornbill";
  version: 1;
  vault: Address;
  id: Hex;
  root: Hex;
  salt: Hex;
  iv: Hex;
  sealed: Hex;
}

const cipherKey = (passphrase: string, salt: Uint8Array) => scryptAsync(new TextEncoder().encode(passphrase.normalize("NFKC")), salt, SCRYPT);
/** Binds the readable fields, so a changed address does not decrypt. */
const aad = (f: Pick<VaultFile, "vault" | "id" | "root">) => new TextEncoder().encode(`hornbill:1:${f.vault.toLowerCase()}:${f.id}:${f.root}`);

export async function sealSeed(seed: Uint8Array, passphrase: string, pub: { vault: Address; id: Hex; root: Hex }): Promise<VaultFile> {
  if (passphrase.length < MIN_PASSPHRASE) throw new Error(`Use at least ${MIN_PASSPHRASE} characters.`);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = gcm(await cipherKey(passphrase, salt), iv, aad(pub)).encrypt(seed);
  return { app: "hornbill", version: 1, ...pub, salt: bytesToHex(salt), iv: bytesToHex(iv), sealed: bytesToHex(sealed) };
}

export async function openSeed(file: VaultFile, passphrase: string): Promise<Uint8Array> {
  const key = await cipherKey(passphrase, hexToBytes(file.salt));
  try {
    return gcm(key, hexToBytes(file.iv), aad(file)).decrypt(hexToBytes(file.sealed));
  } catch {
    throw new Error("That passphrase does not open this vault.");
  }
}

export function parseVaultFile(text: string): VaultFile {
  let f: Partial<VaultFile> = {};
  try {
    f = JSON.parse(text) as Partial<VaultFile>;
  } catch {
    /* reported below */
  }
  const hex = (v: unknown, bytes: number) => typeof v === "string" && new RegExp(`^0x[0-9a-fA-F]{${bytes * 2}}$`).test(v);
  if (f.app !== "hornbill" || f.version !== 1 || !hex(f.vault, 20) || !hex(f.id, 16) || !hex(f.root, 32) || !hex(f.salt, 16) || !hex(f.iv, 12) || !hex(f.sealed, 48))
    throw new Error("This is not a Hornbill vault file.");
  return f as VaultFile;
}

/** Where the next unused leaf is remembered. */
export interface LeafStore {
  get(vault: Address): number | null;
  set(vault: Address, leaf: number): void;
}

/**
 * Takes a leaf before it is used, so a crash or a failed transaction can only
 * waste a leaf on this device, never sign with it twice.
 */
export function takeLeaf(store: LeafStore, vault: Address, onChain: number, lane = 1 + (crypto.getRandomValues(new Uint32Array(1))[0]! % (LANES - 1))): number {
  const kept = store.get(vault);
  const from = kept === null ? onChain + RESTORE_SKIP : Math.max(kept, onChain);
  const mine = (kept ?? lane) % LANES;
  const leaf = from + ((mine - (from % LANES) + LANES) % LANES);
  if (leaf >= LEAVES) throw new Error("This vault has used all its signatures.");
  store.set(vault, leaf + LANES);
  return leaf;
}
