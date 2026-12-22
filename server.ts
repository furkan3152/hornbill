/**
 * The production server: the built page, the proof files and the two endpoints
 * under /api. No framework, nothing stored, no request logged.
 * `npm run build && npm start`
 */
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { POST as courier } from "./api/courier.ts";
import { POST as rpc } from "./api/rpc.ts";
import { HEADERS } from "./headers.ts";

const ROOT = join(import.meta.dirname, "dist");
const API: Record<string, (r: Request) => Promise<Response>> = { "/api/rpc": rpc, "/api/courier": courier };
const MAX_BODY = 200_000;
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml",
  ".json": "application/json", ".woff2": "font/woff2", ".png": "image/png", ".wasm": "application/wasm", ".txt": "text/plain; charset=utf-8",
};

/** The node behind /api/rpc is paid for: this app's own pages only, and a ceiling per visitor. */
const PER_MINUTE = 600;
let minute = 0;
const calls = new Map<string, number>();
function welcome(req: IncomingMessage, who: string) {
  const site = req.headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin") return 403;
  const now = Math.floor(Date.now() / 60_000);
  if (now !== minute) {
    minute = now;
    calls.clear();
  }
  const n = (calls.get(who) ?? 0) + 1;
  calls.set(who, n);
  return n > PER_MINUTE ? 429 : null;
}

async function api(run: (r: Request) => Promise<Response>, req: IncomingMessage, res: ServerResponse) {
  if (req.method !== "POST") return void res.writeHead(405).end();
  // Set by the host's own edge, so a client cannot choose it.
  const ip = req.headers["cf-connecting-ip"];
  const who = typeof ip === "string" ? ip : (req.socket.remoteAddress ?? "");
  const no = welcome(req, who);
  if (no) return void res.writeHead(no, { connection: "close" }).end();
  const parts: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) return void res.writeHead(413, { connection: "close" }).end();
    parts.push(c as Buffer);
  }
  const r = await run(new Request("http://localhost/", { method: "POST", body: Buffer.concat(parts), headers: { "x-client-ip": who } }));
  res.writeHead(r.status, { "content-type": "application/json", "cache-control": "no-store" }).end(await r.text());
}

async function file(path: string, req: IncomingMessage, res: ServerResponse) {
  if (req.method !== "GET" && req.method !== "HEAD") return void res.writeHead(405).end();
  const at = join(ROOT, normalize(path === "/" ? "/index.html" : path));
  const s = at.startsWith(`${ROOT}/`) ? await stat(at).catch(() => null) : null;
  if (!s?.isFile()) return void res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
  const etag = `"${s.size.toString(36)}-${Math.round(s.mtimeMs).toString(36)}"`;
  // Names under /assets carry a hash of the content.
  const keep = path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : path.startsWith("/circuits/") ? "public, max-age=2592000" : "no-cache";
  const head = { etag, "cache-control": keep, "content-type": TYPES[extname(at)] ?? "application/octet-stream" };
  if (req.headers["if-none-match"]?.includes(etag)) return void res.writeHead(304, head).end();
  res.writeHead(200, { ...head, "content-length": s.size });
  if (req.method === "HEAD") return void res.end();
  createReadStream(at).on("error", () => res.destroy()).pipe(res);
}

createServer(async (req, res) => {
  for (const [k, v] of Object.entries(HEADERS)) res.setHeader(k, v);
  try {
    const path = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
    if (path === "/healthz") return void res.end("ok");
    const run = API[path];
    await (run ? api(run, req, res) : file(path, req, res));
  } catch (e) {
    console.error((e as Error).name);
    if (!res.headersSent) res.writeHead(400);
    res.end();
  }
}).listen(Number(process.env.PORT ?? 3000), "0.0.0.0", () => console.log("Hornbill is up"));
