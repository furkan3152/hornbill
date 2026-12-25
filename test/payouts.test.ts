/** Who got a payment out of the pool: read from its transaction, for everybody's payments at once, so that nobody learns whose is whose. */
import { type Address, type Hex, encodeAbiParameters, encodeEventTopics, erc20Abi, getAddress, parseEther, toHex } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { poolAbi } from "../src/core/abi.ts";
import { POOL, PP_USDT, PP_USDT_ROUTER, PP_USDT_ZAP, USDC, USDT } from "../src/core/config.ts";
import { payee, payees } from "../src/core/payout.ts";

const AAVE = "0x00000000000000000000000000000000000000a5";
const SMALL = getAddress("0x00000000000000000000000000000000000b0b02");
const OTHER = getAddress("0x00000000000000000000000000000000000b0b03");
const id = (n: number) => toHex(n, { size: 32 });
const e = (n: number) => parseEther(String(n));

const moved = (from: string, to: string, value: bigint, address: string = USDT) => ({ address, topics: encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args: { from: from as Hex, to: to as Hex } }), data: toHex(value, { size: 32 }) });
const spent = (asset: string = PP_USDT, address: string = POOL.poolVault) => ({ address, topics: encodeEventTopics({ abi: poolAbi, eventName: "Transacted", args: { asset: asset as Hex, caller: AAVE } }), data: encodeAbiParameters([{ type: "uint256[]" }, { type: "uint256[]" }, { type: "uint256" }], [[1n], [2n], 3n]) });
const receipt = (logs: object[], status = "0x1") => ({ status, blockNumber: "0x5", logs });

let asked: { url: string; body: any }[];
/** What BNB Chain knows, by transaction. */
let chain: Map<Hex, object>;
let node: (body: any[]) => Response;
const secret = "https://node.example/v2/secret-node-key";
beforeEach(() => {
  [asked, chain] = [[], new Map()];
  node = (body) => Response.json(body.map((c) => ({ jsonrpc: "2.0", id: c.id, result: chain.has(c.params[0]) ? { transactionHash: c.params[0], ...chain.get(c.params[0]) } : null })).reverse());
  vi.resetModules();
  vi.stubEnv("BSC_RPC_URL", secret);
  vi.stubGlobal("fetch", async (url: string, i: RequestInit) => {
    const body = JSON.parse(String(i.body));
    asked.push({ url, body });
    return node(body);
  });
});
afterEach(() => (vi.unstubAllEnvs(), vi.unstubAllGlobals()));

