/**
 * The production server: the built page, the proof files and the endpoints
 * under /api. No framework, nothing stored, no request logged by this code
 * except what somebody writes to us on purpose: see feedback.ts.
 * `npm run build && npm start`, and at Render `node server/index.ts`: see render.yaml
 */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, relative, sep } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import * as feedback from "./feedback.ts";
import { Limiter, visitor } from "./limit.ts";
import * as links from "./links.ts";
import * as payouts from "./payouts.ts";
import { NAME } from "../src/name.ts";
import { PATHS } from "./pool.ts";
import * as rpc from "./rpc.ts";
import { HEADERS } from "./headers.ts";
import { testNet } from "./test-net.ts";
import { type Share, answers, sent, shareOf, tooOften, usedUp } from "./traffic.ts";

type Run = (r: Request) => Promise<Response>;
const API = new Map<string, Record<string, Run>>([
  ["/api/rpc", { POST: rpc.POST }],
  ["/api/feedback", { POST: feedback.POST }],
  ["/api/links", { POST: links.POST }],
  ["/api/payouts", { POST: payouts.POST }],
  ...PATHS,
]);
/** A copy of BNB Chain to try everything on. It has the same addresses once more, behind /api/test/ and its number. */
const test = testNet();
API.set("/api/test", { GET: test.which });
const TEST = { GET: test.pass, POST: test.pass };
/** These have limits of their own for what they send. */
const LIMITED = new Set(PATHS.map(([path]) => path));
const MAX_BODY = 200_000;
const OURS = `Only ${NAME}'s own page can use this.`;
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml",
  ".json": "application/json", ".woff2": "font/woff2", ".png": "image/png", ".wasm": "application/wasm", ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8", ".mp4": "video/mp4", ".webm": "video/webm", ".webp": "image/webp",
};
/** Already compressed. */
const PACKED = new Set([".woff2", ".png", ".webp", ".mp4", ".webm"]);

const requests = new Limiter(1200, 60_000);
/** The same for files. One visit loads some dozens, and many people can share one address. */
const loads = new Limiter(1200, 60_000);
/** The requests that are still coming in, and whose they are. What has come of each lies in memory until it is whole. */
const coming = new Map<IncomingMessage, string>();
const MAX_COMING = 400;
const MAX_COMING_EACH = 16;

interface File {
  at: string;
  size: number;
  etag: string;
  type: string;
  gzip?: { at: string; size: number };
}

/** Everything that can be served, by path. A request can only pick from this list. */
async function listFiles(root: string): Promise<Map<string, File>> {
  const files = new Map<string, File>();
  for (const e of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const at = join(e.parentPath, e.name);
    const hash = createHash("sha256");
    await pipeline(createReadStream(at), hash);
    files.set(`/${relative(root, at).replaceAll(sep, "/")}`, { at, size: (await stat(at)).size, etag: hash.digest("hex").slice(0, 32), type: TYPES[extname(at)] ?? "application/octet-stream" });
  }
  return files;
}

/** Compressed copies nearly halve the proof files. Until one is ready, the plain file is served. */
async function compress(files: Map<string, File>, dir: string) {
  const proof = (path: string) => Number(path.startsWith("/circuits/"));
  // Whoever wakes this server is waiting for the page. The proof files are much longer, and nobody needs them before it.
  for (const [, f] of [...files].sort(([p, a], [q, b]) => proof(p) - proof(q) || a.size - b.size)) {
    if (PACKED.has(extname(f.at)) || f.size < 1000) continue;
    const at = join(dir, f.etag);
    await pipeline(createReadStream(f.at), createGzip(), createWriteStream(at));
    f.gzip = { at, size: (await stat(at)).size };
  }
}

/** Only Render's own edge sets this header. Anywhere else a visitor could write it. */
function whois(req: IncomingMessage): string {
  const ip = process.env.RENDER ? req.headers["cf-connecting-ip"] : undefined;
  return visitor(typeof ip === "string" ? ip : (req.socket.remoteAddress ?? ""));
}

/** The node serves this app's own pages. This stops other sites, and only slows a script down. */
function fromOurPage(req: IncomingMessage): boolean {
  const site = req.headers["sec-fetch-site"];
  if (site !== undefined) return site === "same-origin";
  // Older browsers name the page's origin instead, except on a GET.
  if (req.method === "GET") return true;
  try {
    return new URL(req.headers.origin ?? "").host === req.headers.host;
  } catch {
    return false;
  }
}

