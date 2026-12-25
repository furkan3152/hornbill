/** The node is paid for. What one page needs in a day has to be there, and no stranger may use up what the others need. */
import { http, createPublicClient, toHex } from "viem";
import { bsc } from "viem/chains";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POOL, USDT } from "../src/core/config.ts";

const DAY = 24 * 3_600_000;
/**
 * What a page asks our server when it looks once, counted with the real one against a node of
 * our own: 3 calls, a balance, 2 block numbers, 4 searches for logs and a block.
 */
const LOOK = 3 * 26 + 20 + 2 * 10 + 4 * 60 + 20;
/** How often it looks in a day: with money ready, while a deposit waits for its approval, and while a wallet that is set up waits for its first money. */
const [READY, WAITING, EMPTY] = [288, 1440, 180 + 210 + 660].map((n) => n * LOOK) as [number, number, number];
const YOURS = "Your network has asked BNB Chain too often today. Try again tomorrow.";
const ALL = "Many people have asked BNB Chain through this page today. Try again tomorrow.";

let asked: { method: string }[];
let urls: string[];
let node: () => Response | Promise<Response>;
beforeEach(() => {
  asked = [];
  urls = [];
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.resetModules();
  vi.stubEnv("BSC_RPC_URL", "https://node.example/v2/key");
  node = () => Response.json({ jsonrpc: "2.0", id: 1, result: "0x1" });
  vi.stubGlobal("fetch", async (url: string, i: RequestInit) => {
    urls.push(url);
    asked.push(...[JSON.parse(String(i.body))].flat());
    return node();
  });
});
afterEach(() => (vi.useRealTimers(), vi.unstubAllEnvs(), vi.unstubAllGlobals()));

const budget = () => import("../server/budget.ts");
/** Uses up what somebody can get, and says how much that was. */
async function drain(who: string, most = Infinity) {
  const { overspent, pay } = await budget();
  let used = 0;
  for (const n of [500, 10]) while (used < most && !overspent(who, n)) (pay(who, n), (used += n));
  return used;
}
const ask = async (name: "rpc" | "links" | "payouts", body: unknown, ip: string, signal?: AbortSignal) => (await import(`../server/${name}.ts`)).POST(new Request("http://x/", { method: "POST", signal, headers: { "x-client-ip": ip }, body: JSON.stringify(body) })) as Promise<Response>;
const call = (method: string, params: unknown[] = []) => ({ jsonrpc: "2.0", id: 1, method, params });
const LOGS = call("eth_getLogs", [{ address: POOL.poolVault, topics: [], fromBlock: "0x1", toBlock: "0x2" }]);

it("has five times what one page asks in its longest day, and less than half of the whole for one visitor", async () => {
  expect([READY, WAITING, EMPTY]).toEqual([108_864, 544_320, 396_900]);
  const one = await drain("1.1.1.1");
  expect(one).toBeGreaterThan(5 * WAITING);
  let all = one;
  for (let i = 0; i < 9; i++) all += await drain(`2.2.2.${i}`);
  // Ten strangers have taken what they could get, and somebody new still has a whole day.
  expect(await drain("3.3.3.3")).toBeGreaterThan(READY);
  for (let i = 0; i < 100; i++) all += await drain(`4.4.4.${i}`);
  expect(await drain("5.5.5.5")).toBe(0);
  expect(one).toBeLessThan(all / 2);
  expect(all).toBeLessThanOrEqual(15_000_000);
  vi.advanceTimersByTime(DAY);
  expect(await drain("1.1.1.1")).toBe(one);
});

it("says plainly that a visitor's day is used up, and lets the others go on", async () => {
  await drain("1.1.1.1");
  const no = await ask("rpc", LOGS, "1.1.1.1");
  expect([no.status, ((await no.json()) as { error: { message: string } }).error.message]).toEqual([429, YOURS]);
  // Whoever asks for the page would wait as long as this says, with everything that comes after. See the next test.
  expect(no.headers.get("retry-after")).toBeNull();
  const links = await ask("links", { of: USDT }, "1.1.1.1");
  expect([links.status, await links.json()]).toEqual([429, { error: YOURS }]);
  expect(asked).toEqual([]);
  expect((await ask("rpc", LOGS, "2.2.2.2")).status).toBe(200);
  for (let i = 0; i < 100; i++) await drain(`4.4.4.${i}`);
  expect(await (await ask("links", { of: USDT }, "3.3.3.3")).json()).toEqual({ error: ALL });
  vi.advanceTimersByTime(DAY);
  for (const ip of ["1.1.1.1", "3.3.3.3"]) expect((await ask("rpc", LOGS, ip)).status).toBe(200);
});

