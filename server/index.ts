/**
 * The production server: the built page, the proof files and the endpoints
 * under /api. No framework, nothing stored, no request logged by this code.
 * `npm run build && npm start`
 */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, readdir, stat } from "node:fs/promises";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, relative } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { Limiter, visitor } from "./limit.ts";
import * as links from "./links.ts";
import * as payouts from "./payouts.ts";
import { NAME } from "../src/name.ts";
import { PATHS } from "./pool.ts";
import * as rpc from "./rpc.ts";
import { HEADERS } from "./headers.ts";

type Run = (r: Request) => Promise<Response>;
const API = new Map<string, Record<string, Run>>([
  ["/api/rpc", { POST: rpc.POST }],
  ["/api/links", { POST: links.POST }],
  ["/api/payouts", { POST: payouts.POST }],
  ...PATHS,
]);
const MAX_BODY = 200_000;
const OURS = `Only ${NAME}'s own page can use this.`;
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml",
  ".json": "application/json", ".woff2": "font/woff2", ".png": "image/png", ".wasm": "application/wasm", ".txt": "text/plain; charset=utf-8", ".mp4": "video/mp4", ".webm": "video/webm", ".webp": "image/webp",
};
/** Already compressed. */
const PACKED = new Set([".woff2", ".png", ".webp", ".mp4", ".webm"]);

const requests = new Limiter(1200, 60_000);
/** The requests that are still coming in, and whose they are. What has come of each lies in memory until it is whole. */
const coming = new Map<IncomingMessage, string>();
const MAX_COMING = 400;
const MAX_COMING_EACH = 16;
/** The proof files are 118 MB, and traffic is paid for. */
const DAY = 24 * 3_600_000;
const proofBytes = new Limiter(1_000_000_000, DAY);
const allProofBytes = new Limiter(10_000_000_000, DAY);
/** The way out of the pool has traffic of its own, so other downloads cannot use it up. */
const wayOutBytes = new Limiter(5_000_000_000, DAY);
const filmBytes = new Limiter(300_000_000, DAY);
const allFilmBytes = new Limiter(3_000_000_000, DAY);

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
    files.set(`/${relative(root, at)}`, { at, size: (await stat(at)).size, etag: hash.digest("hex").slice(0, 32), type: TYPES[extname(at)] ?? "application/octet-stream" });
  }
  return files;
}

/** Compressed copies nearly halve the proof files. Until one is ready, the plain file is served. */
async function compress(files: Map<string, File>) {
  const dir = await mkdtemp(join(tmpdir(), "page-"));
  for (const f of files.values()) {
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

const takesGzip = (req: IncomingMessage) => /\bgzip\b(?!\s*;\s*q=0(\.0*)?\s*(,|$))/.test(String(req.headers["accept-encoding"] ?? ""));

function say(res: ServerResponse, status: number, error: string, more: Record<string, string | number> = {}) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...more }).end(JSON.stringify({ error }));
}

/** Answers whatever is asked under /api/. */
export async function api(path: string, req: IncomingMessage, res: ServerResponse) {
  const methods = API.get(path);
  if (!methods) return say(res, 404, "There is nothing at this address.");
  const run = methods[req.method ?? ""];
  if (!run) return say(res, 405, "This address does not take that method.", { allow: Object.keys(methods).join(", ") });
  if (!fromOurPage(req)) return say(res, 403, OURS, { connection: "close" });
  const who = whois(req);
  if (!requests.take(who)) return say(res, 429, "Too many requests. Wait a minute.", { "retry-after": requests.wait, connection: "close" });
  if ([...coming.values()].filter((w) => w === who).length >= MAX_COMING_EACH) return say(res, 429, "Too many requests at once.", { "retry-after": 1, connection: "close" });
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
  await pipeline(Readable.fromWeb(r.body as Parameters<typeof Readable.fromWeb>[0]), res);
}

