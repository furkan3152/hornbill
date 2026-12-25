/** The node is paid for. What one page needs in a day has to be there, and no stranger may use up what the others need. */
import { http, createPublicClient, toHex } from "viem";
import { bsc } from "viem/chains";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POOL, PUBLIC_NODES, USDT } from "../src/core/config.ts";

const DAY = 24 * 3_600_000;
/**
 * What a page asks our server when it looks once, counted with the real one against a node of
 * our own: 3 calls, a balance, 2 block numbers, 4 searches for logs and a block. It is one call
 * more while a deposit waits for its approval, less while the pool's index is down, and only
 * 2 calls and a balance while a wallet that is set up waits for its first money.
 */
const LOOK = 3 * 26 + 20 + 2 * 10 + 4 * 60 + 20;
/** By how often it looks in a day: see `delay` in keeper.ts. STUCK is a payment that nobody sees arrive. */
const [READY, WAITING, STUCK, DOWN, EMPTY] = [288 * LOOK, (60 + 276) * (LOOK + 26), (360 + 1380) * LOOK, (4 + 6 + 7 + 286) * 282, (180 + 210 + 660) * 72] as const;
const YOURS = "Your network has asked BNB Chain too often today. Try again tomorrow.";
const ALL = "Many people have asked BNB Chain through this page today. Try again tomorrow.";
const PAID = "https://node.example/v2/key";
/** The free node for quick questions, and the one that knows the logs of the last hour. */
const [FREE, SPARE, RECENT] = ["https://bsc-mainnet.public.blastapi.io", "https://bsc-dataseed1.ninicoin.io", PUBLIC_NODES[0]!];

let asked: { method: string }[];
let urls: string[];
let node: () => Response | Promise<Response>;
/** What the nodes that cost nothing say. */
let free: typeof node;
const good = () => Response.json({ jsonrpc: "2.0", id: 1, result: "0x1" });
/** As they answer about logs that are older than an hour. */
const tooOld = () => Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32701, message: "History has been pruned" } });
beforeEach(() => {
  asked = [];
  urls = [];
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.resetModules();
  vi.stubEnv("BSC_RPC_URL", PAID);
  node = free = good;
  vi.stubGlobal("fetch", async (url: string, i: RequestInit) => {
    urls.push(url);
    asked.push(...[JSON.parse(String(i.body))].flat());
    return url === PAID ? node() : free();
  });
});
afterEach(() => (vi.useRealTimers(), vi.unstubAllEnvs(), vi.unstubAllGlobals()));

const budget = () => import("../server/budget.ts");
/** Uses up what somebody can get, and says how much that was. `past`: of what is kept for the pool's past. */
async function drain(who: string, most = Infinity, past = false) {
  const { overspent, pay } = await budget();
  let used = 0;
  for (const n of [500, 10]) while (used < most && !overspent(who, n, past)) (pay(who, n, past), (used += n));
  return used;
}
const ask = async (name: "rpc" | "links" | "payouts", body: unknown, ip: string, signal?: AbortSignal) => (await import(`../server/${name}.ts`)).POST(new Request("http://x/", { method: "POST", signal, headers: { "x-client-ip": ip }, body: JSON.stringify(body) })) as Promise<Response>;
const call = (method: string, params: unknown[] = []) => ({ jsonrpc: "2.0", id: 1, method, params });
const LOGS = call("eth_getLogs", [{ address: POOL.poolVault, topics: [], fromBlock: "0x1", toBlock: "0x2" }]);

