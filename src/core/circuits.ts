import { DEFAULT_CIRCUIT_MANIFEST } from "@0xbow/privacy-pools-v2-sdk";
import { bytesToHex } from "viem";
import { NAME } from "../name.ts";
import type { Keeper } from "./keeper.ts";

/** The circuits that proofs are made with here: deposit, ragequit, and spends of one or two notes. */
export const CIRCUITS = ["deposit", "ragequit", "transact_1x1", "transact_1x2", "transact_2x1", "transact_2x2"] as const;

/**
 * The proof files as a page gets them. The SDK names the hash of each, and one that
 * has another hash is not used. The hash also stands in the address, so the browser
 * may keep a file for good. A copy that broke on the way there is loaded once more.
 */
export function circuitsAt(base: string, manifest = DEFAULT_CIRCUIT_MANIFEST as Record<string, Record<string, string>>) {
  const file = (name: string, hash: string) => async (circuit: string) => {
    const want = manifest[circuit]![hash]!;
    const get = async (cache?: RequestCache) => {
      const res = await fetch(`${base}/${circuit}/${name}?v=${want}`, { cache });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? "A proof file did not load. Check your connection and try again.");
      const bytes = new Uint8Array(await res.arrayBuffer());
      return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))) === `0x${want}` ? bytes : null;
    };
    const bytes = (await get()) ?? (await get("reload"));
    if (!bytes) throw new Error(`A proof file is not the one that the pool's own code names, so ${NAME} stopped. Nothing was sent.`);
    return bytes;
  };
  return { getWasm: file("wasm", "wasmSha256"), getProvingKey: file("zkey", "provingKeySha256"), getVerificationKey: file("vkey.json", "verificationKeySha256") };
}

/**
 * Puts the proof files into the browser's own store before they are needed. A question for those of a deposit or
 * a public exit would tell our server when the refill wallet makes one. Those of a payment are 21 MB, and on a slow
 * line they would use up the minute for which the relayer's terms hold. They come when the wallet opens and can
 * pay. One that has to wait for its approval goes without: they would tell our server when that came.
 */
export function loadAhead(files: ReturnType<typeof circuitsAt>, keeper: Pick<Keeper, "watch" | "view">) {
  const load = (name: (typeof CIRCUITS)[number]) => Object.values(files).forEach((get) => void get(name).catch(() => {}));
  load("deposit");
  load("ragequit");
  const leave = keeper.watch(() => {
    const { pool } = keeper.view();
    if (!pool) return;
    leave();
    if (pool.ready.length) load("transact_1x1");
  });
}