/** Counts what is really sent, so asking and hanging up costs others nothing. */
const meter = (from: Share | null, who: string) => new Transform({ transform: (part: Buffer, _, next) => next(sent(from, who, part.length) ? null : new Error("limit"), part) });

const takesGzip = (req: IncomingMessage) => /\bgzip\b(?!\s*;\s*q=0(\.0*)?\s*(,|$))/.test(String(req.headers["accept-encoding"] ?? ""));

/** Without the headers of a page, which are three times as long as all this: whoever is refused can ask again and again. */
function say(res: ServerResponse, status: number, error: string, more: Record<string, string | number> = {}) {
  for (const k of Object.keys(HEADERS)) res.removeHeader(k);
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...more }).end(JSON.stringify({ error }));
}

/** Answers whatever is asked under /api/. */
export async function api(path: string, req: IncomingMessage, res: ServerResponse) {
  const onCopy = path.startsWith("/api/test/");
  const methods = onCopy ? TEST : API.get(path);
  if (!methods) return say(res, 404, "There is nothing at this address.");
  const run = (methods as Record<string, Run>)[req.method ?? ""];
  if (!run) return say(res, 405, "This address does not take that method.", { allow: Object.keys(methods).join(", ") });
  if (!fromOurPage(req)) return say(res, 403, OURS, { connection: "close" });
  const who = whois(req);
  if (!requests.take(who)) return say(res, 429, "Too many requests. Wait a minute.", { "retry-after": requests.wait, connection: "close" });
  if ([...coming.values()].filter((w) => w === who).length >= MAX_COMING_EACH) return say(res, 429, "Too many requests at once.", { "retry-after": 1, connection: "close" });
  const from = onCopy || LIMITED.has(path) ? null : answers;
  // With room for an ordinary answer, so nobody gets half of one again and again.
  const no = from && usedUp(from, who, 100_000);
  // Without a time to come back at: viem would wait that long, and everything else on the page with it.
  if (no) return say(res, no.status, no.error, { connection: "close" });
  // The oldest makes room: an honest one is whole within a moment.
  const [oldest] = coming.keys();
  if (coming.size >= MAX_COMING) coming.delete(oldest!.destroy());
  coming.set(req, who);
  const parts: Buffer[] = [];
  let size = 0;
  try {
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > MAX_BODY) return say(res, 413, "This request is too large.", { connection: "close" });
      parts.push(c as Buffer);
    }
  } finally {
    coming.delete(req);
  }
  const gone = new AbortController();
  res.on("close", () => gone.abort());
  // Nothing else that the browser says about itself goes any further.
  const headers = { "x-client-ip": who, "accept-encoding": takesGzip(req) ? "gzip" : "identity", ...(req.headers["if-none-match"] && { "if-none-match": req.headers["if-none-match"] }) };
  const r = await run(new Request(new URL(req.url!, "http://localhost"), { method: req.method, headers, signal: gone.signal, ...(req.method === "POST" ? { body: Buffer.concat(parts) } : {}) }));
  res.writeHead(r.status, { ...Object.fromEntries(r.headers), "content-type": "application/json", "cache-control": "no-store" });
  if (!r.body) return void res.end();
  await pipeline(Readable.fromWeb(r.body as Parameters<typeof Readable.fromWeb>[0]), meter(from, who), res);
}