it("has more than one page asks in its longest day, several times what it asks in any other, and less than half of the whole for one visitor", async () => {
  expect([READY, WAITING, STUCK, DOWN, EMPTY]).toEqual([108_864, 135_744, 657_720, 85_446, 75_600]);
  const one = await drain("1.1.1.1");
  expect(one).toBeGreaterThan(2 * STUCK);
  expect(one).toBeGreaterThan(8 * Math.max(READY, WAITING, DOWN, EMPTY));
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
  free = tooOld;
  for (const past of [false, true]) await drain("1.1.1.1", Infinity, past);
  const no = await ask("rpc", LOGS, "1.1.1.1");
  expect([no.status, ((await no.json()) as { error: { message: string } }).error.message]).toEqual([429, YOURS]);
  // Whoever asks for the page would wait as long as this says, with everything that comes after. See the test after the next.
  expect(no.headers.get("retry-after")).toBeNull();
  const links = await ask("links", { of: USDT }, "1.1.1.1");
  expect([links.status, await links.json()]).toEqual([429, { error: YOURS }]);
  expect(urls).toEqual([RECENT]);
  expect((await ask("rpc", LOGS, "2.2.2.2")).status).toBe(200);
  for (let i = 0; i < 100; i++) await drain(`4.4.4.${i}`);
  expect(await (await ask("links", { of: USDT }, "3.3.3.3")).json()).toEqual({ error: ALL });
  vi.advanceTimersByTime(DAY);
  urls = [];
  for (const ip of ["1.1.1.1", "3.3.3.3"]) expect((await ask("rpc", LOGS, ip)).status).toBe(200);
  expect(urls).toEqual([PAID, PAID]);
});

it("still answers when the day is used up, from nodes that cost nothing, and has the pool's past for whoever takes money out", async () => {
  await drain("1.1.1.1");
  expect((await ask("rpc", [call("eth_blockNumber"), call("eth_getBalance", [USDT, "latest"])], "1.1.1.1")).status).toBe(200);
  expect(await (await ask("rpc", LOGS, "1.1.1.1")).json()).toEqual({ jsonrpc: "2.0", id: 1, result: "0x1" });
  expect(urls).toEqual([FREE, RECENT]);
  // No free node knows the logs of the past, however it says so. Part of the budget is kept for them.
  for (free of [tooOld, () => new Response("no", { status: 403 }), () => Promise.reject(new TypeError("fetch failed"))]) {
    urls = [];
    expect(await (await ask("rpc", LOGS, "1.1.1.1")).json()).toEqual({ jsonrpc: "2.0", id: 1, result: "0x1" });
    expect(urls).toEqual([RECENT, PAID]);
  }
  // Those three have cost 60 each. Whoever hangs up before that node is asked has used up nothing.
  const { overspent } = await budget();
  let most = 0;
  while (!overspent("1.1.1.1", most + 60, true)) most += 60;
  const gone = new AbortController();
  free = () => new Promise((_, no) => (gone.signal.addEventListener("abort", () => no(gone.signal.reason)), gone.abort()));
  await ask("rpc", LOGS, "1.1.1.1", gone.signal);
  expect([most, urls.length, overspent("1.1.1.1", most, true)]).toEqual([99_780, 3, null]);
  free = tooOld;
  await drain("1.1.1.1", Infinity, true);
  for (const q of [LOGS, [call("eth_blockNumber"), LOGS]]) expect((await ask("rpc", q, "1.1.1.1")).status).toBe(429);
  expect((await ask("rpc", call("eth_blockNumber"), "2.2.2.2")).status).toBe(200);
  expect(urls.at(-1)).toBe(PAID);
});

it("passes on what a free node says about a quick question, also when that is no", async () => {
  await drain("1.1.1.1");
  const no = { jsonrpc: "2.0", id: 1, error: { code: 3, message: "execution reverted", data: "0x12" } };
  free = () => Response.json(no);
  expect(await (await ask("rpc", call("eth_call", [{ to: USDT }, "latest"]), "1.1.1.1")).json()).toEqual(no);
  expect(urls).toEqual([FREE]);
});

it("asks no node about a small wallet that the browser asks about the refill wallet: one that hears of both could write them down together", async () => {
  await drain("1.1.1.1");
  free = () => new Response("no", { status: 503 });
  await ask("rpc", call("eth_getBalance", [USDT, "latest"]), "1.1.1.1");
  expect(urls).toEqual([FREE, SPARE]);
  for (const url of urls) expect(PUBLIC_NODES).not.toContain(url);
});

