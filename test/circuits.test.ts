/** The proof files, as the browser takes them from our server. */
import { createHash } from "node:crypto";
import { DEFAULT_CIRCUIT_MANIFEST } from "@0xbow/privacy-pools-v2-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CIRCUITS, circuitsAt, loadAhead } from "../src/core/circuits.ts";

const good = new Uint8Array([1, 2, 3]);
const sha = createHash("sha256").update(good).digest("hex");
const manifest = { deposit: { wasmSha256: sha, provingKeySha256: sha, verificationKeySha256: sha } };
let asked: [string, RequestCache | undefined][];
/** The server, or whatever the browser has kept, gives these out one after the other. */
const says = (...files: (Uint8Array | number)[]) => {
  asked = [];
  vi.stubGlobal("fetch", async (url: string, o?: RequestInit) => {
    asked.push([url, o?.cache]);
    const next = files.shift()!;
    return typeof next === "number" ? new Response("", { status: next }) : new Response(next as never);
  });
};
afterEach(() => void vi.unstubAllGlobals());

it("loads each proof file by the hash that the pool's SDK names for it", async () => {
  says(good, good, good);
  const files = circuitsAt("/circuits", manifest);
  for (const get of [files.getWasm, files.getProvingKey, files.getVerificationKey]) expect(await get("deposit")).toEqual(good);
  expect(asked.map(([url]) => url)).toEqual(["wasm", "zkey", "vkey.json"].map((f) => `/circuits/deposit/${f}?v=${sha}`));
  // Without a list of its own it takes the one that comes with the SDK.
  for (const name of CIRCUITS) expect(Object.keys((DEFAULT_CIRCUIT_MANIFEST as Record<string, object>)[name]!)).toEqual(expect.arrayContaining(["wasmSha256", "provingKeySha256", "verificationKeySha256"]));
});

it("makes no proof with a file that is not the one the SDK names, and asks past the browser's own copy first", async () => {
  const bad = new Uint8Array([1, 2, 4]);
  const { getProvingKey } = circuitsAt("/circuits", manifest);
  // The browser keeps such a file for a year, so a broken copy would stay.
  says(bad, good);
  expect(await getProvingKey("deposit")).toEqual(good);
  expect(asked.map(([, cache]) => cache)).toEqual([undefined, "reload"]);
  says(bad, bad);
  await expect(getProvingKey("deposit")).rejects.toThrow("not the one");
  says(404);
  await expect(getProvingKey("deposit")).rejects.toThrow("did not load");
});

it("says in our own server's words when it gives out no more today, and in its own when somebody else answers", async () => {
  const { getProvingKey } = circuitsAt("/circuits", manifest);
  vi.stubGlobal("fetch", async () => Response.json({ error: "Try again tomorrow." }, { status: 429 }));
  await expect(getProvingKey("deposit")).rejects.toThrow(/^Try again tomorrow\.$/);
  for (const page of ["<h1>502</h1>", "{}", "null"]) {
    vi.stubGlobal("fetch", async () => new Response(page, { status: 503 }));
    await expect(getProvingKey("deposit")).rejects.toThrow("did not load");
  }
});

describe("the proof files that are loaded before they are needed", () => {
  /** What is asked for when the wallet opens, and what after each thing it learns about the pool. */
  function opened() {
    const got: string[] = [];
    const get = (kind: string) => async (name: string) => (got.push(`${name} ${kind}`), Promise.reject(new Error("no line")));
    const watchers = new Set<() => void>();
    let ready: object[] | null = null;
    const files = { getWasm: get("wasm"), getProvingKey: get("zkey"), getVerificationKey: get("vkey") } as unknown as ReturnType<typeof circuitsAt>;
    loadAhead(files, { watch: (fn: () => void) => (watchers.add(fn), () => void watchers.delete(fn)), view: () => ({ pool: ready && { ready } }) } as never);
    const all = (...names: string[]) => names.flatMap((n) => ["wasm", "zkey", "vkey"].map((k) => `${n} ${k}`));
    expect(got.splice(0)).toEqual(all("deposit", "ragequit"));
    return { all, learns: (now: object[] | null) => ((ready = now), [...watchers].forEach((fn) => fn()), got.splice(0)) };
  }
  it("brings those of a payment before the relayer's minute begins, for whoever opens a wallet that can pay", () => {
    const { all, learns } = opened();
    expect([learns(null), learns([{}]), learns([{}])]).toEqual([[], all("transact_1x1"), []]);
  });
  it("does not tell our server when a deposit has been approved, which would name it", () => {
    const { learns } = opened();
    expect([learns(null), learns([]), learns([{}])]).toEqual([[], [], []]);
  });
});
