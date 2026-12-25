import { DEFAULT_CIRCUIT_MANIFEST } from "@0xbow/privacy-pools-v2-sdk";
import { bytesToHex } from "viem";
import { NAME } from "../name.ts";
import { unloaded } from "../readable.ts";
import type { Keeper } from "./keeper.ts";

/** The circuits that proofs are made with here: deposit, ragequit, and spends of one or two notes. */
export const CIRCUITS = ["deposit", "ragequit", "transact_1x1", "transact_1x2", "transact_2x1", "transact_2x2"] as const;

const LOST = "A proof file did not load. Check your connection and try again.";
/** The least that is asked for after a break, in bytes. */
const LEAST = 50_000;
const lost = () => Promise.reject(unloaded(LOST));

/**
 * The proof files as a page gets them. The SDK names the hash of each, and one that
 * has another hash is not used. The hash also stands in the address, so the browser
 * may keep a file for good. A copy that broke on the way there is loaded once more.
 * On a line that breaks off, what has come stays, and only the rest is asked for.
 */
export function circuitsAt(base: string, manifest = DEFAULT_CIRCUIT_MANIFEST as Record<string, Record<string, string>>) {
  const file = (name: string, hash: string) => {
    /** What has come of a file whose line broke off, also when it is whole by now: the browser's own store does not get it. `last`: how much the last try brought. */
    const begun = new Map<string, { parts: Uint8Array<ArrayBuffer>[]; size: number; last: number; whole: boolean }>();
    const load = async (circuit: string) => {
      const want = manifest[circuit]![hash]!;
      const get = async (cache?: RequestCache) => {
        const now = begun.get(circuit) ?? { parts: [], size: 0, last: 0, whole: false };
        while (!now.whole) {
          const had = now.size;
          // Our server counts what it sends for the day, also what a broken line swallows, so nobody asks for much more than the line has brought at once.
          const end = had + Math.max(LEAST, 2 * now.last) - 1;
          // It names a file by the first half of its hash. Whoever has the beginning of another one gets the whole of it.
          const rest: RequestInit = { cache: "no-store", headers: { range: `bytes=${had}-${end}`, "if-range": `"${want.slice(0, 32)}"` } };
          const res = await fetch(`${base}/${circuit}/${name}?v=${want}`, had ? rest : { cache }).catch(lost);
          if (had && res.status === 416) {
            // There is nothing after what has come.
            now.whole = true;
            break;
          }
          if (!res.ok) {
            const said = (await res.json().catch(() => null))?.error;
            throw unloaded(typeof said === "string" ? said : LOST);
          }
          const [, from, all] = /^bytes (\d+)-\d+\/(\d+)$/.exec(res.headers.get("content-range") ?? "") ?? [];
          if (had && res.status === 206 && Number(from) !== had) {
            begun.delete(circuit);
            return lost();
          }
          // Whoever knows no pieces sends all of it again.
          if (res.status !== 206) [now.parts, now.size] = [[], 0];
          try {
            for (const reader = res.body!.getReader(); ; ) {
              const { done, value } = await reader.read();
              if (done) break;
              now.parts.push(value);
              now.size += value.length;
            }
            now.whole = res.status !== 206 || now.size === Number(all);
          } catch {
            begun.set(circuit, now);
          }
          now.last = now.size - had;
          // It goes on only as long as each try brings more.
          if (!now.whole && now.size <= had) return lost();
        }
        const bytes = new Uint8Array(await new Blob(now.parts).arrayBuffer());
        now.parts = [bytes];
        if (bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))) === `0x${want}`) return bytes;
        begun.delete(circuit);
        return null;
      };
      const bytes = (await get()) ?? (await get("reload"));
      if (!bytes) throw unloaded(`A proof file is not the one that the pool's own code names, so ${NAME} stopped. Nothing was sent.`);
      return bytes;
    };
    /** Two that want the same file at the same time get the same one. */
    const under = new Map<string, ReturnType<typeof load>>();
    return (circuit: string) => {
      if (!under.has(circuit)) under.set(circuit, load(circuit).finally(() => under.delete(circuit)));
      return under.get(circuit)!;
    };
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
