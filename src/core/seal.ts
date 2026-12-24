/**
 * The seal. The pool's SDK makes an account's keys out of one signature of its
 * wallet. Whoever works out the wallet's private key can make that signature
 * again, and the public key to work it out from stands on the chain for ever.
 * A large quantum computer could do it. So this gives the SDK 65 bytes in
 * its place that come from the 12 words by hashes alone. See docs/seal.md.
 */
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { Address, Hex } from "viem";

/** Goes where the SDK expects the signature. `seed`: what the 12 words stand for (BIP-39). Never change this: it is the only way to the money. */
export function sealOf(seed: Uint8Array): Hex {
  const bytes = hkdf(sha256, seed, undefined, utf8ToBytes("sealed account v1"), 64);
  // In a signature these are two numbers below the order of the curve, and the SDK checks that.
  bytes[0]! &= 0x7f;
  bytes[32]! &= 0x7f;
  return `0x${bytesToHex(bytes)}1b`;
}

/** What 0xbow's own app calls an account key. By its documents it should open this account there, which nobody has tried. Whoever has it can spend what is in the pool. `secret`: see `openKeys`. */
export const accountKeyOf = (address: Address, secret: Hex) => btoa(JSON.stringify({ kind: "ppv2-account-key", v: 1, address, signature: secret }));
