/**
 * The site's test network: a copy of BNB Chain in a program of its own, so that
 * nothing that goes wrong here can reach the real side. The page's questions are
 * answered by the same code as there (../index.ts), which in this program asks
 * the copy and the stand-ins. Started by ../test-net.ts. Everything on it is
 * gone when it ends.
 */
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { type Address, encodeFunctionData, erc20Abi, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { USDT } from "../../src/core/config.ts";
import { Limiter } from "../limit.ts";
import { mined, startAnvil } from "./anvil.ts";
import { StandIns } from "./stand-ins.ts";
import { upstream } from "./upstream.ts";

/** One of the largest holders of USDT. On the copy it pays for everybody. */
const WHALE: Address = "0xF977814e90dA44bFA03b6295A0616a897441aceC";
/** What a made-up savings wallet has, in USDT. */
const SAVINGS = "5000";
/** For whoever has this much already, no more test money comes. */
const PLENTY = parseEther("1500");
const HOUR = 3_600_000;
const MAX_BODY = 200_000;

const up = await upstream(0, { most: 60_000 });
// Somewhere that is free right now.
const port = await new Promise<number>((r) => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const { port } = s.address() as AddressInfo;
    s.close(() => r(port));
  });
});
const { client, proc, stop } = await startAnvil(port, ["--host", "127.0.0.1", "--fork-url", up.url, "--no-rate-limit", "--no-storage-caching", "--prune-history", "200"]);
const copy = new StandIns(client, `http://127.0.0.1:${port}`, await client.getBlockNumber());
await client.impersonateAccount({ address: WHALE });
await client.setBalance({ address: WHALE, value: parseEther("1000000") });

const reply = (res: ServerResponse, status: number, said: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(said));
async function read(req: IncomingMessage) {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const c of req) if ((size += (parts.push(c), c.length)) > MAX_BODY) throw new Error("too large");
  return Buffer.concat(parts).toString();
}
/** One after the other: each list of approved deposits has to hold all those before it. */
let line: Promise<unknown> = Promise.resolve();
const inLine = <T>(work: () => Promise<T>): Promise<T> => {
  const mine = line.then(work);
  line = mine.catch(() => {});
  return mine;
};

