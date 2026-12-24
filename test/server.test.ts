import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { type IncomingMessage, type Server, type ServerResponse, createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Limiter, visitor } from "../server/limit.ts";
import { HEADERS } from "../server/headers.ts";
import { ASP_URL, POOL, PUBLIC_NODES, RELAYER_URL, USDT } from "../src/core/config.ts";

const at = (s: Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
const listen = (s: Server) => new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

let node: Server;
let seen: any[] = [];
let answer: (req: IncomingMessage, res: ServerResponse, body: any) => void;
const plain = (_: IncomingMessage, res: ServerResponse, body: any) => void res.end(JSON.stringify(Array.isArray(body) ? body.map((b) => ({ jsonrpc: "2.0", id: b.id, result: "0x1" })) : { jsonrpc: "2.0", id: body.id, result: "0x1" }));

beforeAll(async () => {
  node = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const json = JSON.parse(body);
    seen.push(...[json].flat());
    answer(req, res, json);
  });
  await listen(node);
});
afterAll(() => void (node.closeAllConnections(), node.close()));
beforeEach(() => {
  seen = [];
  answer = plain;
  vi.resetModules();
  vi.stubEnv("BSC_RPC_URL", `${at(node)}/v2/secret-node-key`);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const post = (f: (r: Request) => Promise<Response>, body: unknown, ip = "1.2.3.4") => f(new Request("http://x/", { method: "POST", headers: { "x-client-ip": ip }, body: typeof body === "string" ? body : JSON.stringify(body) }));
const call = (method: string, params: unknown[] = [], id: unknown = 1) => ({ jsonrpc: "2.0", id, method, params });
const logs = (o: object = {}) => call("eth_getLogs", [{ address: POOL.poolVault, topics: [], fromBlock: "0x7000000", toBlock: "0x700270f", ...o }]);
const loadRpc = async () => (await import("../server/rpc.ts")).POST;

describe("visitors", () => {
  it("one IPv6 /64 is one visitor, and an IPv4 address is itself however it is written", () => {
    expect(new Set(["2001:db8::1", "2001:db8::ffff:2", "2001:0db8:0:0:9:8:7:6", "2001:DB8:0:0::4"].map(visitor)).size).toBe(1);
    expect(visitor("2001:db8:0:1::1")).not.toBe(visitor("2001:db8::1"));
    expect(visitor("::1")).toBe("0:0:0:0::/64");
    expect(visitor("::ffff:9.8.7.6")).toBe("9.8.7.6");
    expect(visitor("junk")).toBe("unknown");
  });
  it("the counter forgets old keys and never grows past its size", () => {
    vi.useFakeTimers();
    const l = new Limiter(2, 1000, 100);
    expect([l.take("a"), l.take("a"), l.take("a")]).toEqual([true, true, false]);
    for (let i = 0; i < 5000; i++) l.take(`k${i}`);
    expect((l as unknown as { used: Map<string, number> }).used.size).toBe(100);
    vi.advanceTimersByTime(1000);
    expect(l.take("a", 2)).toBe(true);
    expect(l.take("b", 3)).toBe(false);
  });
});

describe("the RPC endpoint", () => {
  it("lets no transaction, key or debug method through", async () => {
    const rpc = await loadRpc();
    for (const method of ["eth_sendRawTransaction", "eth_sign", "debug_traceCall", "eth_accounts", "constructor", "__proto__"]) expect((await post(rpc, { method })).status).toBe(403);
    expect((await post(rpc, [call("eth_chainId"), call("eth_sendRawTransaction")])).status).toBe(403);
    for (const body of ["nope", ""]) expect((await post(rpc, body)).status).toBe(400);
    for (const body of ["null", "[]", "7", "[null]"]) expect((await post(rpc, body)).status).toBe(403);
    expect(seen).toEqual([]);
  });
  it("forwards only the fields it checked, so a second Method key goes nowhere", async () => {
    const rpc = await loadRpc();
    const r = await post(rpc, '{"jsonrpc":"2.0","id":7,"method":"eth_chainId","Method":"debug_traceTransaction","METHOD":"admin_peers","extra":1,"params":[]}');
    expect(await r.json()).toEqual({ jsonrpc: "2.0", id: 7, result: "0x1" });
    expect(seen).toEqual([{ jsonrpc: "2.0", id: 7, method: "eth_chainId", params: [] }]);
  });
  it("passes what viem sends, also in a batch", async () => {
    const rpc = await loadRpc();
    const { createPublicClient, http } = await import("viem");
    const { bsc } = await import("viem/chains");
    const server = createServer(async (req, res) => {
      let body = "";
      for await (const c of req) body += c;
      const r = await post(rpc, body);
      res.writeHead(r.status).end(await r.text());
    });
    await listen(server);
    const client = createPublicClient({ chain: bsc, transport: http(at(server), { retryCount: 0 }) });
    await client.getBlockNumber();
    await client.getBalance({ address: USDT });
    await client.getCode({ address: USDT });
    await client.getTransactionCount({ address: USDT, blockTag: "pending" });
    await client.call({ account: USDT, to: USDT, data: "0x12345678" });
    await client.estimateGas({ account: USDT, to: USDT, data: "0x12345678", value: 1n });
    await client.getGasPrice();
    expect(seen.map((c) => c.method)).toEqual(["eth_blockNumber", "eth_getBalance", "eth_getCode", "eth_getTransactionCount", "eth_call", "eth_estimateGas", "eth_gasPrice"]);
    answer = (_, res, b) => void res.end(JSON.stringify({ jsonrpc: "2.0", id: b.id, result: [] }));
    expect(await client.getLogs({ address: POOL.keystore, fromBlock: 119_614_738n, toBlock: 119_624_737n })).toEqual([]);
    server.close();
    answer = plain;
    expect(await (await post(rpc, [call("eth_chainId", [], 1), call("eth_blockNumber", [], 2)])).json()).toHaveLength(2);
  });
  it("counts calls and not requests, and says when to come back", async () => {
    const rpc = await loadRpc();
    const batch = Array.from({ length: 10 }, (_, i) => call("eth_blockNumber", [], i));
    for (let i = 0; i < 100; i++) expect(await (await post(rpc, batch)).json()).toHaveLength(10);
    const no = await post(rpc, batch);
    expect(no.status).toBe(429);
    expect(Number(no.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(seen).toHaveLength(1000);
    expect((await post(rpc, batch, "5.6.7.8")).status).toBe(200);
    expect((await post(rpc, [...batch, ...batch], "5.6.7.8")).status).toBe(403);
  });
  it("has a ceiling for everybody together", async () => {
    const rpc = await loadRpc();
    const batch = Array.from({ length: 10 }, (_, i) => call("eth_blockNumber", [], i));
    let passed = 0;
    for (let i = 0; i < 700; i++) if ((await (await post(rpc, batch, `10.0.${i % 250}.1`)).json()).length === 10) passed++;
    expect(passed).toBe(600);
  });
  it("reads logs of the pool's own contracts only, 5,000,000 blocks at a time", async () => {
    const rpc = await loadRpc();
    const code = async (b: unknown) => (await (await post(rpc, b)).json()).error?.code;
    const last = (blocks: number) => ({ toBlock: `0x${(0x7000000 + blocks - 1).toString(16)}` });
    for (const good of [last(1), last(5_000_000)]) expect(await code(logs(good))).toBeUndefined();
    seen = [];
    for (const bad of [last(5_000_001), { toBlock: "0x6ffffff" }, { toBlock: "latest" }, { fromBlock: undefined }, { address: undefined }, { address: [POOL.poolVault, POOL.keystore] }, { address: USDT }, { address: USDT, topics: [`0x${"11".repeat(32)}`] }]) expect(await code(logs(bad))).toBe(-32602);
    expect(seen).toEqual([]);
  });
  it("takes no invented state, no call without a target and no unknown field", async () => {
    const rpc = await loadRpc();
    for (const params of [[{ to: USDT }, "latest", { [USDT]: { balance: "0x1" } }], [{ data: "0x60" }, "latest"], [{ to: USDT, foo: "0x" }], [{ to: USDT, data: 5 }], [null], []]) expect((await (await post(rpc, call("eth_call", params))).json()).error.code).toBe(-32602);
    expect(seen).toEqual([]);
  });
  it("stops an answer that is too long, and does not hold it in memory", async () => {
    const rpc = await loadRpc();
    let given = 0;
    answer = (_, res) => {
      const chunk = Buffer.alloc(1_000_000, 0x20);
      const more = () => {
        while (!res.destroyed && given < 600e6) {
          given += chunk.length;
          if (!res.write(chunk)) return void res.once("drain", more);
        }
      };
      more();
    };
    const before = process.memoryUsage().rss;
    const all = await Promise.allSettled(Array.from({ length: 8 }, async () => (await post(rpc, call("eth_blockNumber"))).text()));
    expect(all.every((r) => r.status === "rejected" && !String(r.reason).includes("secret"))).toBe(true);
    expect(given).toBeLessThan(150e6);
    expect(process.memoryUsage().rss - before).toBeLessThan(200e6);
    answer = (_, res) => void res.writeHead(200, { "content-length": 6_000_000 }).write(" ");
    expect((await post(rpc, call("eth_blockNumber"))).status).toBe(502);
  });
  it("lets many people read the pool's whole history in the same minute", async () => {
    const rpc = await loadRpc();
    // As history.ts reads it. In a year it is twenty lists longer.
    const whole = async (ip: string) => {
      for (let i = 0; i < 30; i++) expect((await (await post(rpc, logs({ toBlock: "0x74c4b3f" }), ip)).json()).result).toBeDefined();
    };
    for (let i = 0; i < 40; i++) await whole(`10.0.${i}.1`);
    expect((await post(rpc, call("eth_blockNumber"), "4.4.4.4")).status).toBe(200);
  });

  it("keeps a visitor to 16 open calls, and gives the places back", async () => {
    const rpc = await loadRpc();
    const held: ServerResponse[] = [];
    answer = (_, res) => void held.push(res);
    const first = Array.from({ length: 16 }, () => post(rpc, call("eth_blockNumber")));
    await expect.poll(() => held.length).toBe(16);
    expect((await post(rpc, call("eth_blockNumber"))).status).toBe(429);
    for (const r of held) r.end("{}");
    for (const r of await Promise.all(first)) await r.text();
    answer = plain;
    expect((await post(rpc, call("eth_blockNumber"))).status).toBe(200);
  });
  it("gives a place back when the visitor leaves without reading", async () => {
    const rpc = await loadRpc();
    for (let i = 0; i < 40; i++) {
      const gone = new AbortController();
      expect((await rpc(new Request("http://x/", { method: "POST", signal: gone.signal, body: JSON.stringify(call("eth_blockNumber")) }))).status).toBe(200);
      gone.abort();
    }
  });
  it("never repeats the node's address or words about it", async () => {
    const rpc = await loadRpc();
    answer = (req, res) => void res.writeHead(401).end(`Must be authenticated: ${req.url}`);
    const refused = await post(rpc, call("eth_blockNumber"));
    expect([refused.status, await refused.text()].join()).not.toContain("secret");
    expect(refused.status).toBe(502);
    answer = (req, res, b) => void res.writeHead(400).end(JSON.stringify({ id: b.id, error: { code: -32602, message: `too wide for ${req.url}` } }));
    expect(await (await post(rpc, logs())).json()).toEqual({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "BNB Chain refused this request" } });
    answer = (req, res) => void res.writeHead(302, { location: `http://127.0.0.1:1${req.url}` }).end();
    expect((await post(rpc, call("eth_blockNumber"))).status).toBe(502);
    vi.stubEnv("BSC_RPC_URL", "http://127.0.0.1:1/v2/secret-node-key");
    expect(await (await post(rpc, call("eth_blockNumber"))).text()).not.toContain("secret");
  });
});

describe("the web server", () => {
  const PROOF = 40_000_000;
  let root: string;
  let server: Server;
  let url: string;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "hornbill-test-"));
    await mkdir(join(root, "dist/assets"), { recursive: true });
    await mkdir(join(root, "dist/circuits/deposit"), { recursive: true });
    await writeFile(join(root, "secret.txt"), "outside");
    await writeFile(join(root, "dist/index.html"), "<!doctype html>front page");
    await writeFile(join(root, "dist/assets/a.js"), "let a = 1;\n".repeat(1000));
    await writeFile(join(root, "dist/circuits/deposit/zkey"), Buffer.alloc(PROOF, 7));
    await writeFile(join(root, "dist/demo.mp4"), "0123456789");
    for (const name of ["scene.mp4", "scene.webm", "scene.webp"]) await writeFile(join(root, "dist/assets", name), "a".repeat(5000));
  });
  beforeEach(async () => {
    vi.stubEnv("RENDER", "true");
    const made = await (await import("../server/index.ts")).app(join(root, "dist"));
    server = made.server;
    await listen(server);
    url = at(server);
    await made.compressed;
  });
  afterEach(() => void (server.closeAllConnections(), server.close()));

  /** node:http, because fetch does not let a test choose these headers. */
  const ask = (path: string, headers: Record<string, string> = {}, method = "GET", body?: string) =>
    new Promise<{ status: number; headers: IncomingMessage["headers"]; body: Buffer }>((ok, no) => {
      const req = request(`${url}${path}`, { method, headers }, async (res) => {
        const parts: Buffer[] = [];
        try {
          for await (const c of res) parts.push(c as Buffer);
          ok({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(parts) });
        } catch (e) {
          no(e);
        }
      });
      req.on("error", no).end(body);
    });
  const own = { "sec-fetch-site": "same-origin" };
  const chainId = JSON.stringify(call("eth_chainId"));

  it("serves the page, with every security header, and compresses", async () => {
    const page = await ask("/");
    expect(page.body.toString()).toContain("front page");
    for (const [k, v] of Object.entries(HEADERS)) expect(page.headers[k.toLowerCase()]).toBe(v);
    expect(HEADERS["Content-Security-Policy"]).toMatch(/script-src 'self' 'wasm-unsafe-eval';/);
    // The page may talk to these and to nobody else.
    expect(/connect-src ([^;]*);/.exec(HEADERS["Content-Security-Policy"]!)![1]!.split(" ").sort()).toEqual(["'self'", ASP_URL, RELAYER_URL, ...PUBLIC_NODES].sort());
    const js = await ask("/assets/a.js", { "accept-encoding": "br, gzip" });
    expect([js.headers["content-encoding"], js.headers["cache-control"]]).toEqual(["gzip", "public, max-age=31536000, immutable"]);
    expect(gunzipSync(js.body)).toEqual(await readFile(join(root, "dist/assets/a.js")));
    expect((await ask("/assets/a.js", { "accept-encoding": "gzip;q=0" })).headers["content-encoding"]).toBeUndefined();
  });
  it("asks again for a proof file by its content, not by its age", async () => {
    const first = await ask("/circuits/deposit/zkey", {}, "HEAD");
    expect([first.headers["cache-control"], first.headers["content-length"]]).toEqual(["no-cache", String(PROOF)]);
    for (const tag of [first.headers.etag!, `W/${first.headers.etag}`]) expect((await ask("/circuits/deposit/zkey", { "if-none-match": tag })).status).toBe(304);
    expect((await ask("/circuits/deposit/zkey", { "if-none-match": '"old"' }, "HEAD")).status).toBe(200);
  });
  it("lets the browser keep a proof file for good when its address names the content", async () => {
    const print = createHash("sha256").update(Buffer.alloc(PROOF, 7)).digest("hex");
    const kept = async (path: string) => (await ask(path, {}, "HEAD")).headers["cache-control"];
    expect(await kept(`/circuits/deposit/zkey?v=${print}`)).toBe("public, max-age=31536000, immutable");
    for (const v of ["", "0".repeat(64), print.slice(0, 8)]) expect(await kept(`/circuits/deposit/zkey?v=${v}`)).toBe("no-cache");
  });
  it("answers wrong addresses politely and gives away no other file", async () => {
    for (const path of ["/nope", "/assets/", "/../secret.txt", "/%2e%2e/secret.txt", "/%2e%2e%2fsecret.txt", "/a%00b"]) {
      const r = await ask(path);
      expect([path, r.status, r.body.includes("outside")]).toEqual([path, 404, false]);
    }
    expect((await ask("/%zz")).status).toBe(400);
    expect((await ask("/api/nope")).status).toBe(404);
    expect((await ask("/", {}, "POST")).status).toBe(405);
    expect((await ask("/api/rpc")).status).toBe(405);
    expect((await ask("/api/rpc", own, "POST", " ".repeat(300_000))).status).toBe(413);
  });
  it("hands the film out piece by piece", async () => {
    const piece = async (range?: string) => {
      const r = await ask("/demo.mp4", range ? { range } : {});
      return [r.status, r.body.toString(), r.headers["content-range"]];
    };
    expect(await piece()).toEqual([200, "0123456789", undefined]);
    expect(await piece("bytes=0-1")).toEqual([206, "01", "bytes 0-1/10"]);
    expect(await piece("bytes=7-")).toEqual([206, "789", "bytes 7-9/10"]);
    expect(await piece("bytes=4-99")).toEqual([206, "456789", "bytes 4-9/10"]);
    expect((await piece("bytes=10-"))[0]).toBe(416);
    expect((await ask("/demo.mp4", {}, "HEAD")).headers["accept-ranges"]).toBe("bytes");
  });
  it("hands out the scenes as they are, and lets the page play what it has fetched", async () => {
    for (const [name, type] of [["scene.mp4", "video/mp4"], ["scene.webm", "video/webm"], ["scene.webp", "image/webp"]] as const) {
      const { status, headers, body } = await ask(`/assets/${name}`, { "accept-encoding": "gzip" });
      expect([status, headers["content-type"], headers["content-encoding"], headers["cache-control"], body.length]).toEqual([200, type, undefined, "public, max-age=31536000, immutable", 5000]);
      // Both kinds of film count as film.
      expect(headers["accept-ranges"]).toBe(type.startsWith("video") ? "bytes" : undefined);
    }
    expect(HEADERS["Content-Security-Policy"]).toContain("media-src 'self' blob:;");
  });
  it("serves the endpoints to its own page only", async () => {
    const host = new URL(url).host;
    const status = async (h: Record<string, string>) => (await ask("/api/rpc", h, "POST", chainId)).status;
    expect(await status(own)).toBe(200);
    expect(await status({ origin: `http://${host}` })).toBe(200);
    expect(await status({})).toBe(403);
    expect(await status({ origin: "https://evil.example" })).toBe(403);
    for (const s of ["cross-site", "same-site", "none"]) expect(await status({ "sec-fetch-site": s, origin: `http://${host}` })).toBe(403);
    expect((await ask("/api/links", {}, "POST", "{}")).status).toBe(403);
    expect((await ask("/api/links", own, "POST", "{}")).status).toBe(400);
    expect((await ask("/api/payouts", {}, "POST", "{}")).status).toBe(403);
    expect((await ask("/api/payouts", own, "POST", "{}")).status).toBe(400);
  });
  it("treats a whole IPv6 /64 as one visitor, and believes the header only on Render", async () => {
    const batch = JSON.stringify(Array.from({ length: 10 }, (_, i) => call("eth_chainId", [], i)));
    const flood = async (n: number, ip: (i: number) => string) => {
      const got: number[] = [];
      for (let i = 0; i < n; i++) got.push((await ask("/api/rpc", { ...own, "cf-connecting-ip": ip(i) }, "POST", batch)).status);
      return got.filter((s) => s === 200).length;
    };
    expect(await flood(110, (i) => `2001:db8::${i.toString(16)}`)).toBe(100);
    vi.stubEnv("RENDER", "");
    expect(await flood(110, (i) => `9.9.9.${i}`)).toBe(100);
  });
  it("limits how much of the proof files one visitor can take, and counts only what was sent", async () => {
    const drop = () => new Promise<void>((ok) => request(`${url}/circuits/deposit/zkey`, { headers: { ...own, "cf-connecting-ip": "2001:db8::1" } }, (r) => (r.destroy(), ok())).end());
    for (let i = 0; i < 60; i++) await drop();
    const get = (ip: string) => new Promise<number>((ok) => request(`${url}/circuits/deposit/zkey`, { headers: { ...own, "cf-connecting-ip": ip } }, (r) => r.resume().on("close", () => ok(r.statusCode!)).on("error", () => {})).end());
    const got: number[] = [];
    for (let i = 0; i < 27; i++) got.push(await get(`2001:db8::${i}`));
    // 60 dropped downloads would have been the whole day's share, twice over.
    expect(got.filter((s) => s === 200).length).toBeGreaterThanOrEqual(20);
    expect(got.slice(25)).toEqual([429, 429]);
    expect(await get("7.7.7.7")).toBe(200);
    expect((await ask("/circuits/deposit/zkey", { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await ask("/")).status).toBe(200);
  });
  it.skipIf(process.platform !== "linux")("closes the file when a download is cancelled", async () => {
    const files = async () => (await readdir("/proc/self/fd")).length;
    const before = await files();
    const cancel = (i: number) => new Promise<void>((ok) => {
      const req = request(`${url}/circuits/deposit/zkey`, { agent: false, headers: { "cf-connecting-ip": `7.7.${i}.7` } }, (res) => res.once("data", () => (req.destroy(), ok())).on("error", () => {}));
      req.on("error", () => {}).end();
    });
    for (let i = 0; i < 200; i += 20) await Promise.all(Array.from({ length: 20 }, (_, k) => cancel(i + k)));
    await expect.poll(files, { timeout: 5000 }).toBeLessThan(before + 10);
  });
  it("closes the connection when the node's answer breaks off, and stays up", async () => {
    answer = (_, res) => void (res.write('{"jsonrpc":'), setTimeout(() => res.destroy(), 50));
    await expect(ask("/api/rpc", own, "POST", chainId)).rejects.toThrow();
    answer = plain;
    await wait(20);
    expect((await ask("/api/rpc", own, "POST", chainId)).status).toBe(200);
  });
});
