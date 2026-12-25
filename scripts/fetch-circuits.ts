/**
 * Downloads the Privacy Pools circuit files this app proves with into
 * public/circuits and checks each against the SHA-256 pinned in the SDK.
 * Files that already match are kept, so this is cheap to run before every build.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { DEFAULT_CIRCUIT_MANIFEST } from "@0xbow/privacy-pools-v2-sdk";
import { pieces } from "../server/capped.ts";
import { CIRCUITS } from "../src/core/circuits.ts";

const GATEWAYS = ["https://gateway.pinata.cloud/ipfs", "https://ipfs.io/ipfs", "https://dweb.link/ipfs"];
const manifest = DEFAULT_CIRCUIT_MANIFEST as Record<string, Record<string, string>>;
const digest = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** On a slow line a file takes minutes. So it gives up only when nothing at all has come for this long. */
const SILENT_MS = 30_000;
/** The largest file has 28 MB. */
const MOST = 100_000_000;
export async function download(url: string): Promise<Uint8Array> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), SILENT_MS);
  try {
    const res = await fetch(url, { signal: stop.signal });
    if (!res.ok) throw new Error(String(res.status));
    const parts: Uint8Array[] = [];
    for await (const part of pieces(res.body!, MOST, stop.signal)) {
      parts.push(part);
      timer.refresh();
    }
    return new Uint8Array(Buffer.concat(parts));
  } finally {
    clearTimeout(timer);
    stop.abort();
  }
}

async function get(name: string, file: string, cid: string, sha: string) {
  const path = `public/circuits/${name}/${file}`;
  const have = await readFile(path).catch(() => null);
  if (have && digest(have) === sha) return;
  for (let attempt = 0; attempt < 9; attempt++) {
    try {
      const bytes = await download(`${GATEWAYS[attempt % GATEWAYS.length]}/${cid}`);
      if (digest(bytes) !== sha) throw new Error("checksum mismatch");
      await writeFile(path, bytes);
      console.log(`${path} ${(bytes.length / 1e6).toFixed(1)} MB`);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
  throw new Error(`could not download ${path}`);
}

if (process.argv[1]?.endsWith("fetch-circuits.ts")) {
  await Promise.all(
    CIRCUITS.map(async (name) => {
      const m = manifest[name];
      if (!m) throw new Error(`SDK has no circuit ${name}`);
      await mkdir(`public/circuits/${name}`, { recursive: true });
      await get(name, "wasm", m.wasm!, m.wasmSha256!);
      await get(name, "zkey", m.provingKey!, m.provingKeySha256!);
      await get(name, "vkey.json", m.verificationKey!, m.verificationKeySha256!);
    }),
  );
}