async function file(files: Map<string, File>, path: string, req: IncomingMessage, res: ServerResponse) {
  if (req.method !== "GET" && req.method !== "HEAD") return say(res, 405, "This address does not take that method.", { allow: "GET, HEAD" });
  const f = files.get(path === "/" ? "/index.html" : path);
  if (!f) return void res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }).end(`There is no page here. ${NAME} lives at the front page: /`);
  const packed = takesGzip(req) ? f.gzip : undefined;
  // Names under /assets carry a hash of the content, and the page asks for a proof file with its own. The rest is checked each time, which costs no download when it is unchanged.
  const named = path.startsWith("/assets/") || req.url!.split("?v=")[1]?.startsWith(f.etag);
  const keep = named ? "public, max-age=31536000, immutable" : "no-cache";
  const head = { etag: `"${f.etag}${packed ? "-gz" : ""}"`, "cache-control": keep, "content-type": f.type, vary: "accept-encoding" };
  // The edge may turn our tag into a weak one or unpack the file, so the content's own hash decides.
  if (req.headers["if-none-match"]?.includes(f.etag)) return void res.writeHead(304, head).end();
  const { at, size } = packed ?? f;
  if (f.type.startsWith("video/")) return film(f, head, req, res);
  let meter: Transform | null = null;
  if (req.method === "GET" && path.startsWith("/circuits/")) {
    const total = path.startsWith("/circuits/ragequit/") ? wayOutBytes : allProofBytes;
    const who = whois(req);
    const site = req.headers["sec-fetch-site"];
    if (site !== undefined && site !== "same-origin") return say(res, 403, OURS);
    if (!proofBytes.room(who, size)) return say(res, 429, "Your network has downloaded the proof files too often today. Try again tomorrow.", { "retry-after": proofBytes.wait });
    if (!total.room("all", size)) return say(res, 503, "The proof files were downloaded too often today. Try again tomorrow.", { "retry-after": total.wait });
    // Counts what is really sent, so asking and hanging up costs others nothing.
    meter = new Transform({
      transform(part: Buffer, _, next) {
        const ok = proofBytes.take(who, part.length) && total.take("all", part.length);
        next(ok ? null : new Error("limit"), part);
      },
    });
  }
  res.writeHead(200, { ...head, "content-length": size, ...(packed ? { "content-encoding": "gzip" } : {}) });
  if (req.method === "HEAD") return void res.end();
  // Closes the file too when the visitor leaves halfway.
  await (meter ? pipeline(createReadStream(at), meter, res) : pipeline(createReadStream(at), res));
}

/** Players ask for a film piece by piece, and Safari shows nothing without that. */
async function film({ at, size }: File, head: Record<string, string>, req: IncomingMessage, res: ServerResponse) {
  const asked = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
  const from = asked ? Number(asked[1]) : 0;
  const to = asked?.[2] ? Math.min(Number(asked[2]), size - 1) : size - 1;
  if (from > to) return void res.writeHead(416, { "content-range": `bytes */${size}` }).end();
  const who = whois(req);
  if (!filmBytes.room(who, to - from + 1) || !allFilmBytes.room("all", to - from + 1)) return say(res, 429, "The film was watched too often today. It is also on GitHub.", { "retry-after": allFilmBytes.wait });
  res.writeHead(asked ? 206 : 200, { ...head, "accept-ranges": "bytes", "content-length": to - from + 1, ...(asked && { "content-range": `bytes ${from}-${to}/${size}` }) });
  if (req.method === "HEAD") return void res.end();
  const meter = new Transform({ transform: (part: Buffer, _, next) => next(filmBytes.take(who, part.length) && allFilmBytes.take("all", part.length) ? null : new Error("limit"), part) });
  await pipeline(createReadStream(at, { start: from, end: to }), meter, res);
}

export async function app(root: string) {
  const files = await listFiles(root);
  const server = createServer({ requestTimeout: 30_000 }, async (req, res) => {
    for (const [k, v] of Object.entries(HEADERS)) res.setHeader(k, v);
    try {
      const path = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
      if (path === "/healthz") return void res.end("ok");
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
  return { server, compressed: compress(files) };
}

if (process.argv[1] === import.meta.filename) {
  const { server, compressed } = await app(join(import.meta.dirname, "../dist"));
  compressed.catch((e: Error) => console.error(`No compressed copies: ${e.name}`));
  server.listen(Number(process.env.PORT ?? 3000), "0.0.0.0", () => console.log(`${NAME} is up`));
}