describe("the server's answer about everybody's payments", () => {
  const load = async () => (await import("../server/payouts.ts")).POST;
  const ask = async (hashes: unknown, ip = "1.2.3.4") => (await load())(new Request("http://x/", { method: "POST", headers: { "x-client-ip": ip }, body: JSON.stringify({ hashes }) }));
  const got = async (hashes: unknown) => (await (await ask(hashes)).json()).got;

  it("says who got each and how much, in the order it was asked", async () => {
    // Shares turn into USDT on the way, and only the last step has the receiver in it.
    chain.set(id(1), receipt([spent(), moved(AAVE, PP_USDT_ZAP, e(20)), moved(AAVE, SMALL, e(20)), moved(AAVE, OTHER, 5n), moved(AAVE, OTHER, e(90), USDC)]));
    chain.set(id(2), receipt([spent(), moved(AAVE, OTHER, e(100))]));
    // A move inside the pool pays nobody.
    chain.set(id(3), receipt([spent()]));
    expect(await got([id(2), id(3), id(1)])).toEqual([[OTHER, String(e(100))], [null, "0"], [SMALL, String(e(20))]]);
  });
  it("looks each payment up once, however many people ask", async () => {
    for (let n = 1; n <= 120; n++) chain.set(id(n), receipt([spent(), moved(AAVE, SMALL, e(n))]));
    const all = [...chain.keys()];
    expect((await got(all)).map((x: any) => x[1])).toEqual(all.map((h) => String(e(Number(BigInt(h))))));
    expect(asked.flatMap((a) => a.body.map((c: any) => [c.method, c.params[0]])).sort()).toEqual(all.map((h) => ["eth_getTransactionReceipt", h]).sort());
    expect(Math.max(...asked.map((a) => a.body.length))).toBeLessThanOrEqual(50);
    asked = [];
    expect(await got(all)).toHaveLength(120);
    expect(asked).toEqual([]);
    await got([...all, id(500)]);
    expect(asked.flatMap((a) => a.body.map((c: any) => c.params[0]))).toEqual([id(500)]);
  });
  it("knows nothing about a transaction that is not a payment out of this pool, and asks again next time", async () => {
    chain.set(id(1), receipt([moved(AAVE, SMALL, e(20))]));
    chain.set(id(2), receipt([spent(USDT), moved(AAVE, SMALL, e(20))]));
    chain.set(id(3), receipt([spent(PP_USDT, OTHER), moved(AAVE, SMALL, e(20))]));
    // It failed, so nobody got anything.
    chain.set(id(4), receipt([spent(), moved(AAVE, SMALL, e(20))], "0x0"));
    chain.set(id(5), { logs: "odd" });
    const all = [1, 2, 3, 4, 5, 6].map(id);
    expect(await got(all)).toEqual(all.map(() => null));
    asked = [];
    chain.set(id(6), receipt([spent(), moved(AAVE, SMALL, e(20))]));
    expect((await got(all)).at(-1)).toEqual([SMALL, String(e(20))]);
  });
  it("takes no answer about another payment for one about this", async () => {
    chain.set(id(1), { ...receipt([spent(), moved(AAVE, OTHER, e(100))]), transactionHash: id(2) });
    expect(await got([id(1)])).toEqual([null]);
  });
  it("leaves out what the node did not answer, and never shows the node's address", async () => {
    chain.set(id(1), receipt([spent(), moved(AAVE, SMALL, e(20))]));
    for (const bad of [() => new Response(secret, { status: 500 }), () => new Response("x".repeat(9_000_000)), () => Response.json({ error: secret }), () => { throw new Error(secret); }]) {
      node = bad;
      const r = await ask([id(1)]);
      expect([r.status, await r.text()]).toEqual([200, '{"got":[null]}']);
    }
  });
  it("takes a list of transactions and nothing else, a limited number of times", async () => {
    for (const odd of [undefined, [], "x", ["0x1"], [null], Array.from({ length: 2001 }, (_, n) => id(n))]) expect((await ask(odd)).status).toBe(400);
    expect(asked).toEqual([]);
    chain.set(id(1), receipt([spent()]));
    for (let i = 0; i < 30; i++) expect((await ask([id(1)], "9.9.9.9")).status).toBe(200);
    expect((await ask([id(1)], "9.9.9.9")).status).toBe(429);
    // Made-up numbers cost a question each. After 2,000 in a minute those stay unanswered, and what is known does not.
    asked = [];
    const junk = (n: number) => Array.from({ length: 1000 }, (_, i) => id(n * 1000 + i));
    for (const n of [1, 2, 3]) await got([id(1), ...junk(n)]);
    expect(asked.flatMap((a) => a.body).length).toBeLessThanOrEqual(2000);
    expect((await got([id(1)]))[0]).toEqual([null, "0"]);
  });
});

