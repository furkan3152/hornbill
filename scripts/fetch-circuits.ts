/**
 * Downloads the Privacy Pools circuit files this app proves with into
 * public/circuits and checks each against the SHA-256 pinned in the SDK.
 * Files that already match are kept, so this is cheap to run before every build.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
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

const AGAIN = 'then type "npm run circuits" again.';
/** Under its own name a file is always whole: recover.ts looks at the name alone. */
async function save(path: string, bytes: Uint8Array) {
  const part = `${path}.part`;
  try {
    await writeFile(part, bytes);
    await rename(part, path);
  } catch (e) {
    await rm(part, { force: true });
    if (!["ENOSPC", "EDQUOT"].includes((e as { code?: string }).code ?? "")) throw e;
    throw new Error(`The disk is full, so ${path} could not be saved. Free some space, ${AGAIN}`, { cause: e });
  }
  console.log(`${path} ${(bytes.length / 1e6).toFixed(1)} MB`);
}

export async function get(path: string, cid: string, sha: string) {
  const have = await readFile(path).catch(() => null);
  if (have && digest(have) === sha) return;
  if (have) await rm(path);
  for (let attempt = 0; attempt < 9; attempt++) {
    const bytes = await download(`${GATEWAYS[attempt % GATEWAYS.length]}/${cid}`).catch(() => null);
    if (bytes && digest(bytes) === sha) return save(path, bytes);
    await new Promise((r) => setTimeout(r, 1000 * attempt));
  }
  throw new Error(`${path} could not be downloaded. Check your connection, ${AGAIN}`);
}

if (process.argv[1]?.endsWith("fetch-circuits.ts")) {
  await Promise.all(
    CIRCUITS.map(async (name) => {
      const m = manifest[name];
      if (!m) throw new Error(`SDK has no circuit ${name}`);
      const dir = `public/circuits/${name}`;
      await mkdir(dir, { recursive: true });
      await get(`${dir}/wasm`, m.wasm!, m.wasmSha256!);
      await get(`${dir}/zkey`, m.provingKey!, m.provingKeySha256!);
      await get(`${dir}/vkey.json`, m.verificationKey!, m.verificationKeySha256!);
    }),
  ).catch((e: Error) => {
    // The others would go on loading.
    console.error(e.message);
    process.exit(1);
  });
}
