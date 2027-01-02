import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { type IncomingMessage, type Server, type ServerResponse, createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, win32 } from "node:path";
import { promisify } from "node:util";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { gunzipSync } from "node:zlib";
import type { Plugin } from "vite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { HEADERS } from "../server/headers.ts";
import { POOL, PP_USDT, PP_USDT_ROUTER, PUBLIC_NODES, RELAYER_ADDRESS, RELAYER_URL, USDT } from "../src/core/config.ts";

const at = (s: Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
const listen = (s: Server) => new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Everything that these tests and their servers write for a while lies in one folder, which goes when they are done. */
const scratch = await mkdtemp(join(tmpdir(), "server-test-"));
process.env.TMPDIR = scratch;
afterAll(() => rm(scratch, { recursive: true, force: true, maxRetries: 5 }));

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

/** Where the web server under test stands. */
let url: string;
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
  it("has questions left for somebody new while ten strangers ask as often as they may", async () => {
    const rpc = await loadRpc();
    const batch = Array.from({ length: 10 }, (_, i) => call("eth_blockNumber", [], i));
    const passes = async (ip: string) => (await (await post(rpc, batch, ip)).json()).length === 10;
    for (let i = 0; i < 10; i++) while (await passes(`10.0.0.${i}`));
    // A page that is opened asks for about 40.
    for (let i = 0; i < 4; i++) expect(await passes("5.6.7.8")).toBe(true);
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
  it("keeps places for quick questions while many people ask for logs", async () => {
    const rpc = await loadRpc();
    let held: ServerResponse[] = [];
    answer = (req, res, body) => ([body].flat().some((c) => c.method === "eth_getLogs") ? void held.push(res) : plain(req, res, body));
    const strangers = Array.from({ length: 12 }, (_, i) => `10.0.0.${i}`);
    // Together with a quick question it is still one for logs.
    const greedy = strangers.flatMap((ip) => Array.from({ length: 20 }, (_, i) => post(rpc, i % 2 ? logs() : [call("eth_chainId"), logs()], ip)));
    expect((await Promise.all(greedy.slice(0, 20).map((r) => Promise.race([r.then(({ status }) => status), wait(300)])))).filter((status) => status === undefined)).toHaveLength(4);
    expect(held).toHaveLength(32);
    for (const ip of [...strangers, "10.0.1.1"]) expect((await post(rpc, call("eth_getBalance", [USDT, "latest"]), ip)).status).toBe(200);
    // Whoever finds no place has asked nothing, however often that is.
    for (let i = 0; i < 400; i++) expect((await post(rpc, logs(), "10.0.1.1")).status).toBe(429);
    for (const r of held) r.end("{}");
    for (const r of await Promise.all(greedy)) await r.text();
    held = [];
    answer = plain;
    for (const ip of [...strangers, "10.0.1.1"]) expect((await post(rpc, logs(), ip)).status).toBe(200);
  });
  it("has a place for somebody new while a few networks hold all they can get and the node answers slowly, also after those have come and gone", async () => {
    const rpc = await loadRpc();
    for (const [question, networks, most] of [[call("eth_blockNumber"), 3, 48], [logs(), 8, 24]] as const) {
      for (const round of [1, 2, 3]) {
        const held: ServerResponse[] = [];
        answer = (_, res) => void held.push(res);
        const open = Array.from({ length: networks }, (_, i) => Array.from({ length: 20 }, () => post(rpc, question, `10.0.${round}.${i}`))).flat();
        await expect.poll(() => held.length).toBe(most);
        answer = plain;
        const said = await post(rpc, question, "10.9.9.9");
        expect([question.method, round, said.status]).toEqual([question.method, round, 200]);
        await said.text();
        for (const r of held) r.end("{}");
        for (const r of await Promise.all(open)) await r.text();
      }
    }
  });
  it("gives a place back when the visitor leaves without reading", async () => {
    const rpc = await loadRpc();
    for (let i = 0; i < 40; i++) {
      const gone = new AbortController();
      expect((await rpc(new Request("http://x/", { method: "POST", signal: gone.signal, body: JSON.stringify(i % 2 ? logs() : call("eth_blockNumber")) }))).status).toBe(200);
      gone.abort();
    }
  });
  it("gives each place back once: neither all of them with the first answer, nor one twice when the line closes later", async () => {
    const rpc = await loadRpc();
    const held: ServerResponse[] = [];
    answer = (_, res) => void held.push(res);
    const lines = Array.from({ length: 16 }, () => new AbortController());
    const open = lines.map((l) => rpc(new Request("http://x/", { method: "POST", signal: l.signal, headers: { "x-client-ip": "1.2.3.4" }, body: JSON.stringify(call("eth_blockNumber")) })));
    await expect.poll(() => held.length).toBe(16);
    held[0]!.end("{}");
    const read = open.map(async (r, i) => (await (await r).text(), i));
    lines[await Promise.race(read)]!.abort();
    // One place is free, and one only.
    const again = post(rpc, call("eth_blockNumber"));
    await expect.poll(() => held.length).toBe(17);
    expect((await post(rpc, call("eth_blockNumber"))).status).toBe(429);
    for (const r of held) r.end("{}");
    await Promise.all([...read, again]);
  });
  it("gives a place back at once, however the node's answer ended", async () => {
    const rpc = await loadRpc();
    const ways: [string, typeof answer, (r: Response) => Promise<unknown>, number][] = [
      ["read to the end", plain, (r) => r.text(), 200],
      ["given up while reading", plain, async (r) => r.body!.cancel(), 200],
      ["no connection", (_, res) => void res.destroy(), (r) => r.text(), 502],
      ["refused without a word", (_, res) => void res.writeHead(500).end("no"), (r) => r.text(), 502],
      ["refused with a reason", (_, res) => void res.writeHead(400).end('{"error":{"code":-32000,"message":"too old"}}'), (r) => r.text(), 200],
    ];
    for (const [i, [name, how, end, status]] of ways.entries()) {
      answer = how;
      for (let n = 0; n < 18; n++) {
        const r = await post(rpc, logs(), `8.8.8.${i}`);
        expect([name, n, r.status]).toEqual([name, n, status]);
        await end(r);
      }
    }
  });
  it("passes no question for logs on whose topics are none", async () => {
    const rpc = await loadRpc();
    const topic = `0x${"ab".repeat(32)}`;
    const refused = async (topics: unknown) => !!(await (await post(rpc, logs({ topics }))).json()).error;
    for (const topics of ["x", { length: 0 }, [1], ["0x12"], [[topic, "0x12"]], Array(5).fill(null), [Array(11).fill(topic)]]) expect([topics, await refused(topics)]).toEqual([topics, true]);
    expect(seen).toEqual([]);
    expect(await refused([topic, null, [topic]])).toBe(false);
    expect(seen).toHaveLength(1);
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

it("gives up on an answer that stops in the middle, also when Node collects garbage meanwhile", async () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  answer = (_, res) => void res.writeHead(200).write("{");
  const index = createServer((_, res) => void res.writeHead(200).write("{"));
  await listen(index);
  vi.stubEnv("ASP_URL", at(index));
  const real = AbortSignal.timeout.bind(AbortSignal);
  const spy = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => real(600));
  const [{ PATHS }, links, payouts, rpc] = await Promise.all([import("../server/pool.ts"), import("../server/links.ts"), import("../server/payouts.ts"), loadRpc()]);
  const told = (r: Promise<Response>) => r.then((res) => res.text().then(() => `answered ${res.status}`, () => `broken off ${res.status}`));
  const all = [
    told(PATHS.find(([path]) => path.endsWith("leaves"))![1].GET!(new Request("http://x/"))),
    told(post(links.POST, { of: USDT })),
    told(post(payouts.POST, { hashes: [`0x${"cd".repeat(32)}`] })),
    told(post(rpc, call("eth_chainId"))),
  ];
  setTimeout(collect, 200);
  expect(await Promise.all(all.map((r) => Promise.race([r, wait(3000).then(() => "still waiting")])))).toEqual(["answered 502", "answered 502", "answered 200", "broken off 200"]);
  spy.mockRestore();
  index.closeAllConnections();
  index.close();
});

it("is started with what .env says, if there is one, and what is set already wins", async () => {
  const root = await mkdtemp(join(tmpdir(), "start-test-"));
  await mkdir(join(root, "server"));
  await writeFile(join(root, "server/index.ts"), "console.log(String(process.env.BSC_RPC_URL));");
  const [tsx, ...how] = (JSON.parse(await readFile("package.json", "utf8")) as { scripts: Record<string, string> }).scripts.start!.split(" ");
  expect(tsx).toBe("tsx");
  const start = async (set?: string) => (await promisify(execFile)(process.execPath, [join(process.cwd(), "node_modules/tsx/dist/cli.mjs"), ...how], { cwd: root, env: { PATH: process.env.PATH, ...(set !== undefined && { BSC_RPC_URL: set }) } })).stdout.trim();
  expect(await start()).toBe("undefined");
  await writeFile(join(root, ".env"), "# A comment\nBSC_RPC_URL=http://from.the.file/v2/key\n");
  expect([await start(), await start("http://set.already/")]).toEqual(["http://from.the.file/v2/key", "http://set.already/"]);
});

// Whoever starts it through npm passes the same signal on, so it can come twice.
it.each(["once", "twice"])("still answers whoever is waiting when it is told to stop %s, maybe about a payment, takes nobody new, and leaves no copies behind", async (often) => {
  const root = await mkdtemp(join(tmpdir(), "start-test-"));
  await cp("server", join(root, "server"), { recursive: true });
  await cp("src", join(root, "src"), { recursive: true, filter: (f) => !/\.\w+$/.test(f) || f.endsWith(".ts") });
  await copyFile("package.json", join(root, "package.json"));
  await symlink(join(process.cwd(), "node_modules"), join(root, "node_modules"));
  for (const d of ["dist", "tmp"]) await mkdir(join(root, d));
  await writeFile(join(root, "dist/index.html"), "front page ".repeat(1000));
  let reply = () => {};
  answer = (...a) => (reply = () => plain(...a));
  const [, how] = /startCommand: node (.+)/.exec(await readFile("render.yaml", "utf8"))!;
  const web = spawn(process.execPath, how!.split(" "), { cwd: root, env: { PATH: process.env.PATH, TMPDIR: join(root, "tmp"), PORT: "0", BSC_RPC_URL: at(node) } });
  const ended = new Promise((r) => web.on("exit", (code, signal) => r([code, signal])));
  const text = await new Promise<string>((r) => web.stdout.on("data", (d) => r(String(d))));
  url = /http:\S+/.exec(text)![0].replace("localhost", "127.0.0.1");
  await vi.waitFor(async () => expect(await readdir(join(root, "tmp")).then((l) => l.filter((f) => f.startsWith("page-")))).toHaveLength(1));
  const waiting = ask("/api/rpc", { "sec-fetch-site": "same-origin", connection: "keep-alive" }, "POST", JSON.stringify(call("eth_chainId")));
  await vi.waitFor(() => expect(seen).toHaveLength(1));
  web.kill("SIGTERM");
  await vi.waitFor(() => expect(ask("/")).rejects.toThrow("ECONNREFUSED"));
  if (often === "twice") web.kill("SIGTERM");
  // Time enough to die of it.
  await wait(100);
  reply();
  expect((await waiting).status).toBe(200);
  expect(await ended).toEqual([0, null]);
  expect((await readdir(join(root, "tmp"))).filter((f) => f.startsWith("page-"))).toEqual([]);
});

it("finds its files on Windows too, where paths have backslashes", async () => {
  const root = await mkdtemp(join(tmpdir(), "page-test-"));
  await mkdir(join(root, "assets"));
  await writeFile(join(root, "assets/a.js"), "let a = 1;");
  vi.doMock("node:path", async (real) => ({ ...(await real<typeof import("node:path")>()), relative: win32.relative, sep: win32.sep }));
  const { server } = await (await import("../server/index.ts")).app(root);
  vi.doUnmock("node:path");
  await listen(server);
  url = at(server);
  expect((await ask("/assets/a.js")).body.toString()).toBe("let a = 1;");
  server.closeAllConnections();
  server.close();
});

it("packs the page's own code first and then the proof files, each from small to large, because whoever wakes the server waits for the page", async () => {
  const root = await mkdtemp(join(tmpdir(), "page-test-"));
  const files = [["circuits/b/vkey", 2_000], ["assets/d.js", 300_000], ["circuits/a/zkey", 900_000], ["index.html", 5_000], ["assets/c.js", 100_000], ["assets/e.css", 20_000], ["circuits/b/zkey", 400_000]] as const;
  for (const d of ["assets", "circuits/a", "circuits/b"]) await mkdir(join(root, "dist", d), { recursive: true });
  const names = new Map<string, string>();
  for (const [name, size] of files) {
    const text = randomBytes(size / 2).toString("hex");
    await writeFile(join(root, "dist", name), text);
    names.set(createHash("sha256").update(text).digest("hex").slice(0, 32), name);
  }
  // Each copy lies under the hash of what it holds.
  const packed: (string | undefined)[] = [];
  vi.doMock("node:fs", async (real) => {
    const fs = await real<typeof import("node:fs")>();
    return { ...fs, createWriteStream: (at: string) => (packed.push(names.get(basename(at))), fs.createWriteStream(at)) };
  });
  const { server, compressed } = await (await import("../server/index.ts")).app(join(root, "dist"));
  vi.doUnmock("node:fs");
  await compressed;
  expect(packed).toEqual(["index.html", "assets/e.css", "assets/c.js", "assets/d.js", "circuits/b/vkey", "circuits/b/zkey", "circuits/a/zkey"]);
  // Closes what was never opened, so that the copies go too.
  server.emit("close");
});

describe("the web server", () => {
  const PROOF = 40_000_000;
  const WAY_OUT = 9_000_000;
  const CLIP = 9_000_000;
  const CODE = 9_000_000;
  const PICTURE = 2_000_000;
  /** The films as they are. A browser takes one of the two kinds, and both forms only when its window changes a lot. */
  const CLIPS = new URL("../src/film/clips/", import.meta.url);
  /** Half as long once it is packed, as a real one is. */
  const wasm = Buffer.from(randomBytes(100_000).toString("hex"));
  const print = createHash("sha256").update(wasm).digest("hex");
  let films: string[];
  let root: string;
  let server: Server;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "page-test-"));
    await mkdir(join(root, "dist/assets"), { recursive: true });
    for (const c of ["deposit", "ragequit"]) await mkdir(join(root, "dist/circuits", c), { recursive: true });
    await writeFile(join(root, "secret.txt"), "outside");
    await writeFile(join(root, "dist/index.html"), "<!doctype html>front page");
    await writeFile(join(root, "dist/assets/a.js"), "let a = 1;\n".repeat(1000));
    await writeFile(join(root, "dist/circuits/deposit/zkey"), Buffer.alloc(PROOF, 7));
    await writeFile(join(root, "dist/circuits/ragequit/zkey"), Buffer.alloc(WAY_OUT, 7));
    await writeFile(join(root, "dist/circuits/ragequit/wasm"), wasm);
    await writeFile(join(root, "dist/assets/long.webm"), Buffer.alloc(CLIP, 7));
    await writeFile(join(root, "dist/assets/large.js"), Buffer.alloc(CODE, 32));
    await writeFile(join(root, "dist/og.png"), Buffer.alloc(PICTURE, 7));
    await writeFile(join(root, "dist/demo.mp4"), "0123456789");
    films = (await readdir(CLIPS)).filter((f) => f.endsWith(".mp4"));
    for (const f of films) await copyFile(new URL(f, CLIPS), join(root, "dist/assets", f));
    await writeFile(join(root, "dist/empty.txt"), "");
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

  const chainId = JSON.stringify(call("eth_chainId"));

  it("serves the page, with every security header, and compresses", async () => {
    const page = await ask("/");
    expect(page.body.toString()).toContain("front page");
    for (const [k, v] of Object.entries(HEADERS)) expect(page.headers[k.toLowerCase()]).toBe(v);
    expect(HEADERS["Content-Security-Policy"]).toMatch(/script-src 'self' 'wasm-unsafe-eval';/);
    // The page may talk to these and to nobody else. The pool's index is not among them: only this server asks it.
    expect(/connect-src ([^;]*);/.exec(HEADERS["Content-Security-Policy"]!)![1]!.split(" ").sort()).toEqual(["'self'", RELAYER_URL, ...PUBLIC_NODES].sort());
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
    const empty = await ask("/empty.txt");
    expect([empty.status, empty.body.length]).toEqual([200, 0]);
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
  it("sends the rest of a proof file to whoever has the beginning of the same one, and the whole of any other", async () => {
    const piece = async (more: Record<string, string> = {}) => {
      const { status, headers, body } = await ask("/circuits/ragequit/wasm", { ...own, "accept-encoding": "gzip", ...more });
      return [status, headers["content-encoding"], headers["content-range"], headers["accept-ranges"], body.length];
    };
    const packed = await piece();
    expect(packed).toEqual([200, "gzip", undefined, undefined, expect.any(Number)]);
    expect(packed[4]).toBeLessThan(150_000);
    expect(await piece({ "accept-encoding": "identity" })).toEqual([200, undefined, undefined, "bytes", 200_000]);
    // Places are counted in the file as it is, never in the packed copy.
    const rest = [206, undefined, "bytes 150000-199999/200000", "bytes", 50_000];
    expect(await piece({ range: "bytes=150000-" })).toEqual(rest);
    for (const tag of [`"${print.slice(0, 32)}"`, `W/"${print.slice(0, 32)}"`]) expect(await piece({ range: "bytes=150000-", "if-range": tag })).toEqual(rest);
    expect((await ask("/circuits/ragequit/wasm", { ...own, range: "bytes=150000-" })).body).toEqual(wasm.subarray(150_000));
    for (const tag of ['"old"', `"${print.slice(0, 32)}-gz"`]) expect(await piece({ range: "bytes=150000-", "if-range": tag })).toEqual(packed);
    expect((await piece({ range: "bytes=200000-" }))[0]).toBe(416);
    expect((await piece({ range: "bytes=150000-", "sec-fetch-site": "cross-site" }))[0]).toBe(403);
  });
  it("counts of a file that comes in pieces only the pieces", async () => {
    const part = async (range?: string) => (await ask("/circuits/ragequit/zkey", { ...own, "cf-connecting-ip": "10.7.0.1", ...(range && { range }) })).status;
    for (let i = 0; i < 40; i++) expect(await part("bytes=8000000-")).toBe(206);
    expect([await part(), await part(), await part("bytes=8000000-")]).toEqual([200, 429, 206]);
  });
  it("brings a page its proof file over a line that breaks off all the time, and sends no byte twice", async () => {
    const real = fetch;
    const ranges: (string | undefined)[] = [];
    vi.stubGlobal("fetch", async (path: string, o: RequestInit) => {
      ranges.push((o.headers as Record<string, string> | undefined)?.range);
      const { body, status, headers } = await real(`${url}${path}`, o);
      let left = 60_000;
      const line = new TransformStream<Uint8Array, Uint8Array>({
        transform(b, c) {
          c.enqueue(b.slice(0, left));
          left = Math.max(0, left - b.length);
        },
        flush: (c) => void (left || c.error(new TypeError("network error"))),
      });
      return new Response(body!.pipeThrough(line), { status, headers });
    });
    const { circuitsAt } = await import("../src/core/circuits.ts");
    const all = { wasmSha256: print, provingKeySha256: print, verificationKeySha256: print };
    expect(Buffer.from(await circuitsAt("/circuits", { ragequit: all }).getWasm("ragequit")).equals(wasm)).toBe(true);
    vi.unstubAllGlobals();
    // Never much more than the line has brought at once: what it swallows counts for this visitor all the same.
    expect(ranges).toEqual([undefined, "bytes=60000-179999", "bytes=120000-239999", "bytes=180000-299999"]);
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
  it("treats a whole IPv6 line as one visitor, and believes the header only on Render", async () => {
    const batch = JSON.stringify(Array.from({ length: 10 }, (_, i) => call("eth_chainId", [], i)));
    const flood = async (n: number, ip: (i: number) => string) => {
      const got: number[] = [];
      for (let i = 0; i < n; i++) got.push((await ask("/api/rpc", { ...own, "cf-connecting-ip": ip(i) }, "POST", batch)).status);
      return got.filter((s) => s === 200).length;
    };
    expect(await flood(110, (i) => `2001:db8:0:${i.toString(16)}::1`)).toBe(100);
    vi.stubEnv("RENDER", "");
    expect(await flood(110, (i) => `9.9.9.${i}`)).toBe(100);
  });
  it("holds 16 unfinished requests of one visitor and 400 of all, and the oldest makes room for whoever comes", async () => {
    const begin = (ip: string) => {
      const req = request(`${url}/api/links`, { method: "POST", agent: false, headers: { ...own, "cf-connecting-ip": ip, "content-length": 100 } });
      const status = new Promise<number>((ok) => req.on("response", (res) => ok(res.resume().statusCode!)).on("error", () => ok(0)));
      req.write("{");
      return { req, status };
    };
    /** What each was told so far. 0 is a closed line, 1 is nothing. */
    const told = async (all: ReturnType<typeof begin>[], status: number) => (await Promise.all(all.map((r) => Promise.race([r.status, wait(500).then(() => 1)])))).filter((s) => s === status).length;
    const many = (n: number, ip: (i: number) => string) => Array.from({ length: n }, (_, i) => begin(ip(i)));
    const greedy = many(20, () => "10.0.0.1");
    expect([await told(greedy, 429), await told(greedy, 1)]).toEqual([4, 16]);
    for (const { req } of greedy) req.end(" ".repeat(99));
    // Read to its end, and no list of addresses. Now all places are free again.
    expect(await told(greedy, 400)).toBe(16);
    const log = vi.spyOn(console, "error");
    const crowd = many(400, (i) => `10.0.1.${i % 25}`);
    expect(await told(crowd, 1)).toBe(400);
    expect((await ask("/api/links", { ...own, "cf-connecting-ip": "10.0.0.2" }, "POST", "{}")).status).toBe(400);
    expect([await told(crowd, 0), await told(crowd, 1)]).toEqual([1, 399]);
    for (const { req } of crowd) req.destroy();
    // Nothing here is an error of the server, and nobody can fill its log this way.
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });
  /** Downloads a file and throws it away. The answer is the status. */
  const get = (path: string, ip: string) => new Promise<number>((ok, no) => request(`${url}${path}`, { headers: { ...own, "cf-connecting-ip": ip } }, (r) => r.resume().on("close", () => ok(r.statusCode!))).on("error", no).end());
  /** How often a visitor gets it before our server says no. */
  const often = async (path: string, ip: string, most = 40) => {
    for (let i = 0; i < most; i++) if ((await get(path, ip)) !== 200) return i;
    return most;
  };
  it("lets nobody use up the day's traffic, and counts only what was sent", async () => {
    const drop = () => new Promise<void>((ok) => request(`${url}/circuits/deposit/zkey`, { headers: { ...own, "cf-connecting-ip": "2001:db8::1" } }, (r) => (r.destroy(), ok())).end());
    // As a whole these would have been the share of eight days.
    for (let i = 0; i < 30; i++) await drop();
    // One IPv6 line is one visitor.
    expect([await often("/circuits/deposit/zkey", "2001:db8::2"), await often("/circuits/deposit/zkey", "7.7.7.7")]).toEqual([3, 3]);
    expect((await ask("/circuits/deposit/zkey", { ...own, "cf-connecting-ip": "2001:db8::3" })).body.toString()).toContain("Try again tomorrow.");
    // Each kind of file has its own share, and the page itself always opens.
    expect([await often("/assets/long.webm", "2001:db8::4"), await often("/assets/large.js", "2001:db8::5"), await often("/circuits/ragequit/zkey", "2001:db8::6"), await often("/og.png", "2001:db8::7")]).toEqual([5, 16, 5, 9]);
    expect(await get("/", "2001:db8::7")).toBe(200);
    expect((await ask("/circuits/deposit/zkey", { "sec-fetch-site": "cross-site" })).status).toBe(403);
  });
  it("has every film for ten people behind one address, and no more for all together than the host gives in a month", async () => {
    for (let person = 0; person < 10; person++) for (const f of films) expect([person, f, await get(`/assets/${f}`, "10.3.0.1")]).toEqual([person, f, 200]);
    let sent = 10 * (await Promise.all(films.map(async (f) => (await stat(new URL(f, CLIPS))).size))).reduce((a, b) => a + b);
    for (let i = 2; i < 80; i++) sent += CLIP * (await often("/assets/long.webm", `10.3.0.${i}`));
    expect(await get("/assets/long.webm", "10.3.1.1")).toBe(503);
    expect(sent * 30).toBeLessThan(5e9);
  });
  it("still has the way out, the code and the first pictures for everybody when many have used up the rest", async () => {
    for (let i = 0; i < 12; i++) await Promise.all(["/circuits/deposit/zkey", "/assets/long.webm", "/og.png"].map((path) => often(path, `10.1.0.${i}`)));
    const later = (path: string) => get(path, "10.2.0.1");
    expect(await Promise.all(["/circuits/deposit/zkey", "/assets/long.webm", "/og.png"].map(later))).toEqual([503, 503, 503]);
    expect(await Promise.all(["/", "/circuits/ragequit/zkey", "/assets/a.js", "/assets/scene.webp"].map(later))).toEqual([200, 200, 200, 200]);
  });
  it("tells a visitor why there is no more, and lets whoever has a file already go on with it", async () => {
    const { etag } = (await ask("/assets/large.js", own, "HEAD")).headers;
    const again = (more: object = {}) => ask("/assets/large.js", { ...own, "cf-connecting-ip": "10.4.0.1", ...more });
    // Nothing of this comes out of the share.
    for (let i = 0; i < 30; i++) expect((await again({ "if-none-match": etag! })).status).toBe(304);
    expect(await often("/assets/large.js", "10.4.0.1")).toBe(16);
    const no = await again();
    expect([no.status, JSON.parse(no.body.toString())]).toEqual([429, { error: "Your network has downloaded this page too often today. Try again tomorrow." }]);
    expect((await again({ "if-none-match": etag! })).status).toBe(304);
  });
  /** One of each kind of answer about a file, for one visitor: the statuses. Most of these are headers and little else. */
  const kinds = async (ip: string) => {
    const from = { "cf-connecting-ip": ip };
    const { etag } = (await ask("/demo.mp4", { "cf-connecting-ip": "10.6.9.9" }, "HEAD")).headers;
    const all = [ask("/", from), ask("/nope", from), ask("/demo.mp4", { ...from, "if-none-match": etag! }), ask("/", from, "HEAD"), ask("/", from, "POST"), ask("/demo.mp4", { ...from, range: "bytes=10-" }), ask("/demo.mp4", { ...from, range: "bytes=0-0" }), ask("/circuits/deposit/zkey", { ...from, "sec-fetch-site": "cross-site" })];
    return (await Promise.all(all)).map((r) => r.status);
  };
  const EACH = [200, 404, 304, 200, 405, 416, 206, 403];
  it("stops a visitor who asks for files on and on, whatever the answers are, and nobody else", async () => {
    for (let i = 0; i < 150; i++) expect(await kinds("10.6.0.1")).toEqual(EACH);
    expect(await kinds("10.6.0.1")).toEqual(EACH.map(() => 429));
    const no = await ask("/", { "cf-connecting-ip": "10.6.0.1" });
    expect([JSON.parse(no.body.toString()), Number(no.headers["retry-after"]) > 0]).toEqual([{ error: "Too many requests. Wait a minute." }, true]);
    // An open page still gets its answers, and the host still hears that the server is up.
    expect((await ask("/api/rpc", { ...own, "cf-connecting-ip": "10.6.0.1" }, "POST", chainId)).status).toBe(200);
    expect((await ask("/healthz", { "cf-connecting-ip": "10.6.0.1" })).status).toBe(200);
    expect(await kinds("10.6.0.2")).toEqual(EACH);
  });
  it("counts the headers of every answer about a file for the day", async () => {
    const { tooOften } = await import("../server/traffic.ts");
    let most = 0;
    while (!tooOften("10.7.0.1")) most++;
    expect(await kinds("10.7.0.1")).toEqual(EACH.map(() => 429));
    for (let i = EACH.length + 1; i < most; i++) tooOften("10.7.0.2");
    expect(await kinds("10.7.0.2")).toEqual(EACH);
    expect((await ask("/", { "cf-connecting-ip": "10.7.0.2" })).body.toString()).toContain("Try again tomorrow.");
    expect(await kinds("10.7.0.3")).toEqual(EACH);
  });
  it("says no in fewer bytes than it saves, and never to the host, which asks again and again whether it is up", async () => {
    const size = (r: Awaited<ReturnType<typeof ask>>) => JSON.stringify(r.headers).length + r.body.length;
    for (const r of [await ask("/healthz"), await ask("/", {}, "POST"), await ask("/api/nope"), await ask("/%zz"), await ask("/api/rpc", {}, "POST", chainId)]) expect(size(r)).toBeLessThan(350);
    const up = async (n: number) => new Set((await Promise.all(Array.from({ length: n }, () => ask("/healthz")))).map((r) => `${r.status} ${r.body}`));
    for (let i = 0; i < 15; i++) expect([...(await up(100))]).toEqual(["200 ok"]);
  });
  it("counts what the node's answers take of the traffic too", async () => {
    const long = Buffer.alloc(4_000_000, 0x20);
    answer = (_, res) => void res.end(long);
    const search = (ip: string) => ask("/api/rpc", { ...own, "cf-connecting-ip": ip }, "POST", JSON.stringify(logs()));
    for (let i = 0; i < 12; i++) expect((await search("10.8.0.1")).status).toBe(200);
    // The next one does not fit any more.
    await expect(search("10.8.0.1")).rejects.toThrow();
    const no = await search("10.8.0.1");
    // viem would wait until the time that this names, and the page with it.
    expect([no.status, no.headers["retry-after"], JSON.parse(no.body.toString())]).toEqual([429, undefined, { error: "Your network has downloaded data from BNB Chain too often today. Try again tomorrow." }]);
    expect((await search("10.8.0.2")).status).toBe(200);
  });
  it("keeps a line open for longer than the host's edge does, which would otherwise send a question into a closed one", async () => {
    // Render keeps its lines for 75 seconds.
    expect(Number(/timeout=(\d+)/.exec(String((await ask("/healthz", { connection: "keep-alive" })).headers["keep-alive"]))?.[1])).toBeGreaterThan(75);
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

describe("what the page asks 0xbow through this server", () => {
  const SNAPSHOT = "/api/asp/56/public/event-snapshot/payload";
  const LEAVES = "/api/asp/association-set/leaves";
  const LABELS = ["/api/asp/labels/rejected", "/api/asp/labels/poi-required"];
  const DETAILS = "/api/relayer/v1/details";
  const QUOTE = "/api/relayer/v1/quote/evm/56/receive";
  const RELAY = "/api/relayer/v1/relay/evm/56/withdrawal";
  /** The index and the relayer in one. */
  let bow: Server;
  let heard: { method: string; url: string; headers: string; body: string }[];
  let reply: (res: ServerResponse, url: string) => void;
  let server: Server;
  /** What the page writes when it asks for the terms of a refill. */
  const WISH = JSON.stringify({ asset: PP_USDT, commit: true, recipient: `0x${"5".repeat(40)}`, extraGas: false, amount: "20000000000000000000" });
  let offers = 0;
  const signed = (n: number) => ({ feeAmount: "5", signedRelayerCommitment: `0x${String(n).padStart(130, "aB")}` });
  const offer = (res: ServerResponse) => void res.writeHead(201).end(JSON.stringify({ feeAmount: "5", feeCommitment: signed(++offers) }));
  /** A payment with an offer that this server has just handed out. */
  const payment = async () => {
    const before = reply;
    reply = offer;
    await ask(QUOTE, own, "POST", WISH);
    reply = before;
    heard.pop();
    return JSON.stringify({ proof: 1, signedFeeCommitment: signed(offers) });
  };
  beforeAll(async () => {
    bow = createServer(async (req, res) => {
      let body = "";
      for await (const c of req) body += c;
      heard.push({ method: req.method!, url: req.url!, headers: JSON.stringify(req.headers), body });
      reply(res, req.url!);
    });
    await listen(bow);
  });
  afterAll(() => void (bow.closeAllConnections(), bow.close()));
  beforeEach(async () => {
    heard = [];
    reply = (res) => void res.end("{}");
    vi.stubEnv("ASP_URL", `${at(bow)}/index`);
    vi.stubEnv("RELAYER_URL", `${at(bow)}/relayer`);
    ({ server } = await (await import("../server/index.ts")).app(await mkdtemp(join(tmpdir(), "page-test-"))));
    await listen(server);
    url = at(server);
  });
  afterEach(() => void (vi.unstubAllGlobals(), server.closeAllConnections(), server.close()));

  it("passes these questions on and no other", async () => {
    const asked = async (method: string, path: string, body?: string) => {
      heard = [];
      const { status } = await ask(path, own, method, body);
      return [status, ...heard.map((h) => `${h.method} ${h.url} ${h.body}`.trim())];
    };
    const which = `chainId=56&entrypoint=${POOL.entrypoint}`;
    expect(await asked("GET", SNAPSHOT)).toEqual([200, `GET /index/56/public/event-snapshot/payload?entrypoint=${POOL.entrypoint}`]);
    for (const list of ["labels/rejected", "labels/poi-required", "association-set/leaves"]) expect(await asked("GET", `/api/asp/${list}`)).toEqual([200, `GET /index/${list}?${which}`]);
    expect(await asked("GET", DETAILS)).toEqual([200, "GET /relayer/v1/details"]);
    expect(await asked("POST", QUOTE, WISH)).toEqual([200, `POST /relayer/v1/quote/evm/56/receive ${WISH}`]);
    const paid = await payment();
    expect(await asked("POST", RELAY, paid)).toEqual([200, `POST /relayer/v1/relay/evm/56/withdrawal ${paid}`]);
    for (const path of [SNAPSHOT, LEAVES, DETAILS, "/api/people"]) expect(await asked("POST", path, "{}")).toEqual([405]);
    for (const path of [QUOTE, RELAY]) expect(await asked("GET", path)).toEqual([405]);
    // The first two would name a single note, and nobody needs the third.
    for (const path of ["/api/asp/labels/5/status", "/api/asp/56/public/note-events", "/api/asp/association-set/root", "/api/asp", "/api/asp/", "/api/asp/public-key", "/api/asp/1/public/event-snapshot/payload", "/api/relayer", "/api/relayer/v1/quote/evm/1/receive", "/api/relayer/v1/relay/evm/56/transfer", `${LEAVES}/`]) expect([path, ...(await asked("GET", path))]).toEqual([path, 404]);
  });

  it("writes each question itself, and takes nothing from the page but the block that a long list goes on from", async () => {
    await ask(`${LEAVES}?chainId=1&entrypoint=0x1&label=5`, own);
    await ask(`${DETAILS}?a=1`, own);
    expect(heard.map((h) => h.url)).toEqual([`/index/association-set/leaves?chainId=56&entrypoint=${POOL.entrypoint}`, "/relayer/v1/details"]);
    // Every other number would be another long list for this server to work on.
    const since = async (block: string) => (await ask(`${SNAPSHOT}?entrypoint=0x1&sinceBlock=${block}&since=3`, own)).status;
    const refused = async (blocks: string[]) => {
      heard = [];
      for (const block of blocks) expect([block, await since(block)]).toEqual([block, 400]);
      expect(heard).toEqual([]);
    };
    await refused(["", "-1", "1e9", "0x10", "7%20", "7%26label%3D5", "7".repeat(30), "141000000"]);
    reply = (res) => void res.end(page({ hasMore: true }));
    await ask(SNAPSHOT, own);
    await refused(["141000001"]);
    reply = (res) => void res.end(page({ snapshotBlockNumber: "141000001" }));
    expect(await since("141000000")).toBe(200);
    expect(heard.map((h) => h.url)).toEqual([`/index/56/public/event-snapshot/payload?entrypoint=${POOL.entrypoint}&sinceBlock=141000000`]);
    // That was the end of the list.
    await refused(["141000001"]);
  });

  it("asks the relayer for nothing but a refill's terms, and hands over no payment without an offer that came through here", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    for (const odd of ["", "{}", '{"a":1}', WISH.replace("true", "false"), WISH.replace(PP_USDT, USDT), WISH.replace('"amount":"', '"amount":"-'), WISH.replace("}", ',"more":1}')]) expect([odd, (await ask(QUOTE, own, "POST", odd)).status]).toEqual([odd, 400]);
    for (const odd of ["", "{}", '{"proof":1}', JSON.stringify({ proof: 1, signedFeeCommitment: signed(5_000) })]) expect([odd, (await ask(RELAY, own, "POST", odd)).status]).toEqual([odd, 403]);
    expect(heard).toEqual([]);
    const [paid, later] = [await payment(), await payment()];
    // The SDK sends a payment up to four times when the line breaks.
    const got: number[] = [];
    for (let i = 0; i < 7; i++) got.push((await ask(RELAY, own, "POST", paid)).status);
    expect(got).toEqual([200, 200, 200, 200, 200, 403, 403]);
    vi.advanceTimersByTime(4 * 60_000);
    expect((await ask(RELAY, own, "POST", later)).status).toBe(200);
    vi.advanceTimersByTime(60_000);
    expect((await ask(RELAY, own, "POST", later)).status).toBe(403);
  });

  it("understands what the SDK writes when it asks for terms and hands a payment over", async () => {
    const { interactor } = await import("../src/core/spend.ts");
    const real = fetch;
    vi.stubGlobal("fetch", (to: string, o: RequestInit) => real(to, { ...o, headers: { ...(o.headers as object), ...own } }));
    const relayer = { url: `${url}/api/relayer`, name: "0xbow", status: "active", chainId: 56, chainType: "evm", address: RELAYER_ADDRESS, processorAddress: POOL.relay } as const;
    const terms = { recipient: USDT, asset: PP_USDT, amountSent: "7", amountReceived: "5", data: "0x00", expiration: Date.now() + 60_000, ...signed(++offers) };
    reply = (res, path) => void res.writeHead(201).end(JSON.stringify(path.includes("quote") ? { txCost: "1", gasPrice: "1", feeAmount: "5", amountSent: "7", amountReceived: "5", feeCommitment: terms } : { txHash: "0x5" }));
    for (const extraGas of [true, false]) await interactor(relayer).getWithdrawalQuote(relayer, { asset: PP_USDT, amount: "20000000000000000000", recipient: USDT, extraGas, commit: true });
    const two = ["0x1", "0x2"];
    const paid = { proof: { proof: { pi_a: two, pi_b: [two, two], pi_c: two, protocol: "groth16", curve: "bn128" }, publicSignals: two }, noteData: [], signedFeeCommitment: terms, inputNullifierNumber: 1, outputCommitmentNumber: 1, processorAddress: PP_USDT_ROUTER, minUnderlyingOut: "0x5" };
    expect(await interactor(relayer).relayWithdrawal(relayer, paid as never)).toBe("0x5");
    expect(heard).toHaveLength(3);
  });

  it("answers its own page only", async () => {
    for (const site of ["cross-site", "same-site", "none"]) {
      for (const path of [SNAPSHOT, DETAILS]) expect((await ask(path, { "sec-fetch-site": site })).status).toBe(403);
      for (const path of [QUOTE, RELAY]) expect((await ask(path, { "sec-fetch-site": site }, "POST", "{}")).status).toBe(403);
    }
    expect((await ask(RELAY, { origin: "https://evil.example" }, "POST", "{}")).status).toBe(403);
    expect(heard).toEqual([]);
  });

  it("tells 0xbow nothing about who asked", async () => {
    const paid = await payment();
    const visitor = { ...own, cookie: "a=visitor-mark", "user-agent": "visitor-mark/1.0", referer: "https://visitor-mark.example/", "accept-language": "tr-TR", authorization: "visitor-mark", origin: "https://visitor-mark.example", "x-forwarded-for": "203.0.113.9", "cf-connecting-ip": "203.0.113.9", "x-client-ip": "203.0.113.9", "x-other": "visitor-mark" };
    vi.stubEnv("RENDER", "true");
    for (const path of [SNAPSHOT, LEAVES, DETAILS]) expect((await ask(path, visitor)).status).toBe(200);
    for (const [path, body] of [[QUOTE, WISH], [RELAY, paid]] as const) expect((await ask(path, visitor, "POST", body)).status).toBe(200);
    expect(heard).toHaveLength(5);
    expect(JSON.stringify(heard)).not.toMatch(/visitor-mark|203\.0\.113\.9|tr-TR/);
  });

  it("hands on what 0xbow says and how, also when it says no", async () => {
    const paid = await payment();
    // By these words the page knows that the pool has a new list of approved deposits, and proves the payment again.
    const words = '{"error":"execution reverted: InvalidASPRoot() 0xbc158616"}';
    for (const [path, status, body] of [[QUOTE, 201, WISH], [RELAY, 400, paid], [RELAY, 500, paid], [DETAILS, 429], [LEAVES, 503], [SNAPSHOT, 404]] as const) {
      reply = (res) => void res.writeHead(status, { "content-type": "text/html", "set-cookie": "a=b" }).end(words);
      const r = await ask(path, own, body ? "POST" : "GET", body);
      expect([path, r.status, r.body.toString(), r.headers["content-type"], r.headers["cache-control"], r.headers["set-cookie"]]).toEqual([path, status, words, "application/json", "no-store", undefined]);
    }
  });

  it("asks again when the line breaks, but not after any other failure, and says which of the two did not answer", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    const paid = await payment();
    const all = () => {
      // What is kept has been forgotten by then.
      vi.advanceTimersByTime(60_000);
      heard = [];
      return Promise.all(([[SNAPSHOT], [LEAVES], [DETAILS], [QUOTE, WISH], [RELAY, paid]] as const).map(async ([path, body]) => {
        const r = await ask(path, own, body ? "POST" : "GET", body);
        return [r.status, JSON.parse(r.body.toString()).error];
      }));
    };
    const [index, relayer] = [[502, "The pool's public index did not answer. Try again in a minute."], [502, "The pool's relayer did not answer. Try again in a minute."]];
    // Nobody can say what became of a payment that was handed over.
    const silent = [index, index, relayer, relayer, [502, "The pool's relayer did not answer. The payment may still go through."]];
    // The line breaks before a word is said, or in the middle of one.
    const breaks = [(res: ServerResponse) => void res.destroy(), (res: ServerResponse) => void (res.writeHead(200, { "content-length": 100 }).write('{"labels":'), setTimeout(() => res.destroy(), 20))];
    for (const broken of breaks) {
      const tries = new Map<string, number>();
      reply = (res, path) => (tries.set(path, (tries.get(path) ?? 0) + 1), tries.get(path)! < 4 ? broken(res) : void res.end("{}"));
      expect(await all()).toEqual(Array(5).fill([200, undefined]));
      expect(heard).toHaveLength(20);
    }
    reply = breaks[0]!;
    expect(await all()).toEqual(silent);
    expect(heard).toHaveLength(20);
    // The relayer may have taken what it heard before the line broke. That it has heard enough by now says nothing about that.
    reply = (res) => (heard.length === 1 ? void res.destroy() : void res.writeHead(429).end("{}"));
    heard = [];
    const later = await ask(RELAY, own, "POST", paid);
    expect([later.status, JSON.parse(later.body.toString()).error, heard.length]).toEqual([...silent[4]!, 2]);
  });

  it("follows 0xbow nowhere else", async () => {
    const paid = await payment();
    // Somewhere else there may be anybody. And one answer without a word in it.
    for (const reached of [(res: ServerResponse, path: string) => void (path === "/stranger" ? res.end("{}") : res.writeHead(307, { location: "/stranger" }).end()), (res: ServerResponse) => void res.writeHead(204).end()]) {
      heard = [];
      reply = reached;
      expect((await ask(LEAVES, own)).status).toBe(502);
      for (const [path, body] of [[QUOTE, WISH], [RELAY, paid]] as const) expect((await ask(path, own, "POST", body)).status).toBe(502);
      expect(heard.map((h) => h.url.split("?")[0])).toEqual(["/index/association-set/leaves", "/relayer/v1/quote/evm/56/receive", "/relayer/v1/relay/evm/56/withdrawal"]);
    }
  });

  it("gives up before the page does, and waits a minute for an answer about a payment", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const paid = await payment();
    const asked: number[] = [];
    const real = AbortSignal.timeout.bind(AbortSignal);
    const spy = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => (asked.push(ms), real(50)));
    for (const silence of [() => {}, (res: ServerResponse) => void res.writeHead(200).write("{")]) {
      reply = silence;
      for (const path of [SNAPSHOT, LEAVES, DETAILS]) expect((await ask(path, own)).status).toBe(502);
      for (const [path, body] of [[QUOTE, WISH], [RELAY, paid]] as const) expect((await ask(path, own, "POST", body)).status).toBe(502);
      vi.advanceTimersByTime(60_000);
    }
    spy.mockRestore();
    // The SDK waits 15 seconds for anything.
    expect(asked).toEqual([12_000, 12_000, 12_000, 12_000, 60_000, 12_000, 12_000, 12_000, 12_000, 60_000]);
  });

  it("takes a long list, and stops an answer that does not end", async () => {
    const long = JSON.stringify({ notes: "x".repeat(15_000_000) });
    reply = (res) => void res.end(long);
    expect(gunzipSync((await ask(SNAPSHOT, { ...own, "accept-encoding": "gzip" })).body).length).toBe(long.length);
    let given = 0;
    reply = (res) => {
      const more = () => {
        while (!res.destroyed && given < 600e6) {
          given += 1e6;
          if (!res.write(Buffer.alloc(1e6, 0x20))) return void res.once("drain", more);
        }
      };
      more();
    };
    expect((await ask(LEAVES, own)).status).toBe(502);
    await wait(100);
    expect(given).toBeLessThan(60e6);
  });

  it("asks once what several want to know at the same moment, and whoever leaves takes nothing from the others", async () => {
    let held: ServerResponse[] = [];
    reply = (res) => void held.push(res);
    for (const path of [SNAPSHOT, LEAVES, DETAILS]) {
      [heard, held] = [[], []];
      const leaves = request(`${url}${path}`, { headers: own }).on("error", () => {});
      leaves.end();
      await expect.poll(() => held.length).toBe(1);
      const others = [ask(path, own), ask(path, own)];
      await wait(30);
      leaves.destroy();
      await wait(30);
      for (const res of held) res.end('{"leaves":["5"]}');
      for (const r of await Promise.all(others)) expect([r.status, r.body.toString()]).toEqual([200, '{"leaves":["5"]}']);
      expect([path, heard.length]).toEqual([path, 1]);
    }
  });

  it("hands a payment over once when the page sends it again before the relayer has answered", async () => {
    const [one, other] = [await payment(), await payment()];
    // The SDK waits 15 seconds and then sends the same payment again.
    const held: ServerResponse[] = [];
    reply = (res) => void held.push(res);
    const twice = [ask(RELAY, own, "POST", one), ask(RELAY, own, "POST", one)];
    const another = ask(RELAY, own, "POST", other);
    await expect.poll(() => held.length).toBeGreaterThanOrEqual(2);
    await wait(30);
    expect(heard.map((h) => h.body).sort()).toEqual([one, other].sort());
    for (const res of held) res.end('{"txHash":"0x5"}');
    for (const r of await Promise.all([...twice, another])) expect(r.body.toString()).toBe('{"txHash":"0x5"}');
    // Later it is a new question, and the relayer knows best what to say to it.
    reply = (res) => void res.writeHead(400).end('{"error":"spent"}');
    expect((await ask(RELAY, own, "POST", one)).status).toBe(400);
  });

  it("keeps the pool's record for five seconds and the relayer's details for a minute, and nothing else", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const paid = await payment();
    let n = 0;
    reply = (res) => void res.end(JSON.stringify({ n: ++n }));
    const told = async (path: string, body?: string) => JSON.parse((await ask(path, own, body ? "POST" : "GET", body)).body.toString()).n;
    for (const [path, ms] of [[SNAPSHOT, 5_000], [DETAILS, 60_000]] as const) {
      const first = await told(path);
      vi.advanceTimersByTime(ms - 1);
      expect([path, await told(path)]).toEqual([path, first]);
      vi.advanceTimersByTime(1);
      expect([path, await told(path)]).toEqual([path, first + 1]);
    }
    // A new list of approved deposits has to be seen at once, and each payment has its own terms.
    for (const [path, body] of [[LEAVES], [LABELS[0]!], [LABELS[1]!], [QUOTE, WISH], [RELAY, paid]] as const) {
      const first = await told(path, body);
      expect([path, await told(path, body)]).toEqual([path, first + 1]);
    }
  });

  it("does not ask on and on while 0xbow refuses, and asks again after five seconds", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    for (const path of [SNAPSHOT, DETAILS]) {
      heard = [];
      reply = (res) => void res.writeHead(500).end("{}");
      for (let i = 0; i < 20; i++) expect((await ask(path, own)).status).toBe(500);
      expect([path, heard.length]).toEqual([path, 1]);
      vi.advanceTimersByTime(5_000);
      reply = (res) => void res.end("{}");
      expect((await ask(path, own)).status).toBe(200);
    }
  });

  /** A page of the index. */
  const page = (o: object = {}) => JSON.stringify({ chainId: "56", snapshotBlockNumber: "141000000", generatedAt: "2026-12-24T08:00:00.000Z", notes: [{ hint: "0x5" }], hasMore: false, ...o });

  it("tells a page that has the newest lists so without sending them, and which block they reach by now", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    reply = (res) => void res.end(page());
    const first = await ask(SNAPSHOT, own);
    const tag = first.headers.etag!;
    expect([first.status, tag, first.headers["x-snapshot-block"]]).toEqual([200, expect.stringMatching(/^W\/"[0-9a-f]{32}"$/), "141000000"]);
    // Another block and another time, and nothing new on the lists.
    vi.advanceTimersByTime(5_000);
    const later = page({ snapshotBlockNumber: "141000011", generatedAt: "2026-12-24T08:00:05.000Z" });
    reply = (res) => void res.end(later);
    for (const known of [tag, tag.slice(2), `"older", ${tag}`]) {
      const same = await ask(SNAPSHOT, { ...own, "if-none-match": known });
      expect([same.status, same.body.length, same.headers.etag, same.headers["x-snapshot-block"]]).toEqual([304, 0, tag, "141000011"]);
    }
    const whole = await ask(SNAPSHOT, own);
    expect([whole.status, whole.headers.etag, whole.body.toString()]).toEqual([200, tag, later]);
    // One more note, or another one in its place: then the list is no longer than before.
    for (const notes of [[{ hint: "0x5" }, { hint: "0x6" }], [{ hint: "0x7" }]]) {
      vi.advanceTimersByTime(5_000);
      reply = (res) => void res.end(page({ snapshotBlockNumber: "141000022", notes }));
      const changed = await ask(SNAPSHOT, { ...own, "if-none-match": tag });
      expect([changed.status, JSON.parse(changed.body.toString() || "{}").notes, changed.headers.etag === tag]).toEqual([200, notes, false]);
    }
  });

  it("does so for every list of the index, and for nothing else", async () => {
    const paid = await payment();
    reply = (res) => void res.end('{"leaves":["5"]}');
    for (const path of [LEAVES, ...LABELS]) {
      const { headers } = await ask(path, own);
      const same = await ask(path, { ...own, "if-none-match": headers.etag! });
      expect([path, same.status, same.body.length, same.headers["x-snapshot-block"]]).toEqual([path, 304, 0, undefined]);
    }
    for (const [path, body] of [[DETAILS], [QUOTE, WISH], [RELAY, paid]] as const) expect((await ask(path, own, body ? "POST" : "GET", body)).headers.etag).toBeUndefined();
    // What is no list gets no tag either. Whoever kept it would never ask again.
    reply = (res) => void res.writeHead(500).end('{"leaves":["5"]}');
    expect((await ask(LEAVES, own)).headers.etag).toBeUndefined();
    for (const odd of ["<html>", "null", ""]) {
      reply = (res) => void res.end(odd);
      expect([odd, (await ask(LEAVES, own)).status]).toEqual([odd, 502]);
    }
    // Only a number is handed on as one.
    reply = (res) => void res.end(page({ snapshotBlockNumber: "a block" }));
    const strange = await ask(SNAPSHOT, own);
    expect([strange.status, strange.headers["x-snapshot-block"]]).toEqual([200, undefined]);
  });

  it("sends a long answer compressed to whoever takes that", async () => {
    const long = page({ notes: Array.from({ length: 500 }, (_, i) => ({ hint: `0x${i}` })) });
    reply = (res) => void res.end(long);
    for (const path of [SNAPSHOT, LEAVES, DETAILS]) {
      const packed = await ask(path, { ...own, "accept-encoding": "gzip, deflate, br, zstd" });
      expect([path, packed.headers["content-encoding"], gunzipSync(packed.body).toString() === long, packed.body.length < long.length / 3]).toEqual([path, "gzip", true, true]);
      for (const other of ["br", "gzip;q=0", "identity"]) {
        const plain = await ask(path, { ...own, "accept-encoding": other });
        expect([path, other, plain.headers["content-encoding"], plain.body.toString() === long]).toEqual([path, other, undefined, true]);
      }
    }
    // A short one would get longer.
    reply = (res) => void res.end("{}");
    expect((await ask(LABELS[0]!, { ...own, "accept-encoding": "gzip" })).headers["content-encoding"]).toBeUndefined();
  });

  /** Somebody at another address. Only Render's own edge can say that. */
  const from = (ip: string) => ({ ...own, "cf-connecting-ip": ip });
  const quote = (ip: string) => ask(QUOTE, from(ip), "POST", WISH);

  it("tells the front page how many wallets have put USDT in, and sends it none of the lists", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const deposits = [[PP_USDT, "0xAb"], [PP_USDT.toLowerCase(), "0xab"], [PP_USDT, "0x6"], [USDT, "0x7"]].map(([asset, depositAddress]) => ({ asset, depositAddress }));
    reply = (res) => void res.end(page({ deposits }));
    const people = async () => {
      const { status, body } = await ask("/api/people", own);
      return [status, body.toString()];
    };
    for (let i = 0; i < 20; i++) expect(await people()).toEqual([200, '{"people":2}']);
    expect(heard).toHaveLength(1);
    // Whoever wants the lists still gets them.
    expect(JSON.parse((await ask(SNAPSHOT, own)).body.toString()).deposits).toHaveLength(4);
    vi.advanceTimersByTime(600_000);
    reply = (res) => void res.writeHead(500).end('{"error":"down"}');
    expect((await people())[0]).toBe(502);
  });

  it("stays below what the relayer allows one address, however many people ask", async () => {
    vi.stubEnv("RENDER", "true");
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const [offers, details]: [number[], number[]] = [[], []];
    // As long as the details fail, everybody asks for them again.
    reply = (res, path) => (path.includes("quote") ? (offers.push(Date.now()), res.writeHead(201).end("{}")) : (details.push(Date.now()), res.writeHead(500).end("{}"))) as unknown as void;
    // One asks twice early and the crowd comes late, so that three of our half minutes fall into one of the relayer's minutes.
    for (let s = 0; s < 150; s++) {
      const n = s === 0 ? 2 : s < 26 ? 0 : 4;
      for (let i = 0; i < n; i++) await Promise.all([quote(`10.0.${s}.${s && i}`), ask(DETAILS, from(`10.1.${s}.${i}`))]);
      vi.advanceTimersByTime(1_000);
    }
    const most = (l: number[]) => Math.max(...l.map((t) => l.filter((x) => x >= t && x < t + 60_000).length));
    // It allows 40 and 60.
    expect([most(offers), most(details)]).toEqual([34, 12]);
  });

  it("does not count who gets an answer that is there already", async () => {
    vi.stubEnv("RENDER", "true");
    for (const path of [DETAILS, SNAPSHOT]) {
      heard = [];
      for (let i = 0; i < 100; i++) expect((await ask(path, from(`10.0.${i}.1`))).status).toBe(200);
      expect(heard).toHaveLength(1);
    }
  });

  it("has an offer and the lists for whoever comes, however much a few strangers ask for, and says when to come back", async () => {
    vi.stubEnv("RENDER", "true");
    vi.useFakeTimers({ toFake: ["Date"] });
    // Three of them take every offer they can get, for twenty minutes. Somebody new comes in each half minute.
    const came: number[] = [];
    for (let i = 0; i < 40; i++) {
      for (let j = 0; j < 12; j++) await quote(`10.0.0.${j % 3}`);
      came.push((await quote(`10.0.1.${i}`)).status);
      vi.advanceTimersByTime(30_000);
    }
    expect(came).toEqual(Array(40).fill(200));
    for (let i = 0; i < 1500; i++) await ask(LEAVES, from(`10.0.0.${i % 5}`));
    expect((await ask(LEAVES, from("10.0.0.9"))).status).toBe(200);
    const passes = async (n: number, one: () => ReturnType<typeof ask>) => {
      const all: Awaited<ReturnType<typeof ask>>[] = [];
      for (let i = 0; i < n; i++) all.push(await one());
      const no = all.filter((r) => r.status !== 200);
      for (const r of no) expect([r.status, JSON.parse(r.body.toString()), Number(r.headers["retry-after"]) > 0, Number(r.headers["retry-after"]) <= 60]).toEqual([429, { error: "Too many requests. Wait a minute." }, true, true]);
      return all.length - no.length;
    };
    expect(await passes(15, () => quote("10.0.0.8"))).toBe(7);
    expect(await passes(320, () => ask(LEAVES, from("10.0.0.8")))).toBe(300);
    // Out of the pool in public goes without any of this.
    expect((await ask("/api/rpc", from("10.0.0.8"), "POST", JSON.stringify(call("eth_chainId")))).status).toBe(200);
    vi.advanceTimersByTime(60_000);
    expect(await passes(1, () => quote("10.0.0.8"))).toBe(1);
    expect(await passes(1, () => ask(LEAVES, from("10.0.0.8")))).toBe(1);
  });

  it("counts what it really sends of the lists, and has something left for whoever comes when others have used up the rest", async () => {
    vi.stubEnv("RENDER", "true");
    vi.useFakeTimers({ toFake: ["Date"] });
    // An open wallet needs about a quarter of this for all lists together.
    const long = `{"leaves":"${"x".repeat(1_900_000)}"}`;
    reply = (res) => void res.end(long);
    const got = (ip: string, more: Record<string, string> = {}) => ask(SNAPSHOT, { ...from(ip), ...more });
    const { etag } = (await got("10.0.0.1")).headers;
    // Whoever hangs up before the answer comes is sent nothing.
    const held: ServerResponse[] = [];
    reply = (res) => void held.push(res);
    await wait(5_000);
    const gone = Array.from({ length: 20 }, () => request(`${url}${SNAPSHOT}`, { agent: false, headers: from("10.0.0.2") }).on("error", () => {}));
    for (const req of gone) req.end();
    await expect.poll(() => held.length).toBe(1);
    await wait(100);
    for (const req of gone) req.destroy();
    await wait(100);
    held[0]!.end(long);
    expect((await got("10.0.0.2")).status).toBe(200);
    // 2 MB of its own each hour, and 10 MB of what is there for all in six, are the most that one visitor gets.
    for (let i = 0; i < 5; i++) expect([i, (await got("10.0.0.1")).status]).toEqual([i, 200]);
    vi.advanceTimersByTime(600_000);
    const no = await got("10.0.0.1");
    expect([no.status, JSON.parse(no.body.toString()).error, no.headers["retry-after"]]).toEqual([429, "The pool's lists were read too often from your network. Try again in 50 minutes. Until then your money can still leave the pool in public, for everyone to see.", "3000"]);
    expect((await got("10.0.0.1", { "if-none-match": etag! })).status).toBe(304);
    expect((await ask("/api/rpc", from("10.0.0.1"), "POST", JSON.stringify(call("eth_chainId")))).status).toBe(200);
    // Three others take as much, and a fourth the rest of the 40 MB for all.
    const times: number[] = [];
    for (let i = 10; i < 20; i++) {
      times.push(0);
      while ((await got(`10.0.0.${i}`)).status === 200) times.push(times.pop()! + 1);
    }
    expect(times).toEqual([6, 6, 6, 2, 1, 1, 1, 1, 1, 1]);
    vi.advanceTimersByTime(3_000_000);
    expect((await got("10.0.0.1")).status).toBe(200);
    // Somebody who reads all day long. These 24 hours reach into five of the six-hour windows.
    let day = 0;
    for (let hour = 0; hour < 24; hour++) {
      while ((await got("10.0.0.99")).status === 200) day++;
      vi.advanceTimersByTime(3_600_000);
    }
    expect(day).toBe(24 * 1 + 5 * 5);
  });

  it("has enough of the lists for an open wallet also when they are ten times as long, and still an end", async () => {
    vi.stubEnv("RENDER", "true");
    vi.useFakeTimers({ toFake: ["Date"] });
    const zip = { "accept-encoding": "gzip" };
    // Digits that are random take half of their length when they are compressed.
    const three = () => new Map([LEAVES, ...LABELS].map((path) => [path.slice(8), JSON.stringify({ leaves: randomBytes(1_500_000).toString("hex") })]));
    let lists = three();
    reply = (res, path) => void res.end(lists.get(path.split("?")[0]!.slice(6)));
    // They change every half hour.
    for (let i = 0; i < 16; i++, vi.advanceTimersByTime(1_800_000), lists = three()) for (const path of [LEAVES, ...LABELS]) expect([i, path, (await ask(path, { ...from("10.0.0.1"), ...zip })).status]).toEqual([i, path, 200]);
    let most = 0;
    while (most < 100 && (await ask(LEAVES, { ...from("10.0.0.2"), ...zip })).status === 200) most++;
    expect(most).toBeLessThan(50);
  }, 30_000);

  it("keeps one copy of a long list, however many people read it and however slowly", async () => {
    vi.stubEnv("RENDER", "true");
    const long = JSON.stringify({ leaves: "x".repeat(1_900_000) });
    reply = (res) => void res.end(long);
    expect((await ask(SNAPSHOT, from("10.0.0.1"))).status).toBe(200);
    const before = process.memoryUsage().arrayBuffers;
    const slow: IncomingMessage[] = [];
    for (let i = 0; i < 40; i++) request(`${url}${SNAPSHOT}`, { headers: from(`10.0.1.${i}`) }, (res) => void slow.push(res.pause())).end();
    await expect.poll(() => slow.length).toBe(40);
    expect(slow.filter((res) => res.statusCode === 200)).toHaveLength(40);
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(20_000_000);
    for (const res of slow) res.destroy();
  });

  it("is there in the same way when somebody runs the page on their own computer", async () => {
    const { default: config } = await import("../vite.config.ts");
    const { configureServer, configurePreviewServer } = config.plugins!.flat().find((p) => (p as Plugin).name === "api") as { [k in "configureServer" | "configurePreviewServer"]: (s: object) => void };
    for (const start of [configureServer, configurePreviewServer]) {
      let use!: (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
      start({ middlewares: { use: (f: typeof use) => void (use = f) } });
      const local = createServer((req, res) => use(req, res, () => void res.end("a page")));
      await listen(local);
      url = at(local);
      heard = [];
      const { status, headers } = await ask(`${LEAVES}?x=1`, own);
      expect([status, heard.map((h) => h.url)]).toEqual([200, [`/index/association-set/leaves?chainId=56&entrypoint=${POOL.entrypoint}`]]);
      expect((await ask(LEAVES, { ...own, "if-none-match": headers.etag! })).status).toBe(304);
      const paid = await payment();
      expect((await ask(RELAY, own, "POST", paid)).status).toBe(200);
      expect(heard.at(-1)!.body).toBe(paid);
      expect((await ask("/api/rpc", own, "POST", JSON.stringify(call("eth_chainId")))).status).toBe(200);
      expect((await ask("/api/asp/labels/5/status", own)).status).toBe(404);
      for (const path of ["/", "//", "/src/main.tsx?t=1"]) expect((await ask(path)).body.toString()).toBe("a page");
      local.close();
    }
  });
});