describe("many visitors", () => {
  const load = async () => (await import("../server/payouts.ts")).POST;
  const ask = async (hashes: unknown, ip: string) => (await load())(new Request("http://x/", { method: "POST", headers: { "x-client-ip": ip }, body: JSON.stringify({ hashes }) }));
  const junk = (n: number) => Array.from({ length: 1000 }, (_, i) => id(n * 1000 + i));
  const looked = () => asked.flatMap((a) => a.body).length;
  it("lets nobody use up the questions of the others with numbers of their own", async () => {
    chain.set(id(1), receipt([spent(), moved(AAVE, SMALL, e(20))]));
    for (const n of [1, 2, 3, 4, 5]) expect((await ask(junk(n), "6.6.6.6")).status).toBe(200);
    // More payments than the pool has had so far.
    expect(looked()).toBe(500);
    expect(await (await ask([id(1)], "7.7.7.7")).json()).toEqual({ got: [[SMALL, String(e(20))]] });
    for (const n of [6, 7, 8]) await ask(junk(n), `8.8.8.${n}`);
    chain.set(id(2), receipt([spent(), moved(AAVE, SMALL, e(30))]));
    expect(await (await ask([id(2)], "7.7.7.8")).json()).toEqual({ got: [[SMALL, String(e(30))]] });
    // For all together there is a limit as well.
    for (let n = 9; n < 25; n++) await ask(junk(n), `8.8.8.${n}`);
    expect(looked()).toBeGreaterThan(1900);
    expect(looked()).toBeLessThanOrEqual(2000);
  });
  it("looks up the newest first when there are too many for one minute, so whoever has paid lately can go on at once", async () => {
    // The pool's list begins with the oldest.
    const all = Array.from({ length: 1200 }, (_, n) => id(n + 1));
    for (const h of all) chain.set(h, receipt([spent(), moved(AAVE, SMALL, e(20))]));
    const known = async () => ((await (await ask(all, "7.7.7.7")).json()) as { got: (object | null)[] }).got.flatMap((x, i) => (x ? [i] : []));
    const first = await known();
    expect([first.length, first[0], first.at(-1)]).toEqual([500, 700, 1199]);
    vi.useFakeTimers({ now: Date.now() + 60_000, toFake: ["Date"] });
    const second = await known();
    vi.useRealTimers();
    // What it knows already costs nothing, so the next minute goes on where the first ended.
    expect([second.length, second[0]]).toEqual([1000, 200]);
  });
  it("asks a node that costs nothing when the budget for the other is used up, or when that one says so itself", async () => {
    // None that the browser asks about the refill wallet.
    const [free, spare] = ["https://bsc-mainnet.public.blastapi.io", "https://bsc-dataseed1.ninicoin.io"];
    for (const n of [1, 2, 3, 4]) chain.set(id(n), receipt([spent(), moved(AAVE, SMALL, e(n))]));
    const { overspent, pay } = await import("../server/budget.ts");
    while (!overspent("6.6.6.6", 20)) pay("6.6.6.6", 20_000);
    expect(await (await ask([id(1)], "6.6.6.6")).json()).toEqual({ got: [[SMALL, String(e(1))]] });
    expect(asked.map((a) => a.url)).toEqual([free]);
    const used = { code: 429, message: "Monthly capacity limit exceeded." };
    for (const [n, no] of [[2, () => new Response("no", { status: 429 })], [3, () => Response.json([{ id: 0, error: used }])]] as const) {
      asked = [];
      node = (body) => (asked.length === 1 ? no() : Response.json(body.map((c) => ({ id: c.id, result: { transactionHash: c.params[0], ...chain.get(c.params[0]) } }))));
      expect(await (await ask([id(n)], "7.7.7.7")).json()).toEqual({ got: [[SMALL, String(e(n))]] });
      expect(asked.map((a) => a.url)).toEqual([secret, free]);
    }
    // When none has anything left, it stays unknown.
    for (const no of [() => new Response("no", { status: 429 }), () => { if (asked.length > 1) throw new TypeError("fetch failed"); return new Response("no", { status: 429 }); }]) {
      asked = [];
      node = no;
      expect(await (await ask([id(4)], "7.7.7.7")).json()).toEqual({ got: [null] });
      expect(asked.map((a) => a.url)).toEqual([secret, free, spare]);
    }
  });
  it("asks the next free node for whatever the one before gave no usable answer to, and only for that", async () => {
    vi.stubEnv("BSC_RPC_URL", "");
    const [free, spare] = ["https://bsc-mainnet.public.blastapi.io", "https://bsc-dataseed1.ninicoin.io"];
    const good = node;
    const no = { code: -32005, message: "limit exceeded" };
    const bad: (() => Response)[] = [
      () => new Response("no", { status: 500 }), () => new Response("<html>"), () => Response.json(null), () => Response.json({ id: null, error: no }), () => Response.json([null]),
      () => Response.json([{ id: 0, error: no }]), () => Response.json([{ id: 0, result: null }]), () => new Response("x".repeat(6_000_000)), () => new Response(null, { status: 204 }), () => { throw new TypeError("fetch failed"); },
    ];
    for (const [i, first] of bad.entries()) {
      asked = [];
      chain.set(id(i), receipt([spent(), moved(AAVE, SMALL, e(20))]));
      node = (body) => (asked.length === 1 ? first() : good(body));
      expect([i, await (await ask([id(i)], "7.7.7.7")).json()]).toEqual([i, { got: [[SMALL, String(e(20))]] }]);
      expect(asked.map((a) => a.url)).toEqual([free, spare]);
    }
    // It knew one of the two.
    [asked, node] = [[], (body) => (asked.length === 1 ? Response.json([{ id: 0, result: { transactionHash: id(50), ...chain.get(id(50)) } }, { id: 1, error: no }]) : good(body))];
    for (const n of [50, 51]) chain.set(id(n), receipt([spent(), moved(AAVE, SMALL, e(n))]));
    expect(await (await ask([id(51), id(50)], "7.7.7.7")).json()).toEqual({ got: [[SMALL, String(e(51))], [SMALL, String(e(50))]] });
    expect(asked.map((a) => a.body.map((c: { params: unknown[] }) => c.params[0]))).toEqual([[id(50), id(51)], [id(51)]]);
  });
  it("gives a free node that never answers eight seconds, and the last one all the time that is left", async () => {
    vi.stubEnv("BSC_RPC_URL", "");
    const waits: [number, AbortController][] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => (waits.push([ms, new AbortController()]), waits.at(-1)![1].signal));
    const late = (n: number) => waits[n]![1].abort(new Error("too late"));
    const hangs = (i: RequestInit) => new Promise<Response>((_, no) => i.signal!.addEventListener("abort", () => no(i.signal!.reason)));
    const breaksOff = () => new Response(new ReadableStream({ start: (to) => to.enqueue(new TextEncoder().encode("[")) }));
    for (const [i, first] of [hangs, breaksOff].entries()) {
      [asked, waits.length] = [[], 0];
      chain.set(id(i), receipt([spent(), moved(AAVE, SMALL, e(20))]));
      vi.stubGlobal("fetch", async (url: string, o: RequestInit) => {
        asked.push({ url, body: JSON.parse(String(o.body)) });
        return asked.length === 1 ? (setTimeout(late, 20, 1), first(o)) : node(asked[1]!.body);
      });
      expect(await (await ask([id(i)], "7.7.7.7")).json()).toEqual({ got: [[SMALL, String(e(20))]] });
      expect([asked.length, waits.map(([ms]) => ms)]).toEqual([2, [20_000, 8_000]]);
    }
    vi.restoreAllMocks();
  });
  it("asks no other node when the paid one fails for another reason than its budget: it may only be down for a moment", async () => {
    chain.set(id(1), receipt([spent(), moved(AAVE, SMALL, e(20))]));
    for (const bad of [() => new Response("no", { status: 503 }), () => new Response("<html>"), () => Response.json([{ id: 0, result: null }]), () => { throw new TypeError("fetch failed"); }]) {
      [asked, node] = [[], bad];
      expect(await (await ask([id(1)], "7.7.7.7")).json()).toEqual({ got: [null] });
      expect(asked.map((a) => a.url)).toEqual([secret]);
    }
  });
});