/** Whom only this program itself asks: the node with full history, the index and the relayer. */
const inner = createServer(async (req, res) => {
  try {
    const body = await read(req);
    const { url = "" } = req;
    if (url === "/node") return reply(res, 200, await copy.chain(body));
    if (url.startsWith("/asp")) return reply(res, 200, await copy.index(url.slice("/asp".length)));
    const path = url.slice("/relayer".length);
    if (!path.endsWith("/withdrawal")) return reply(res, 200, await copy.terms(path, body));
    return reply(res, 200, { txHash: await copy.pay(JSON.parse(body)) });
  } catch (e) {
    reply(res, 500, { error: (e as Error).message.split("\n")[0] });
  }
});
await new Promise<void>((r) => inner.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(inner.address() as AddressInfo).port}`;
// The code of the real side reads these. RENDER: the visitor is named in a header, which here only the site's own server can send.
Object.assign(process.env, { BSC_RPC_URL: `${base}/node`, ASP_URL: `${base}/asp`, RELAYER_URL: `${base}/relayer`, RENDER: "1", BSC_RPC_UNITS: String(10 ** 12) });
const { api } = await import("../index.ts");

const gifts = { each: new Limiter(40, HOUR), all: new Limiter(300, HOUR) };
const nods = { each: new Limiter(30, HOUR), all: new Limiter(600, HOUR) };
const sends = { each: new Limiter(60, HOUR), all: new Limiter(3000, HOUR) };
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const WORD = /^0x[0-9a-fA-F]{64}$/;
const usdt = (to: Address, amount: string) => ({ to: USDT, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, parseEther(amount)] }) });
const ok = async (hash: Promise<`0x${string}`>) => {
  if ((await mined(client, await hash)).status !== "success") throw new Error("a payment of test money failed");
};

/** Two ordinary payments, out of a savings wallet that nobody has used before. */
async function give(to: Address) {
  const has = await client.readContract({ address: USDT, abi: erc20Abi, functionName: "balanceOf", args: [to] });
  if (has >= PLENTY) throw new Error("There is enough test money in this wallet.");
  const savings = privateKeyToAccount(generatePrivateKey());
  await client.setBalance({ address: savings.address, value: parseEther("0.2") });
  // One after the other: two at once would take the same number, and one of them would fail.
  await ok(inLine(() => client.sendTransaction({ account: WHALE, ...usdt(savings.address, SAVINGS) } as never)));
  await ok(client.sendTransaction({ account: savings, ...usdt(to, `${400 + Math.floor(Math.random() * 90)}.${10 + Math.floor(Math.random() * 90)}`) } as never));
  await ok(client.sendTransaction({ account: savings, to, value: parseEther("0.002") } as never));
}

const nodded = new Set<string>();
/** What the page can ask here and nowhere else. */
async function own(what: string, body: string, who: string, res: ServerResponse) {
  const said = JSON.parse(body) as { of?: unknown; method?: unknown; params?: unknown[]; id?: unknown };
  const too = (l: { each: Limiter; all: Limiter }) => (!l.each.take(who) || !l.all.take("all")) && (reply(res, 429, { error: "That was a lot of tests. Try again in an hour." }), true);
  if (what === "gift") {
    if (typeof said.of !== "string" || !ADDRESS.test(said.of)) return reply(res, 400, { error: "Send one address." });
    if (too(gifts)) return;
    await give(said.of as Address);
    return reply(res, 200, { ok: true });
  }
  if (what === "approve") {
    // 0xbow's own screening does not know the copy, so whoever asks is approved.
    const { of } = said;
    if (typeof of !== "string" || !WORD.test(of)) return reply(res, 400, { error: "Send one deposit." });
    if (!nodded.has(of.toLowerCase())) {
      if (too(nods)) return;
      nodded.add(of.toLowerCase());
      await inLine(() => copy.approve(of as `0x${string}`)).catch((e) => (nodded.delete(of.toLowerCase()), Promise.reject(e)));
    }
    return reply(res, 200, { ok: true });
  }
  if (too(sends)) return;
  const [raw] = said.params ?? [];
  if (typeof raw !== "string" || !/^0x[0-9a-fA-F]+$/.test(raw)) return reply(res, 400, { error: "Send one transaction." });
  reply(res, 200, await copy.toAnvil({ jsonrpc: "2.0", id: Number(said.id) || 1, method: "eth_sendRawTransaction", params: [raw] }));
}

const front = createServer(async (req, res) => {
  const path = new URL(req.url ?? "/", "http://localhost").pathname;
  try {
    await wake();
    const what = path.slice("/api/".length);
    if (!["gift", "approve", "node"].includes(what)) return await api(path, req, res);
    if (req.method !== "POST") return reply(res, 405, { error: "This address does not take that method." });
    const body = await read(req);
    // A public node takes signed transactions as well. Everything else passes the same gate as on the real side.
    if (what !== "node" || /"eth_sendRawTransaction"/.test(body)) {
      if (what === "node" && (JSON.parse(body) as { method?: unknown }).method !== "eth_sendRawTransaction") return reply(res, 403, { error: "Only one at a time." });
      return await own(what, body, String(req.headers["cf-connecting-ip"] ?? ""), res);
    }
    await api("/api/rpc", Object.assign(Readable.from([Buffer.from(body)]), { method: "POST", url: "/api/rpc", headers: req.headers, socket: req.socket }) as never, res);
  } catch (e) {
    if (res.headersSent) return void res.destroy();
    reply(res, 500, { error: (e as Error).message.split("\n")[0]!.slice(0, 200) });
  }
});

/** Blocks are only made while somebody is here, for the chain keeps some of each one in memory. A page takes a chain without a new block for a node that has fallen behind. */
const FRESH_S = 45;
let asked = 0;
let waking: Promise<unknown> | null = null;
const wake = () => {
  asked = Date.now();
  return (waking ??= client.getBlock().then((b) => (asked / 1000 - Number(b.timestamp) > FRESH_S ? client.mine({ blocks: 1 }) : undefined)).finally(() => (waking = null)));
};

/** The index reads two blocks behind, and here none comes by itself. */
let last = await client.getBlockNumber();
let quiet = 0;
async function goOn() {
  const head = await client.getBlockNumber({ cacheTime: 0 });
  for (let n = last + 1n; n <= head; n++) if (await client.getBlockTransactionCount({ blockNumber: n })) quiet = 0;
  last = head;
  if (quiet < 3 && ++quiet) last = head + 1n, await client.mine({ blocks: 1 });
}
let going = false;
setInterval(() => going || Date.now() - asked > 60_000 || ((going = true), void goOn().catch(() => {}).finally(() => (going = false))), 3_000);
/** The host has 512 MB for everything. When the copy takes too much of it, a fresh one is better than a site that falls over. */
const MOST_MB = 220;
setInterval(() => void readFile(`/proc/${proc.pid}/status`, "utf8").then((s) => Number(/VmRSS:\s+(\d+)/.exec(s)?.[1]) / 1024 > MOST_MB && (console.log("The test network begins anew: its chain took too much memory."), end()), () => {}), 30_000);
const end = () => (stop(), process.exit(0));
proc.on("exit", () => process.exit(1));
process.on("exit", stop);
process.on("disconnect", end);
process.on("SIGTERM", end);

// Until the live index has read as far as the copy. Without that nobody could see their deposit.
for (let i = 0; !(await copy.complete().catch(() => false)); i++) {
  if (i > 20) throw new Error("the live index does not answer");
  await new Promise((r) => setTimeout(r, 3_000));
}
await new Promise<void>((r) => front.listen(0, "127.0.0.1", r));
process.send?.({ port: (front.address() as AddressInfo).port, id: randomBytes(6).toString("hex"), chain: proc.pid });