it("asks another free node when the first one gives no answer or none in time, but not after a no about the question itself", async () => {
  await drain("1.1.1.1");
  const q = call("eth_call", [{ to: USDT }, "latest"]);
  const busy = { jsonrpc: "2.0", id: 1, error: { code: -32005, message: "limit exceeded" } };
  const none = [() => new Response("<html>", { status: 502 }), () => new Response("slow down", { status: 429 }), () => Promise.reject(new TypeError("fetch failed"))];
  // Some are busy or put a page of their own in the way, and call it an answer.
  for (const bad of [...none, () => new Response("<html>"), () => Response.json(null), () => new Response(""), () => Response.json(busy), () => Response.json(busy, { status: 429 })]) {
    urls = [];
    free = () => (urls.length === 1 ? bad() : good());
    expect(await (await ask("rpc", q, "1.1.1.1")).json()).toEqual({ jsonrpc: "2.0", id: 1, result: "0x1" });
    expect(urls).toEqual([FREE, SPARE]);
  }
  urls = [];
  free = () => Response.json({ jsonrpc: "2.0", id: 1, error: { code: 3, message: "execution reverted", data: "0x12" } }, { status: 400 });
  expect(await (await ask("rpc", q, "1.1.1.1")).json()).toMatchObject({ error: { code: 3, data: "0x12" } });
  expect(urls).toEqual([FREE]);
});

it("has time left for the part that is kept, when a free node takes the question and never answers", async () => {
  await drain("1.1.1.1");
  const waits: [number, AbortController][] = [];
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => (waits.push([ms, new AbortController()]), waits.at(-1)![1].signal));
  vi.stubGlobal("fetch", (url: string, i: RequestInit) => {
    urls.push(url);
    if (url === PAID) return Promise.resolve(good());
    // The shortest wait is over first.
    queueMicrotask(() => waits.sort(([a], [b]) => a - b)[0]![1].abort(new Error("too late")));
    return new Promise((_, no) => i.signal!.addEventListener("abort", () => no(i.signal!.reason)));
  });
  expect(await (await ask("rpc", LOGS, "1.1.1.1")).json()).toEqual({ jsonrpc: "2.0", id: 1, result: "0x1" });
  expect(urls).toEqual([RECENT, PAID]);
  vi.restoreAllMocks();
});

it("does not keep the page waiting for the next day", async () => {
  free = tooOld;
  for (const past of [false, true]) await drain("1.1.1.1", Infinity, past);
  const { POST } = await import("../server/rpc.ts");
  const fetchFn = async (_: unknown, o?: RequestInit) => POST(new Request("http://x/", { method: "POST", headers: { "x-client-ip": "1.1.1.1" }, body: o!.body! }));
  const page = createPublicClient({ chain: bsc, transport: http("http://x/", { fetchFn }) });
  await expect(page.getLogs({ address: POOL.poolVault, fromBlock: 1n, toBlock: 2n })).rejects.toThrow(YOURS);
}, 10_000);