describe("the browser's question", () => {
  it("names the whole list and reads the answer with care", async () => {
    let said: unknown = { got: [[SMALL, "20"], [null, "0"], null] };
    vi.stubGlobal("fetch", async (url: string, i: RequestInit) => (asked.push({ url, body: JSON.parse(String(i.body)) }), Response.json(said)));
    const all = [1, 2, 3].map(id);
    expect(await payees(all)).toEqual([{ to: SMALL, usdt: 20n }, { to: null, usdt: 0n }, null]);
    expect(asked).toEqual([{ url: "/api/payouts", body: { hashes: all } }]);
    for (said of [{}, { got: [] }, { got: [null] }, { got: [["0x1", "20"], null, null] }, { got: [[SMALL, "-1"], null, null] }, { got: [[SMALL, 20], null, null] }]) await expect(payees(all)).rejects.toThrow("could not be read");
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 502 }));
    await expect(payees(all)).rejects.toThrow("could not be read");
  });
  it("names a list that is longer than our server takes in pieces, all of it and in its order", async () => {
    const { POST } = await import("../server/payouts.ts");
    // The newest of the oldest piece, and the newest of all.
    chain.set(id(4001), receipt([spent(), moved(AAVE, OTHER, e(5))]));
    chain.set(id(1), receipt([spent(), moved(AAVE, SMALL, e(20))]));
    const node = globalThis.fetch;
    const pieces: Hex[][] = [];
    vi.stubGlobal("fetch", async (url: string, i: RequestInit) => {
      if (url !== "/api/payouts") return node(url, i);
      pieces.push(JSON.parse(String(i.body)).hashes);
      // From another place each time: one visitor may have only so many looked up in a minute.
      return POST(new Request("http://x/", { method: "POST", headers: { "x-client-ip": `1.2.3.${pieces.length}` }, body: i.body as string }));
    });
    const all = Array.from({ length: 4500 }, (_, n) => id(4500 - n));
    const got = await payees(all);
    expect(got.flatMap((who, i) => (who ? [[i, who]] : []))).toEqual([[499, { to: OTHER, usdt: e(5) }], [4499, { to: SMALL, usdt: e(20) }]]);
    expect(got).toHaveLength(4500);
    // The piece with the newest goes first: our server has only so many looked up in a minute.
    expect([...pieces].reverse().flat()).toEqual(all);
    expect(await payees(all.slice(-2000))).toHaveLength(2000);
    expect(pieces.map((p) => p.length)).toEqual([2000, 2000, 500, 2000]);
    // One piece that nobody answers leaves the whole list unread.
    vi.stubGlobal("fetch", async (_: string, i: RequestInit) => (JSON.parse(String(i.body)).hashes.length < 2000 ? new Response("{}", { status: 502 }) : Response.json({ got: Array(2000).fill(null) })));
    await expect(payees(all)).rejects.toThrow("The list of payments could not be read.");
  });
  it("knows the newest payments at the first look, however long the pool's list is", async () => {
    const { POST } = await import("../server/payouts.ts");
    const node = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, i: RequestInit) => (url === "/api/payouts" ? POST(new Request("http://x/", { method: "POST", headers: { "x-client-ip": "1.2.3.4" }, body: i.body as string })) : node(url, i)));
    const all = Array.from({ length: 5000 }, (_, n) => id(n + 1));
    for (const h of all) chain.set(h, receipt([spent(), moved(AAVE, SMALL, e(20))]));
    const got = await payees(all);
    expect([got.length, got.findIndex((x) => x), got.at(-1)]).toEqual([5000, 4500, { to: SMALL, usdt: e(20) }]);
  });
  it("asks nobody when there is nothing to ask", async () => {
    expect(await payees([])).toEqual([]);
    expect(asked).toEqual([]);
  });
});

