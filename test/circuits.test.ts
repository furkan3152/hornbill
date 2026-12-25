/** The proof files, as the browser takes them from our server. */
import { createHash } from "node:crypto";
import { DEFAULT_CIRCUIT_MANIFEST, ProofService } from "@0xbow/privacy-pools-v2-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CIRCUITS, circuitsAt, loadAhead } from "../src/core/circuits.ts";
import { readable } from "../src/readable.ts";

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

describe("a proof file on a line that breaks off", () => {
  type Said = { gives?: number[]; from?: number; status?: number; breaks?: true };
  let ranges: [string | null, string | null, RequestCache | undefined][];
  /** Each question gets the next answer: these bytes, and then the line breaks or not. `from`: the place in the file where they begin. */
  const line = (...answers: (Said | "no line")[]) => {
    ranges = [];
    vi.stubGlobal("fetch", async (_: string, o: RequestInit) => {
      const h = new Headers(o.headers);
      ranges.push([h.get("range"), h.get("if-range"), o.cache]);
      const a = answers.shift();
      if (!a || a === "no line") throw new TypeError("Failed to fetch");
      const body = new ReadableStream({
        pull(c) {
          const next = a.gives?.shift();
          if (next !== undefined) c.enqueue(new Uint8Array([next]));
          else if (a.breaks) c.error(new TypeError("network error"));
          else c.close();
        },
      });
      return new Response(body, { status: a.status ?? (a.from ? 206 : 200), headers: a.from ? { "content-range": `bytes ${a.from}-2/3` } : {} });
    });
    return circuitsAt("/circuits", manifest).getProvingKey;
  };
  const tag = `"${sha.slice(0, 32)}"`;
  const DID_NOT = "A proof file did not load. Check your connection and try again.";

  it("goes on where it stopped, if it is still the same file", async () => {
    const get = line({ gives: [1], breaks: true }, { from: 1, gives: [2], breaks: true }, { from: 2, gives: [3] });
    expect(await get("deposit")).toEqual(good);
    // A browser's own store has a use for whole files only.
    expect(ranges).toEqual([[null, null, undefined], ["bytes=1-50000", tag, "no-store"], ["bytes=2-50001", tag, "no-store"]]);
    // It is not in the browser's store, so it is kept here.
    expect([await get("deposit"), ranges.length]).toEqual([good, 3]);
  });
  it("keeps what has come for the next try, when nothing more comes now", async () => {
    const get = line({ gives: [1, 2], breaks: true }, "no line", { from: 2, breaks: true }, { from: 2, gives: [3] });
    for (let press = 0; press < 2; press++) await expect(get("deposit")).rejects.toThrow(DID_NOT);
    expect(await get("deposit")).toEqual(good);
    expect(ranges.map(([r]) => r)).toEqual([null, "bytes=2-50001", "bytes=2-50001", "bytes=2-50001"]);
  });
  it("begins again with a server that knows no pieces, and does not ask it for ever", async () => {
    expect(await line({ gives: [1], breaks: true }, { gives: [1, 2, 3] })("deposit")).toEqual(good);
    const same = (): Said => ({ gives: [1, 2], breaks: true });
    await expect(line(same(), same(), same())("deposit")).rejects.toThrow(DID_NOT);
    expect(ranges.length).toBe(2);
  });
  it("asks for little at a time after a break, and for more as long as the line holds", async () => {
    const long = new Uint8Array(1_000_000).fill(7);
    const print = createHash("sha256").update(long).digest("hex");
    ranges = [];
    vi.stubGlobal("fetch", async (_: string, o: RequestInit) => {
      const range = new Headers(o.headers).get("range");
      ranges.push([range, null, undefined]);
      const [from, to] = (range?.match(/\d+/g) ?? [0, 1e9]).map(Number) as [number, number];
      const some = long.slice(from, to + 1);
      if (range) return new Response(some, { status: 206, headers: { "content-range": `bytes ${from}-${from + some.length - 1}/${long.length}` } });
      let begun = false;
      return new Response(new ReadableStream({ pull: (c) => (begun ? c.error(new TypeError("network error")) : ((begun = true), c.enqueue(some.slice(0, 100_000)))) }));
    });
    const all = { wasmSha256: print, provingKeySha256: print, verificationKeySha256: print };
    expect(Buffer.from(await circuitsAt("/circuits", { deposit: all }).getProvingKey("deposit")).equals(long)).toBe(true);
    expect(ranges.map(([r]) => r)).toEqual([null, "bytes=100000-299999", "bytes=300000-699999", "bytes=700000-1499999"]);
  });
  it("takes no piece that begins somewhere else", async () => {
    const get = line({ gives: [1, 2], breaks: true }, { from: 1, gives: [2, 3] }, { gives: [1, 2, 3] });
    await expect(get("deposit")).rejects.toThrow(DID_NOT);
    expect(await get("deposit")).toEqual(good);
    expect(ranges.map(([r]) => r)).toEqual([null, "bytes=2-50001", null]);
  });
  it("is whole when only the end of the line was missing", async () => {
    expect(await line({ gives: [1, 2, 3], breaks: true }, { status: 416 })("deposit")).toEqual(good);
  });
  it("is thrown away as a whole when the pieces do not make the right one", async () => {
    const get = line({ gives: [9], breaks: true }, { from: 1, gives: [2, 3] }, { gives: [1, 2, 3] }, { gives: [1, 2, 3] });
    expect(await get("deposit")).toEqual(good);
    expect(ranges[2]).toEqual([null, null, "reload"]);
    const bad = line({ gives: [9], breaks: true }, { from: 1, gives: [2, 3] }, { gives: [9], breaks: true }, { from: 1, gives: [2, 3] }, { gives: [1, 2, 3] });
    await expect(bad("deposit")).rejects.toThrow("not the one");
    expect(await bad("deposit")).toEqual(good);
    expect(ranges.map(([r]) => r)).toEqual([null, "bytes=1-50000", null, "bytes=1-50000", null]);
  });
  it("is loaded once when two want it at the same time", async () => {
    const get = line({ gives: [1], breaks: true }, { from: 1, gives: [2, 3] });
    expect(await Promise.all([get("deposit"), get("deposit")])).toEqual([good, good]);
    expect(ranges.length).toBe(2);
  });
});