/** Many strangers take what they can get, day after day, until there is no more. */
async function drainMonth(past = false) {
  let [all, days] = [0, 0];
  for (let before = -1; before < all && days < 31; vi.advanceTimersByTime(DAY), days++) {
    before = all;
    for (let i = 0; i < 30; i++) all += await drain(`6.6.6.${i}`, Infinity, past);
  }
  return { all, days };
}
it("asks the node for no more in a month than it gives, and keeps the last part for the pool's past", async () => {
  const { all, days } = await drainMonth();
  expect(all).toBeLessThanOrEqual(20_000_000);
  expect(all).toBeGreaterThan(19_900_000);
  const links = await ask("links", { of: USDT }, "3.3.3.3");
  expect([links.status, await links.json()]).toEqual([429, { error: `Many people have asked BNB Chain through this page this month. Try again in ${31 - days} days.` }]);
  expect(urls).toEqual([]);
  // What the page asks goes on without it.
  for (const q of [call("eth_blockNumber"), LOGS]) expect((await ask("rpc", q, "3.3.3.3")).status).toBe(200);
  expect(urls).toEqual([FREE, RECENT]);
  // And so does the way out while the pool's index is down.
  free = tooOld;
  expect((await ask("rpc", LOGS, "3.3.3.3")).status).toBe(200);
  expect(urls.at(-1)).toBe(PAID);
  const kept = await drainMonth(true);
  expect(all + kept.all).toBeLessThanOrEqual(30_000_000);
  // However many strangers want it, it lasts for more than a week.
  expect(kept.days).toBeGreaterThan(8);
  vi.advanceTimersByTime(31 * DAY);
  expect((await ask("links", { of: USDT }, "3.3.3.3")).status).toBe(502);
  expect(urls.at(-1)).toBe(PAID);
});
it("gives one stranger who comes back every day no more than a part of the month", async () => {
  let all = 0;
  for (let day = 0; day < 30; day++, vi.advanceTimersByTime(DAY)) all += await drain("1.1.1.1");
  expect(all).toBeLessThanOrEqual(6_000_000);
  // Enough for a page that is open all month long.
  expect(all).toBeGreaterThan(31 * READY + 4 * WAITING);
  expect(await (await ask("links", { of: USDT }, "1.1.1.1")).json()).toEqual({ error: "Your network has asked BNB Chain too often this month. Try again tomorrow." });
  expect(await drain("2.2.2.2")).toBeGreaterThan(READY);
});
it("knows a month of another size when the environment names one", async () => {
  vi.stubEnv("BSC_RPC_UNITS", "3000000");
  expect((await drainMonth()).all).toBeLessThanOrEqual(2_000_000);
  vi.resetModules();
  vi.stubEnv("BSC_RPC_UNITS", "");
  expect((await drainMonth()).all).toBeGreaterThan(19_900_000);
});

it("asks a free node, once, when the node that is paid for has nothing left", async () => {
  const used = { jsonrpc: "2.0", id: 1, error: { code: 429, message: "Monthly capacity limit exceeded." } };
  for (node of [() => new Response("no", { status: 429 }), () => Response.json(used, { status: 429 }), () => Response.json(used, { status: 403 }), () => Response.json(used), () => Response.json([{ jsonrpc: "2.0", id: 0, result: "0x1" }, used])]) {
    for (const [q, other] of [[call("eth_getBalance", [USDT, "latest"]), FREE], [LOGS, RECENT]] as const) {
      urls = [];
      expect(await (await ask("rpc", q, "1.1.1.1")).json()).toEqual({ jsonrpc: "2.0", id: 1, result: "0x1" });
      expect(urls).toEqual([PAID, other]);
    }
  }
  // It does not know the past either. Then the page hears the same as before.
  free = tooOld;
  node = () => new Response("no", { status: 429 });
  const no = await ask("rpc", LOGS, "1.1.1.1");
  expect([no.status, no.headers.get("retry-after"), await no.json()]).toEqual([429, "2", { jsonrpc: "2.0", id: null, error: { code: -32600, message: "BNB Chain is busy. Wait a moment." } }]);
  // When it says that its month is over, a minute more changes nothing.
  for (node of [() => Response.json(used, { status: 429 }), () => Response.json(used)]) {
    const over = "Many people have asked BNB Chain through this page this month. Try again next month.";
    const logs = await ask("rpc", LOGS, "1.1.1.1");
    expect([logs.status, logs.headers.get("retry-after"), ((await logs.json()) as { error: { message: string } }).error.message]).toEqual([429, null, over]);
    const links = await ask("links", { of: USDT }, "1.1.1.1");
    expect([links.status, await links.json()]).toEqual([429, { error: over }]);
  }
  node = () => Response.json({ error: { code: 429, message: "Your app has exceeded its compute units per second capacity" } }, { status: 429 });
  expect((await ask("links", { of: USDT }, "1.1.1.1")).status).toBe(502);
  // Any other no is an answer.
  node = () => Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "too old" } });
  urls = [];
  expect(((await (await ask("rpc", LOGS, "1.1.1.1")).json()) as { error: { code: number } }).error.code).toBe(-32000);
  expect(urls).toEqual([PAID]);
});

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
  expect(await price(() => ask("links", { of: USDT }, "1.1.1.1"))).toBe(250);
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
  for (const [name, body, units] of [["rpc", LOGS, 60], ["links", { of: USDT }, 250], ["payouts", { hashes: [toHex(98, { size: 32 })] }, 20]] as const) {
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
