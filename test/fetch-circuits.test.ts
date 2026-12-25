/** Getting the pool's proof files over a line that is slow, goes silent or says no, and onto a disk that is full. */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import * as disk from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { download, get } from "../scripts/fetch-circuits.ts";

vi.mock("node:fs/promises", { spy: true });

/** The far end of the line. */
let line: ReadableStreamDefaultController<Uint8Array>;
let status: number;
let stopped: boolean;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  [status, stopped] = [200, false];
  vi.stubGlobal("fetch", async (_: string, { signal }: RequestInit) => {
    const body = new ReadableStream<Uint8Array>({ start: (c) => void (line = c) });
    signal!.addEventListener("abort", () => {
      stopped = true;
      line.error(signal!.reason);
    });
    return new Response(body, { status });
  });
});
afterEach(() => (vi.useRealTimers(), vi.unstubAllGlobals()));

it("waits for a slow line as long as something still comes", async () => {
  const all = download("http://gateway/file");
  for (let i = 1; i <= 20; i++) {
    await vi.advanceTimersByTimeAsync(25_000);
    line.enqueue(new Uint8Array([i]));
  }
  line.close();
  expect(await all).toEqual(Uint8Array.from({ length: 20 }, (_, i) => i + 1));
});

it("gives up on a line that is silent for half a minute, so that the next place is asked", async () => {
  const said = download("http://gateway/file").then(() => "all", () => "gave up");
  await vi.advanceTimersByTimeAsync(29_000);
  line.enqueue(new Uint8Array([1]));
  await vi.advanceTimersByTimeAsync(29_000);
  expect(stopped).toBe(false);
  await vi.advanceTimersByTimeAsync(2_000);
  expect([await said, stopped]).toEqual(["gave up", true]);
});

it("takes no refusal for the file, and does not stay on the line for the rest of it", async () => {
  status = 429;
  await expect(download("http://gateway/file")).rejects.toThrow("429");
  expect(stopped).toBe(true);
});

describe("a file", () => {
  const WHOLE = "the whole file";
  const SHA = createHash("sha256").update(WHOLE).digest("hex");
  let dir: string;
  let asked: string[];
  /** What each gateway gives out, one after the other. The last one stays. */
  function gateways(...give: string[]) {
    asked = [];
    vi.stubGlobal("fetch", async (url: string) => (asked.push(new URL(url).host), new Response(give[Math.min(asked.length, give.length) - 1])));
  }
  /** Gets it to the end, however long it waits between two tries. */
  const got = async () => {
    let end = "";
    void get(join(dir, "zkey"), "cid", SHA).then(() => (end = "there"), (e: Error) => (end = e.message));
    // The disk takes real time.
    while (!end) await vi.advanceTimersByTimeAsync(1_000).then(() => new Promise((r) => setImmediate(r)));
    return end;
  };
  const lies = () => Object.fromEntries(readdirSync(dir).map((f) => [f, readFileSync(join(dir, f), "utf8")]));
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "circuits-"));
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => (vi.restoreAllMocks(), rmSync(dir, { recursive: true })));

  it("comes from the next gateway when one gives out another, and takes the place of a broken one", async () => {
    writeFileSync(join(dir, "zkey"), "the who");
    gateways("something else", WHOLE);
    expect(await got()).toBe("there");
    expect([asked, new Set(asked).size]).toEqual([asked.slice(0, 2), 2]);
    expect(lies()).toEqual({ zkey: WHOLE });
    // Then it is not loaded again.
    gateways(WHOLE);
    expect([await got(), asked]).toEqual(["there", []]);
  });

  it("is loaded once when the disk is full, which is said, and leaves nothing that looks whole", async () => {
    gateways(WHOLE);
    const { writeFile } = await vi.importActual<typeof disk>("node:fs/promises");
    vi.mocked(disk.writeFile).mockImplementation(async (path) => {
      await writeFile(path as string, "the who");
      throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    });
    expect(await got()).toBe(`The disk is full, so ${join(dir, "zkey")} could not be saved. Free some space, then type "npm run circuits" again.`);
    expect(asked).toHaveLength(1);
    expect(lies()).toEqual({});
  });

  it("is given up when no gateway has the right one", async () => {
    gateways("something else");
    // Nor does a broken one stay, which would pass for whole.
    writeFileSync(join(dir, "zkey"), "the who");
    expect(await got()).toBe(`${join(dir, "zkey")} could not be downloaded. Check your connection, then type "npm run circuits" again.`);
    expect([asked.length, lies()]).toEqual([9, {}]);
  });
});
