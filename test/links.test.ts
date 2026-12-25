/** How often our server looks up who filled a small wallet, or who got a payment. One stranger must not use up the look-ups of everybody. */
import { type Hex, toHex } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { USDC, USDT } from "../src/core/config.ts";

const OF = "0x00000000000000000000000000000000000b0b02";
const wallet = (n: number) => toHex(n, { size: 20 });
const row = (from: string, coin = USDT, value = 5n * 10n ** 18n) => ({ from, to: OF, category: "erc20", hash: `0x${"ab".repeat(32)}`, metadata: { blockTimestamp: "2026-12-20T10:00:00.000Z" }, rawContract: { value: toHex(value), address: coin } });
/** What the node knows about payments to this wallet. */
let incoming: object[];
let signals: AbortSignal[];
beforeEach(() => {
  [incoming, signals] = [[], []];
  vi.resetModules();
  vi.stubEnv("BSC_RPC_URL", "https://node.example/v2/key");
  vi.stubGlobal("fetch", async (_: string, i: RequestInit) => {
    signals.push(i.signal!);
    const calls = JSON.parse(String(i.body)) as { id: number; method: string }[];
    return Response.json(calls.map(({ id, method }) => ({ id, result: method === "eth_getTransactionReceipt" ? null : { transfers: id === 0 ? incoming : [] } })));
  });
});
afterEach(() => (vi.useRealTimers(), vi.unstubAllEnvs(), vi.unstubAllGlobals()));
type Run = (r: Request) => Promise<Response>;
const ask = (run: Run, body: unknown, ip?: string, signal?: AbortSignal) => run(new Request("http://x/", { method: "POST", signal, headers: ip ? { "x-client-ip": ip } : {}, body: typeof body === "string" ? body : JSON.stringify(body) }));
const load = async (name = "links") => (await import(`../server/${name}.ts`)).POST as Run;

describe.each([
  ["links", 20, { of: OF }],
  ["payouts", 30, { hashes: [toHex(1, { size: 32 }) as Hex] }],
] as const)("/api/%s", (name, most, body) => {
  it("counts every visitor alone, and starts again after a minute", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const run = await load(name);
    const often = async (ip?: string) => {
      for (let i = 0; i < 60; i++) {
        const r = await ask(run, body, ip);
        if (r.status !== 200) return [i, r.status, Number(r.headers.get("retry-after")) > 0];
      }
    };
    for (const ip of ["1.1.1.1", "2.2.2.2", undefined]) expect(await often(ip)).toEqual([most, 429, true]);
    vi.advanceTimersByTime(59_000);
    expect((await ask(run, body, "1.1.1.1")).status).toBe(429);
    vi.advanceTimersByTime(1_000);
    expect((await ask(run, body, "1.1.1.1")).status).toBe(200);
  });
  it("refuses politely what is no JSON, and stops asking the node when the visitor has gone", async () => {
    const run = await load(name);
    expect((await ask(run, "no json", "3.3.3.3")).status).toBe(400);
    const gone = new AbortController();
    await ask(run, body, "3.3.3.3", gone.signal);
    expect(signals[0]!.aborted).toBe(false);
    gone.abort();
    expect(signals[0]!.aborted).toBe(true);
  });
});

it("has a ceiling for everybody together, because each look-up costs the node a lot", async () => {
  const run = await load();
  let passed = 0;
  for (let i = 0; i < 300; i++) if ((await ask(run, { of: OF }, `10.0.0.${i % 100}`)).status === 200) passed++;
  expect(passed).toBe(200);
});
it("has look-ups left for somebody new while ten strangers ask as often as they may", async () => {
  const run = await load();
  for (let i = 0; i < 10; i++) while ((await ask(run, { of: OF }, `10.0.0.${i}`)).status === 200);
  expect((await ask(run, { of: OF }, "5.6.7.8")).status).toBe(200);
});
it("names the last five that filled a wallet, in USDT or USDC, and never the wallet itself", async () => {
  incoming = [row(OF), row(wallet(1), USDC, 10n ** 18n), row(wallet(9), USDC, 10n ** 18n - 1n), ...[2, 3, 4, 5, 6, 7].map((n) => row(wallet(n)))];
  const { last } = (await (await ask(await load(), { of: OF })).json()) as { last: { from: string; coin: string }[] };
  expect(last.map((l) => [l.from, l.coin])).toEqual([[wallet(1), "USDC"], ...[2, 3, 4, 5].map((n) => [wallet(n), "USDT"])]);
});
it("reads no answer that is longer than any real one, also when it would make sense", async () => {
  const run = await load();
  for (const [n, status] of [[3_900_000, 200], [4_000_000, 502]] as const) {
    vi.stubGlobal("fetch", async () => Response.json([{ id: 0, result: { transfers: [], pad: "x".repeat(n) } }, { id: 1, result: { transfers: [] } }]));
    expect([n, (await ask(run, { of: OF })).status]).toEqual([n, status]);
  }
});
