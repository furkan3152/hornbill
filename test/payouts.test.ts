/** Who got a payment out of the pool: read from its transaction, for everybody's payments at once, so that nobody learns whose is whose. */
import { type Hex, encodeAbiParameters, encodeEventTopics, erc20Abi, getAddress, parseEther, toHex } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { poolAbi } from "../src/core/abi.ts";
import { POOL, PP_USDT, PP_USDT_ZAP, USDC, USDT } from "../src/core/config.ts";
import { payees } from "../src/core/payout.ts";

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
  node = (body) => Response.json(body.map((c) => ({ jsonrpc: "2.0", id: c.id, result: chain.get(c.params[0]) ?? null })).reverse());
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
    chain.set(id(4), receipt([spent(), moved(AAVE, SMALL, e(20))], "0x0"));
    chain.set(id(5), { logs: "odd" });
    const all = [1, 2, 3, 4, 5, 6].map(id);
    expect(await got(all)).toEqual(all.map(() => null));
    asked = [];
    chain.set(id(6), receipt([spent(), moved(AAVE, SMALL, e(20))]));
    expect((await got(all)).at(-1)).toEqual([SMALL, String(e(20))]);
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
  it("asks nobody when there is nothing to ask", async () => {
    expect(await payees([])).toEqual([]);
    expect(asked).toEqual([]);
  });
});