it("still answers quick questions when the day is used up, from a node that costs nothing", async () => {
  await drain("1.1.1.1");
  expect((await ask("rpc", [call("eth_blockNumber"), call("eth_getBalance", [USDT, "latest"])], "1.1.1.1")).status).toBe(200);
  expect(urls).toEqual(["https://bsc-dataseed.bnbchain.org"]);
  // No free node knows the logs of the past.
  expect((await ask("rpc", [call("eth_blockNumber"), LOGS], "1.1.1.1")).status).toBe(429);
  expect((await ask("rpc", call("eth_blockNumber"), "2.2.2.2")).status).toBe(200);
  expect(urls.at(-1)).toBe("https://node.example/v2/key");
});

it("does not keep the page waiting for the next day", async () => {
  await drain("1.1.1.1");
  const { POST } = await import("../server/rpc.ts");
  const fetchFn = async (_: unknown, o?: RequestInit) => POST(new Request("http://x/", { method: "POST", headers: { "x-client-ip": "1.1.1.1" }, body: o!.body! }));
  const page = createPublicClient({ chain: bsc, transport: http("http://x/", { fetchFn }) });
  await expect(page.getLogs({ address: POOL.poolVault, fromBlock: 1n, toBlock: 2n })).rejects.toThrow(YOURS);
}, 10_000);

it("counts each question at its price, whatever comes back, but none that the node did not answer", async () => {
  const { overspent, pay } = await budget();
  // From here on everything comes out of one share.
  pay("1.1.1.1", 200_000);
  const left = () => {
    let [some, none] = [0, 10_000_000];
    while (none - some > 1) {
      const half = (some + none) >> 1;
      if (overspent("1.1.1.1", half)) none = half;
      else some = half;
    }
    return some;
  };
  const price = async (run: () => Promise<Response>) => {
    const before = left();
    await (await run()).text();
    return before - left();
  };
  const rpc = (body: unknown, signal?: AbortSignal) => () => ask("rpc", body, "1.1.1.1", signal);
  const to = [{ to: USDT }, "latest"];
  expect(await price(rpc(call("eth_call", to)))).toBe(26);
  expect(await price(rpc([LOGS, LOGS, call("eth_blockNumber"), call("eth_getBalance", [USDT, "latest"]), call("eth_estimateGas", to)]))).toBe(170);
  expect(await price(() => ask("links", { of: USDT }, "1.1.1.1"))).toBe(240);
  expect(await price(() => ask("payouts", { hashes: Array.from({ length: 60 }, (_, i) => toHex(i, { size: 32 })) }, "1.1.1.1"))).toBe(1200);
  // A question that does not pass never reaches the node.
  expect(await price(rpc(call("eth_getLogs", [{}])))).toBe(0);
  // It worked on that one.
  node = () => Response.json({ error: { code: -32000, message: "too old" } }, { status: 400 });
  expect(await price(rpc(LOGS))).toBe(60);
  // The page asks on and on while the node is down. That must not use up its day.
  for (const down of [() => new Response("no", { status: 503 }), () => new Response("no such key", { status: 401 }), () => new Response("no", { status: 429 }), () => Promise.reject(new TypeError("fetch failed"))]) {
    node = down;
    expect(await price(rpc(LOGS))).toBe(0);
    expect(await price(() => ask("links", { of: USDT }, "1.1.1.1"))).toBe(0);
    expect(await price(() => ask("payouts", { hashes: [toHex(99, { size: 32 })] }, "1.1.1.1"))).toBe(0);
  }
  // Whoever hangs up has asked all the same.
  for (const [name, body, units] of [["rpc", LOGS, 60], ["links", { of: USDT }, 240], ["payouts", { hashes: [toHex(98, { size: 32 })] }, 20]] as const) {
    const gone = new AbortController();
    node = () => new Promise((_, no) => (gone.signal.addEventListener("abort", () => no(gone.signal.reason)), gone.abort()));
    expect([name, await price(() => ask(name, body, "1.1.1.1", gone.signal))]).toEqual([name, units]);
  }
});

it("counts nothing without a key of our own, because then nobody pays", async () => {
  vi.stubEnv("BSC_RPC_URL", "");
  expect(await drain("1.1.1.1", 20_000_000)).toBe(20_000_000);
  expect((await ask("rpc", LOGS, "1.1.1.1")).status).toBe(200);
});