describe("the one who got a payment", () => {
  const hop = (from: string, to: string, value: bigint, token: string = USDT) => moved(from, to, value, token) as never;
  it("is never one of the contracts that the money passes through, whatever they hold", () => {
    for (const via of [PP_USDT, PP_USDT_ROUTER, PP_USDT_ZAP, ...Object.values(POOL)] as Address[]) {
      for (const logs of [[hop(AAVE, via, 100n), hop(via, SMALL, 20n)], [hop(via, SMALL, 20n), hop(AAVE, via, 100n)]]) expect([via, payee(logs)]).toEqual([via, { to: SMALL, usdt: 20n }]);
      expect(payee([hop(AAVE, via, 100n)])).toEqual({ to: null, usdt: 0n });
    }
  });
  it("is the one who got the most when there are several, in whatever order they stand", () => {
    for (const logs of [[hop(AAVE, OTHER, 1n), hop(AAVE, SMALL, 20n)], [hop(AAVE, SMALL, 20n), hop(AAVE, OTHER, 1n)]]) expect(payee(logs)).toEqual({ to: SMALL, usdt: 20n });
    expect(payee([hop(AAVE, OTHER, 99n, PP_USDT), hop(AAVE, SMALL, 20n)])).toEqual({ to: SMALL, usdt: 20n });
    expect(payee([])).toEqual({ to: null, usdt: 0n });
  });
  it("is not known when the server says no, also when it says so in no words or with a list", async () => {
    for (const answer of [() => new Response("bad gateway", { status: 502 }), () => Response.json({ got: [[SMALL, "5"]] }, { status: 500 })]) {
      vi.stubGlobal("fetch", async () => answer());
      await expect(payees([toHex(1, { size: 32 })])).rejects.toThrow("The list of payments could not be read.");
    }
  });
});
