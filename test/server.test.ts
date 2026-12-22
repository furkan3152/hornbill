import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { type IncomingMessage, type Server, type ServerResponse, createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { keccak256, stringToBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { Limiter, visitor } from "../server/limit.ts";
import { HEADERS } from "../server/headers.ts";
import { POOL, SGOV } from "../src/core/config.ts";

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
  vi.stubEnv("COURIER_KEY", "");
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
    await client.getBalance({ address: SGOV });
    await client.getCode({ address: SGOV });
    await client.getTransactionCount({ address: SGOV, blockTag: "pending" });
    await client.call({ account: SGOV, to: SGOV, data: "0x12345678" });
    await client.estimateGas({ account: SGOV, to: SGOV, data: "0x12345678", value: 1n });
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
  it("reads logs of the pool and of a vault's own events only, 10,000 blocks at a time", async () => {
    const rpc = await loadRpc();
    const { encodeEventTopics } = await import("viem");
    const { nestAbi } = await import("../src/core/nest.ts");
    const executed = encodeEventTopics({ abi: nestAbi, eventName: "Executed" })[0]!;
    const code = async (b: unknown) => (await (await post(rpc, b)).json()).error?.code;
    expect(await code(logs())).toBeUndefined();
    expect(await code(logs({ address: SGOV, topics: [executed] }))).toBeUndefined();
    seen = [];
    for (const bad of [
      { toBlock: "0x7002710" }, { toBlock: "0x6ffffff" }, { toBlock: "latest" }, { fromBlock: undefined }, { address: undefined }, { address: [POOL.poolVault, SGOV] },
      { address: SGOV }, { address: SGOV, topics: [null, executed] }, { address: SGOV, topics: [[]] }, { address: SGOV, topics: [[executed, `0x${"11".repeat(32)}`]] },
    ]) expect(await code(logs(bad))).toBe(-32602);
    expect(seen).toEqual([]);
  });
  it("takes no invented state, no call without a target and no unknown field", async () => {
    const rpc = await loadRpc();
    for (const params of [[{ to: SGOV }, "latest", { [SGOV]: { balance: "0x1" } }], [{ data: "0x60" }, "latest"], [{ to: SGOV, foo: "0x" }], [{ to: SGOV, data: 5 }], [null], []]) expect((await (await post(rpc, call("eth_call", params))).json()).error.code).toBe(-32602);
    expect(seen).toEqual([]);
  });
  it("lets a vault bring its own code to try an order before it is built, and nothing else", async () => {
    const rpc = await loadRpc();
    const { nestCode } = await import("../src/core/nest.ts");
    const code = nestCode(POOL.poolVault, { id: `0x${"ab".repeat(16)}`, root: `0x${"cd".repeat(32)}` });
    const nest = "0x00000000000000000000000000000000000B0b01";
    const asked = (own: unknown, o: object = {}) => call("eth_call", [{ from: nest, to: nest, data: "0x12345678", ...o }, "latest", own]);
    expect((await (await post(rpc, asked({ [nest.toLowerCase()]: { code } }))).json()).result).toBe("0x1");
    expect(seen[0].params).toEqual([{ from: nest, to: nest, data: "0x12345678" }, "latest", { [nest]: { code } }]);
    seen = [];
    for (const bad of [
      asked({ [nest]: { code: "0x6001" } }), asked({ [nest]: { code: `${code}00` } }), asked({ [nest]: { code: `${code}\n` } }), asked({ [nest]: { code, balance: "0x1" } }), asked({ [nest]: { code, stateDiff: {} } }), asked({ [nest]: {} }), asked({ [nest]: null }),
      asked({}), asked(null), asked([]), asked({ [SGOV]: { code } }), asked({ [nest]: { code }, [SGOV]: { code } }), asked({ [nest]: { code } }, { from: SGOV }), asked({ [nest]: { code } }, { from: undefined }), asked({ [nest]: { code } }, { to: SGOV }),
      { ...asked({ [nest]: { code } }), method: "eth_estimateGas" },
    ]) expect((await (await post(rpc, bad)).json()).error.code).toBe(-32602);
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
  it("lets several people read the pool's whole history without stopping the others", async () => {
    const rpc = await loadRpc();
    const many = async (ip: string) => {
      let ok = 0;
      for (let i = 0; i < 100; i++) {
        const r = await post(rpc, Array(10).fill(logs()), ip);
        await r.text();
        if (r.status === 200) ok += 10;
      }
      return ok;
    };
    const read = (await many("1.1.1.1")) + (await many("2.2.2.2")) + (await many("3.3.3.3"));
    expect(read).toBeGreaterThanOrEqual(1000);
    expect(read).toBeLessThanOrEqual(1300);
    expect((await post(rpc, logs(), "4.4.4.4")).status).toBe(200);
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

describe("our server without a purse", () => {
  it("says it is closed and serves nothing", async () => {
    const { GET, POST, purseAddress } = await import("../server/courier.ts");
    expect(await (await GET()).json()).toEqual({ open: false });
    expect((await post(POST, {})).status).toBe(503);
    expect(purseAddress()).toBeNull();
    vi.stubEnv("COURIER_KEY", "not-a-key-but-private");
    expect(purseAddress()).not.toContain("private-");
    expect(purseAddress()).not.toContain("not-a-key");
    expect((await post(POST, {})).status).toBe(503);
  });

  it("takes a private key, or a long random secret from the host, and no guessable one", async () => {
    const { purseAddress } = await import("../server/courier.ts");
    const of = (text: string) => (vi.stubEnv("COURIER_KEY", text), purseAddress());
    const key = "ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
    expect([of(`0x${key}`), of(key), of(` ${key}\n`)]).toEqual(Array(3).fill("0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"));
    const made = "Cgl25Os8mUYcSXDYBV03aiWnOXCj5hc2NY3Uk7i82iU=";
    expect(of(made)).toBe(privateKeyToAccount(keccak256(stringToBytes(made))).address);
    for (let i = 0; i < 5000; i++) {
      const random = crypto.getRandomValues(new Uint8Array(32));
      expect(of(Buffer.from(random).toString("base64"))).toMatch(/^0x/);
    }
    for (const bad of [`0x${key.slice(1)}`, "password", "a".repeat(64) + "!", "12345678901234567890123456789012", "abcdefghijklmnopqrstuvwxyz0123456789", "correct1horse2".repeat(3)]) expect(of(bad)).toContain("none:");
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
  it("serves the endpoints to its own page only", async () => {
    const host = new URL(url).host;
    const status = async (h: Record<string, string>) => (await ask("/api/rpc", h, "POST", chainId)).status;
    expect(await status(own)).toBe(200);
    expect(await status({ origin: `http://${host}` })).toBe(200);
    expect(await status({})).toBe(403);
    expect(await status({ origin: "https://evil.example" })).toBe(403);
    for (const s of ["cross-site", "same-site", "none"]) expect(await status({ "sec-fetch-site": s, origin: `http://${host}` })).toBe(403);
    expect(JSON.parse((await ask("/api/courier", own)).body.toString())).toEqual({ open: false });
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
