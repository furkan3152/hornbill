/** Getting the pool's proof files over a line that is slow, goes silent or says no. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { download } from "../scripts/fetch-circuits.ts";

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