async function file(files: Map<string, File>, path: string, req: IncomingMessage, res: ServerResponse) {
  const who = whois(req);
  if (!loads.take(who)) return say(res, 429, "Too many requests. Wait a minute.", { "retry-after": loads.wait, connection: "close" });
  const full = tooOften(who);
  if (full) return say(res, full.status, full.error, { "retry-after": full.wait });
  if (req.method !== "GET" && req.method !== "HEAD") return say(res, 405, "This address does not take that method.", { allow: "GET, HEAD" });
  const f = files.get(path === "/" ? "/index.html" : path);
  if (!f) return void res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }).end(`There is no page here. ${NAME} lives at the front page: /`);
  // Players ask for a film piece by piece, and Safari shows nothing without that. A page asks for the rest of a proof file when its line has broken off.
  const parts = f.type.startsWith("video/") || path.startsWith("/circuits/");
  // Whoever has the beginning of another file gets the whole of this one. The edge may turn our tag into a weak one.
  const same = !req.headers["if-range"] || String(req.headers["if-range"]).replace(/^W\//, "") === `"${f.etag}"`;
  const asked = parts && same ? /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "") : null;
  // Places are counted in the file as it is.
  const packed = takesGzip(req) && !asked ? f.gzip : undefined;
  // Names under /assets carry a hash of the content, and the page asks for a proof file with its own. The rest is checked each time, which costs no download when it is unchanged.
  const named = path.startsWith("/assets/") || req.url!.split("?v=")[1]?.startsWith(f.etag);
  const keep = named ? "public, max-age=31536000, immutable" : "no-cache";
  const head = { etag: `"${f.etag}${packed ? "-gz" : ""}"`, "cache-control": keep, "content-type": f.type, vary: "accept-encoding" };
  // The edge may turn our tag into a weak one or unpack the file, so the content's own hash decides.
  if (req.headers["if-none-match"]?.includes(f.etag)) return void res.writeHead(304, head).end();
  if (path.startsWith("/circuits/") && !["same-origin", undefined].includes(req.headers["sec-fetch-site"] as string)) return say(res, 403, OURS);
  const { at, size } = packed ?? f;
  const start = Number(asked?.[1] ?? 0);
  const end = Math.min(Number(asked?.[2] || size), size - 1);
  const length = end - start + 1;
  if (asked && length < 1) return void res.writeHead(416, { "content-range": `bytes */${size}` }).end();
  const from = shareOf(path, f.type);
  const no = usedUp(from, who, length);
  if (no) return say(res, no.status, no.error, { "retry-after": no.wait });
  res.writeHead(asked ? 206 : 200, { ...head, "content-length": length, ...(parts && !packed && { "accept-ranges": "bytes" }), ...(asked && { "content-range": `bytes ${start}-${end}/${size}` }), ...(packed && { "content-encoding": "gzip" }) });
  if (req.method === "HEAD" || !length) return void res.end();
  // Closes the file too when the visitor leaves halfway.
  await pipeline(createReadStream(at, { start, end }), meter(from, who), res);
}

export async function app(root: string) {
  const files = await listFiles(root);
  // Render's edge keeps its lines for 75 seconds. One that is closed here before that would now and then swallow a payment.
  const server = createServer({ requestTimeout: 30_000, keepAliveTimeout: 120_000 }, async (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
      // The host asks this on and on, so it is never refused. It is shorter than any refusal.
      if (path === "/healthz") return void res.end("ok");
      for (const [k, v] of Object.entries(HEADERS)) res.setHeader(k, v);
      if (path.startsWith("/api/")) return await api(path, req, res);
      await file(files, path, req, res);
    } catch (e) {
      // A visitor who left is no error of ours, nor one who had to make room.
      if (req.socket.destroyed) return;
      if (res.headersSent) return void res.destroy();
      if (e instanceof URIError || (e as { code?: string }).code === "ERR_INVALID_URL") return say(res, 400, "This request could not be read.");
      console.error((e as Error).name);
      say(res, 500, "Something went wrong on the server.");
    }
  });
  // A connection where nothing moves for this long is closed, with its file.
  server.setTimeout(120_000);
  const dir = await mkdtemp(join(tmpdir(), "page-"));
  const compressed = compress(files, dir);
  server.once("close", () => void compressed.catch(() => {}).then(() => rm(dir, { recursive: true, force: true })));
  return { server, compressed };
}

if (process.argv[1] === import.meta.filename) {
  const { server, compressed } = await app(join(import.meta.dirname, "../dist"));
  compressed.catch((e: Error) => console.error(`No compressed copies: ${e.name}`));
  const port = Number(process.env.PORT ?? 3000);
  server.listen(port, "0.0.0.0", () => console.log(`${NAME} is up on http://localhost:${(server.address() as AddressInfo).port}`));
  // Whoever is being answered, maybe about a payment, still gets the answer. Nobody new comes in, and the program ends with the last one.
  const stop = () => {
    server.close();
    test.stop();
    setInterval(() => server.closeIdleConnections(), 200).unref();
    setTimeout(() => server.closeAllConnections(), 20_000).unref();
  };
  // Not once: npm passes on what its whole group has heard already, and a second signal without a listener ends the program at once.
  for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, stop);
}
