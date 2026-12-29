/**
 * The way to the test network: a copy of BNB Chain with test money, which runs
 * in a program of its own (copy/run.ts). It starts when the first visitor asks
 * for it. Each copy has a number of its own that stands in every address under
 * /api/test/, so a page never takes a new copy for the one it knew.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { request } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";

interface Copy {
  id: string;
  port: number;
  /** The chain is a program of its own, which must not outlive the copy. */
  chain: number;
}
/** Its proofs are made in the browser, so all this does is keep lists. */
const ROOM = ["--max-old-space-size=160"];
/** A slow host needs about half a minute. */
const START_MS = 120_000;
/** So long nothing new is tried after a start that went wrong. */
const REST_MS = 30_000;
const PATIENCE_MS = 90_000;
/** What the page may ask of it. Which method and what in detail, the copy checks itself, with the code of the real side. */
const PATH = /^\/api\/test\/([0-9a-f]{12})\/((?:rpc|node|gift|approve|links|payouts|asp\/[\w/-]+|relayer\/[\w/-]+))$/;

const fail = (status: number, error: string) => Response.json({ error }, { status });
const NOT_NOW = "The test network does not start right now. Try again in a minute.";

export function testNet(program = join(import.meta.dirname, "copy/run.ts")) {
  let copy: Promise<Copy> | null = null;
  let child: ChildProcess | null = null;
  let failedAt = -Infinity;

  const begin = () =>
    (copy ??= new Promise<Copy>((done, no) => {
      const mine = spawn(process.execPath, [...ROOM, program], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
      child = mine;
      const late = setTimeout(() => mine.kill(), START_MS);
      let up: Copy | null = null;
      mine.once("message", (said) => (clearTimeout(late), done((up = said as Copy))));
      mine.once("error", () => {});
      mine.once("close", () => {
        clearTimeout(late);
        copy = child = null;
        if (up) {
          try {
            process.kill(up.chain);
          } catch {
            // It is gone already.
          }
          return;
        }
        failedAt = Date.now();
        no(new Error("the copy did not start"));
      });
    }));

  /** Which copy there is. The first question starts one. */
  async function which(): Promise<Response> {
    if (!copy && Date.now() - failedAt < REST_MS) return fail(503, NOT_NOW);
    return begin().then(({ id }) => Response.json({ id }), () => fail(503, NOT_NOW));
  }

  async function pass(req: Request): Promise<Response> {
    const { pathname, search } = new URL(req.url);
    const [, id, what] = PATH.exec(pathname) ?? [];
    if (!what) return fail(404, "There is nothing at this address.");
    const at = await (copy ?? Promise.resolve(null)).catch(() => null);
    if (at?.id !== id) return fail(410, "The test network was set up anew. Load this page again.");
    const body = req.method === "POST" ? Buffer.from(await req.arrayBuffer()) : undefined;
    const headers = { "cf-connecting-ip": req.headers.get("x-client-ip") ?? "", "sec-fetch-site": "same-origin", "accept-encoding": req.headers.get("accept-encoding") ?? "identity", ...(req.headers.get("if-none-match") && { "if-none-match": req.headers.get("if-none-match")! }), ...(body && { "content-length": body.length }) };
    return new Promise((done) => {
      const out = request({ host: "127.0.0.1", port: at!.port, path: `/api/${what}${search}`, method: req.method, headers, signal: AbortSignal.any([req.signal, AbortSignal.timeout(PATIENCE_MS)]) }, (res) => {
        const status = res.statusCode ?? 502;
        const kept = Object.fromEntries(["content-encoding", "etag", "retry-after", "x-snapshot-block"].flatMap((h) => (res.headers[h] ? [[h, String(res.headers[h])]] : [])));
        const none = status === 304 || status === 204;
        if (none) res.resume();
        done(new Response(none ? null : (Readable.toWeb(res) as ReadableStream), { status, headers: kept }));
      });
      out.on("error", () => done(fail(502, "The test network did not answer. Try again in a minute.")));
      out.end(body);
    });
  }

  return { which, pass, stop: () => void child?.kill() };
}
