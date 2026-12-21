/**
 * Downloads the Privacy Pools circuit files this app proves with into
 * public/circuits and checks each against the SHA-256 pinned in the SDK.
 * Files that already match are kept, so this is cheap to run before every build.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { DEFAULT_CIRCUIT_MANIFEST } from "@0xbow/privacy-pools-v2-sdk";
import { CIRCUITS } from "../src/core/circuits.ts";

const GATEWAYS = ["https://gateway.pinata.cloud/ipfs", "https://ipfs.io/ipfs", "https://dweb.link/ipfs"];
const manifest = DEFAULT_CIRCUIT_MANIFEST as Record<string, Record<string, string>>;
const digest = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

async function get(name: string, file: string, cid: string, sha: string) {
  const path = `public/circuits/${name}/${file}`;
  const have = await readFile(path).catch(() => null);
  if (have && digest(have) === sha) return;
  for (let attempt = 0; attempt < 9; attempt++) {
    try {
      const res = await fetch(`${GATEWAYS[attempt % GATEWAYS.length]}/${cid}`, { signal: AbortSignal.timeout(90_000) });
      if (!res.ok) throw new Error(String(res.status));
      const bytes = new Uint8Array(await res.arrayBuffer());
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