describe("why a proof file did not come", () => {
  const DID_NOT = "A proof file did not load. Check your connection and try again.";
  const UNKNOWN = "Something went wrong. Look at your balances, then try again.";
  /** What a person reads. The SDK stands between the files and the page, and puts words of its own in front. */
  const told = (files: object) => new ProofService({ circuitArtifacts: files as never, groth16Prover: {} as never }).loadCircuit("deposit").then(() => null, readable);
  it.each<[string, () => Response | Promise<Response>, string]>([
    ["our server gives out no more today", () => Response.json({ error: "Your network has downloaded the proof files too often today. Try again tomorrow." }, { status: 429 }), "Your network has downloaded the proof files too often today. Try again tomorrow."],
    ["somebody else answers", () => new Response("<h1>502</h1>", { status: 502 }), DID_NOT],
    ["somebody else answers with an object of his own", () => Response.json({ error: { message: "no" } }, { status: 502 }), DID_NOT],
    ["there is no line", () => Promise.reject(new TypeError("Failed to fetch")), DID_NOT],
    ["the line breaks off", () => new Response(new ReadableStream({ start: (c) => c.error(new TypeError("network error")) })), DID_NOT],
    ["a page comes in its place, as in a hotel", () => new Response("<h1>Sign in</h1>"), "A proof file is not the one that the pool's own code names, so Overcoat stopped. Nothing was sent."],
  ])("is told in our own words when %s", async (_, answer, text) => {
    vi.stubGlobal("fetch", async () => answer());
    expect(await told(circuitsAt("/circuits", manifest))).toBe(text);
  });
  it("is not told in anybody else's words", async () => {
    for (const words of ["ENOENT: no such file or directory, open '/home/me/wasm'", "The tree is not ready."]) expect(await told({ getWasm: () => Promise.reject(new Error(words)), getProvingKey: async () => good })).toBe(UNKNOWN);
  });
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
