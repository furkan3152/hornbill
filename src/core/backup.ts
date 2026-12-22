/**
 * The nest key's life on this device: created at random, kept only encrypted
 * with the user's passphrase, and never used twice for the same leaf.
 */
import { gcm } from "@noble/ciphers/aes.js";
import { scryptAsync } from "@noble/hashes/scrypt.js";
import { type Address, bytesToHex, hexToBytes } from "viem";
import type { Hex } from "viem";
import { HSS_LEAVES, LmsKey } from "./lms.ts";
import { nestAddress, nestKey } from "./nest.ts";

export const MIN_PASSPHRASE = 10;
const SCRYPT = { N: 2 ** 17, r: 8, p: 1, dkLen: 32 };

export interface NestFile {
  app: "hornbill";
  version: 2;
  /** The factory the address was computed from, so a later one cannot orphan this nest. */
  factory: Address;
  nest: Address;
  id: Hex;
  root: Hex;
  salt: Hex;
  iv: Hex;
  sealed: Hex;
}

const cipherKey = (passphrase: string, salt: Uint8Array) => scryptAsync(new TextEncoder().encode(passphrase.normalize("NFKC")), salt, SCRYPT);
/** Binds the readable fields, so a changed address does not decrypt. */
const aad = (f: Pick<NestFile, "factory" | "nest" | "id" | "root">) => new TextEncoder().encode(`hornbill:2:${f.factory}:${f.nest}:${f.id}:${f.root}`.toLowerCase());

/** A new random key and its file. The key itself is not returned: every use starts from the file. */
export async function createNest(factory: Address, passphrase: string): Promise<NestFile> {
  if (passphrase.length < MIN_PASSPHRASE) throw new Error(`Use at least ${MIN_PASSPHRASE} characters.`);
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const key = nestKey(LmsKey.fromSeed(crypto.getRandomValues(new Uint8Array(16)), seed));
  const pub = { factory, nest: nestAddress(factory, key), ...key };
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = gcm(await cipherKey(passphrase, salt), iv, aad(pub)).encrypt(seed);
  seed.fill(0);
  return { app: "hornbill", version: 2, ...pub, salt: bytesToHex(salt), iv: bytesToHex(iv), sealed: bytesToHex(sealed) };
}

/** Opens the file and proves that its key owns this nest. A file that passes here can spend. */
export async function openNest(file: NestFile, passphrase: string): Promise<LmsKey> {
  const secret = await cipherKey(passphrase, hexToBytes(file.salt));
  let seed: Uint8Array;
  try {
    seed = gcm(secret, hexToBytes(file.iv), aad(file)).decrypt(hexToBytes(file.sealed));
  } catch {
    throw new Error("That passphrase does not open this vault.");
  }
  const key = LmsKey.fromSeed(hexToBytes(file.id), seed);
  seed.fill(0);
  if (nestKey(key).root.toLowerCase() !== file.root.toLowerCase() || nestAddress(file.factory, file).toLowerCase() !== file.nest.toLowerCase()) throw new Error("This file is damaged: its key does not belong to its vault.");
  return key;
}

export function parseNestFile(text: string): NestFile {
  let f: Partial<NestFile> = {};
  try {
    f = (JSON.parse(text) ?? {}) as Partial<NestFile>;
  } catch {
    /* reported below */
  }
  const hex = (v: unknown, bytes: number) => typeof v === "string" && new RegExp(`^0x[0-9a-fA-F]{${bytes * 2}}$`).test(v);
  if (f.app !== "hornbill" || f.version !== 2 || !hex(f.factory, 20) || !hex(f.nest, 20) || !hex(f.id, 16) || !hex(f.root, 32) || !hex(f.salt, 16) || !hex(f.iv, 12) || !hex(f.sealed, 48))
    throw new Error("This is not a Hornbill vault file.");
  const { factory, nest, id, root, salt, iv, sealed } = f as NestFile;
  return { app: "hornbill", version: 2, factory, nest, id, root, salt, iv, sealed };
}

/** The leaves this device has signed with. */
export interface LeafStore {
  get(nest: Address): number[];
  set(nest: Address, leaves: number[]): void;
}

/**
 * Draws a leaf at random from about a million and remembers it before it is
 * used. Two devices with the same file need not know about each other: with 50
 * signatures between them, the chance that any two share a leaf is about 1 in 850.
 * Even then the contract accepts only one, and one repeat alone rarely gives a key away.
 */
export async function takeLeaf(store: LeafStore, nest: Address, usedOnChain: (leaf: number) => Promise<boolean>): Promise<number> {
  for (;;) {
    // 2^32 is a multiple of 2^20, so the draw is even.
    const leaf = crypto.getRandomValues(new Uint32Array(1))[0]! % HSS_LEAVES;
    const mine = store.get(nest);
    if (mine.includes(leaf) || (await usedOnChain(leaf))) continue;
    store.set(nest, [...store.get(nest), leaf]);
    return leaf;
  }
}
