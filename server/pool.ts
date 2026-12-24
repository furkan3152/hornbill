/**
 * Asks the pool's index and its relayer for the page, so that 0xbow, who runs
 * both, sees this server's address and not the visitor's. Only the questions on
 * this list pass, and this server writes them itself. What a refill needs has to
 * look exactly as the page writes it.
 */
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { ASP_URL, CHAIN_ID, POOL, PP_USDT, RELAYER_URL } from "../src/core/config.ts";
import { capped } from "./capped.ts";
import { Limiter } from "./limit.ts";

/** Only the fork tests set these. */
const index = () => process.env.ASP_URL || ASP_URL;
const relayer = () => process.env.RELAYER_URL || RELAYER_URL;
const POOL_HERE = `chainId=${CHAIN_ID}&entrypoint=${POOL.entrypoint}`;
/** A full page of the index has 5,000 rows of each kind, about 14 MB. */
const MAX_ANSWER = 20_000_000;
/** The page itself waits 15 seconds, or 20 for a list. It should hear what went wrong before that. */
const TIMEOUT_MS = 12_000;
/** The relayer answers once the payment stands on the chain. */
const PAYMENT_TIMEOUT_MS = 60_000;

const MINUTE = 60_000;
/** For one visitor, and for all together. */
interface Limits {
  each: Limiter;
  all: Limiter;
}
/**
 * The relayer takes our server for one visitor and allows it 40 offers a minute. Three
 * half minutes of ours can fall into one of its minutes. A third of them is for people
 * who have had none in the last minutes, so a few strangers cannot take them all.
 */
const offers: Limits[] = [
  { each: new Limiter(1, 10 * MINUTE), all: new Limiter(4, MINUTE / 2) },
  { each: new Limiter(6, MINUTE), all: new Limiter(8, MINUTE / 2) },
];
/** While a payment is on its way, one page asks for about 60 lists a minute. */
const reads: Limits[] = [{ each: new Limiter(300, MINUTE), all: new Limiter(Infinity, MINUTE) }];
/** In bytes. All lists together have about 450 KB when they are compressed, and traffic is paid for. An open wallet needs them once, and again when they change, a few times a day. That much is there for everybody, whatever the others use. */
const traffic: Limits[] = [
  { each: new Limiter(2_000_000, 60 * MINUTE), all: new Limiter(Infinity, 60 * MINUTE) },
  { each: new Limiter(10_000_000, 60 * MINUTE), all: new Limiter(40_000_000, 60 * MINUTE) },
];
/** Uses the first that has enough left. */
const take = (from: Limits[], who: string, n = 1) => from.some(({ each, all }) => all.room("all", n) && each.take(who, n) && all.take("all", n));
/** Seconds until one of them has enough. */
const waitFor = (from: Limits[], who: string, n = 1) => Math.min(...from.map(({ each, all }) => Math.max(each.room(who, n) ? 0 : each.wait, all.room("all", n) ? 0 : all.wait)));

const fail = (status: number, error: string, headers?: HeadersInit) => Response.json({ error }, { status, headers });
interface Answer {
  status: number;
  body: Buffer;
  /** Compressed, when that makes it shorter. */
  packed?: Buffer;
  tag?: string;
  /** The block that the index's lists reach. */
  block?: string;
}
interface Question {
  url: string;
  body?: string;
  /** What to say when no answer comes. */
  silent: string;
  /** How long to wait for one. */
  ms?: number;
  /** How long a good one is told to others as well. */
  keep?: number;
  /** What to make of it before it is told. */
  read?: (text: string) => string;
  /** It asks for a list of the index, so the answer gets a tag. */
  list?: boolean;
  limits?: Limits[];
}
/** What is being asked right now, and what was answered a moment ago. The same question goes out once, for everybody who wants to know. */
const answers = new Map<string, Promise<Answer>>();
const SNAPSHOT_MS = 5_000;
const BLOCK = /^\d{1,15}$/;
/** The blocks that lists with more to come have reached. */
const reached = new Set<string | null>();
/**
 * The tag names what the lists hold. The index puts a new block and a new time into
 * every answer, but its lists change only a few times a day. So a page that has them
 * already gets the new block alone.
 */
function tagged(text: string): Pick<Answer, "tag" | "block"> {
  const { snapshotBlockNumber: block, generatedAt: _, ...lists } = JSON.parse(text) as Record<string, unknown>;
  const known = typeof block === "string" && BLOCK.test(block);
  if (known && lists.hasMore === true) reached.add(block);
  return { tag: createHash("sha256").update(JSON.stringify(lists)).digest("hex").slice(0, 32), ...(known && { block }) };
}
/**
 * Goes on when a visitor leaves: others may be waiting for the same answer. When the
 * line breaks it asks up to three times more, as the SDK would, which cannot see that
 * from the page. A payment as well: the pool takes the same one only once.
 */
async function fetched({ url, body, ms = TIMEOUT_MS, read = (text) => text, list }: Question): Promise<Answer> {
  const signal = AbortSignal.timeout(ms);
  for (let tries = 1; ; tries++) {
    try {
      const res = await fetch(url, { redirect: "error", signal, ...(body !== undefined && { method: "POST", headers: { "content-type": "application/json" }, body }) });
      // It may have taken the payment before the line broke, and only had enough of us by now.
      if (tries > 1 && res.status === 429) throw new Error("refused after a broken line");
      const text = read(await capped(res, MAX_ANSWER));
      const plain = Buffer.from(text);
      return { status: res.status, body: plain, ...(plain.length >= 1000 && { packed: await promisify(gzip)(plain) }), ...(list && res.status === 200 && tagged(text)) };
    } catch (e) {
      // Only a broken line has a code.
      if (tries > 3 || !(e as { cause?: { code?: string } }).cause?.code) throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}
function answerTo(q: Question): Promise<Answer> {
  const key = `${q.url} ${q.body ?? ""}`;
  const known = answers.get(key);
  if (known) return known;
  const fresh = fetched(q);
  answers.set(key, fresh);
  const forget = () => void answers.delete(key);
  const keep = (ms?: number) => (ms ? void setTimeout(forget, ms).unref() : forget());
  // A bad one is kept for a moment too: otherwise everybody who waits would make this server ask again.
  const bad = () => keep(q.keep && SNAPSHOT_MS);
  fresh.then(({ status }) => (status === 200 ? keep(q.keep) : bad()), bad);
  return fresh;
}
async function ask(req: Request, q: Question): Promise<Response> {
  const who = req.headers.get("x-client-ip") || "unknown";
  if (q.limits && !take(q.limits, who)) return fail(429, "Too many requests. Wait a minute.", { "retry-after": String(waitFor(q.limits, who)) });
  const said = await answerTo(q).catch(() => null);
  if (!said) return fail(502, q.silent);
  const { status, tag, block } = said;
  // Our server's host may compress an answer or unpack it on the way, so the tag speaks for the content alone.
  const headers = { ...(tag && { etag: `W/"${tag}"` }), ...(block && { "x-snapshot-block": block }) };
  if (tag && req.headers.get("if-none-match")?.includes(tag)) return new Response(null, { status: 304, headers });
  const packed = req.headers.get("accept-encoding") === "gzip" ? said.packed : undefined;
  const body = packed ?? said.body;
  const wait = q.list ? waitFor(traffic, who, body.length) : 0;
  if (wait) return fail(429, `The pool's lists were read too often from your network. Try again in ${Math.max(2, Math.ceil(wait / 60))} minutes. Until then your money can still leave the pool in public, for everyone to see.`, { "retry-after": String(wait) });
  // In small pieces, so that only what is really sent counts, and without a copy for every visitor.
  let sent = 0;
  const pull = (to: ReadableStreamDefaultController<Uint8Array>) => {
    const part = body.subarray(sent, (sent += 16_384));
    if (part.length === 0) to.close();
    else if (q.list && !take(traffic, who, part.length)) to.error(new Error("limit"));
    else to.enqueue(part);
  };
  return new Response(new ReadableStream({ pull }, { highWaterMark: 0 }), { status, headers: { ...headers, ...(packed && { "content-encoding": "gzip" }) } });
}

const askIndex = (req: Request, path: string, more: Partial<Question> = {}) => ask(req, { url: `${index()}/${path}`, silent: "The pool's public index did not answer. Try again in a minute.", list: true, limits: reads, ...more });
const askRelayer = (req: Request, path: string, more: Partial<Question>) => ask(req, { url: `${relayer()}/${path}`, silent: "The pool's relayer did not answer. Try again in a minute.", ...more });

const SNAPSHOT = `${CHAIN_ID}/public/event-snapshot/payload`;
const FIRST = `${SNAPSHOT}?entrypoint=${POOL.entrypoint}`;
/** A long list comes in pages, and each goes on from the block that the one before it reached. From any other it would be one more long list for this server to work on. */
async function snapshot(req: Request): Promise<Response> {
  const since = new URL(req.url).searchParams.get("sinceBlock");
  if (since === null) return askIndex(req, FIRST, { keep: SNAPSHOT_MS });
  return reached.has(since) ? askIndex(req, `${FIRST}&sinceBlock=${since}`, { keep: SNAPSHOT_MS }) : fail(400, "No list of the pool goes on from this block.");
}
/** How many wallets have put USDT in. The front page needs no more than that, and the lists are long. */
function people(text: string): string {
  const { deposits } = JSON.parse(text) as { deposits: { asset: string; depositAddress: string }[] };
  const usdt = deposits.filter((d) => d.asset.toLowerCase() === PP_USDT.toLowerCase());
  return JSON.stringify({ people: new Set(usdt.map((d) => d.depositAddress.toLowerCase())).size });
}

const WISH = new RegExp(`^\\{"asset":"${PP_USDT}","commit":true,"recipient":"0x[0-9a-fA-F]{40}","extraGas":(true|false),"amount":"\\d{1,30}"\\}$`);
/** The offers that came through here in the last minutes, each by its signature, and how often a payment may still come with it. The SDK sends one up to four times. */
const offered = new Map<string | undefined, number>();
const signature = (text: string) => /"signedRelayerCommitment":"(0x[0-9a-fA-F]{130})"/.exec(text)?.[1];
function remember(text: string): string {
  const signed = signature(text);
  if (signed) {
    offered.set(signed, 5);
    // The page itself uses none that is older than two.
    setTimeout(() => offered.delete(signed), 5 * MINUTE).unref();
  }
  return text;
}
async function terms(req: Request): Promise<Response> {
  const body = await req.text();
  return WISH.test(body) ? askRelayer(req, `v1/quote/evm/${CHAIN_ID}/receive`, { body, limits: offers, read: remember }) : fail(400, "This is not what a refill asks for.");
}
/** Needs no limit for all: there are only as many payments as there were offers. */
async function payment(req: Request): Promise<Response> {
  const body = await req.text();
  const signed = signature(body);
  const left = offered.get(signed);
  if (!left) return fail(403, "This payment brings no offer that came through here in the last minutes, so it was not handed over.");
  offered.set(signed, left - 1);
  return askRelayer(req, `v1/relay/evm/${CHAIN_ID}/withdrawal`, { body, silent: "The pool's relayer did not answer. The payment may still go through.", ms: PAYMENT_TIMEOUT_MS });
}

type Run = (r: Request) => Promise<Response>;
const list = (path: string): [string, Record<string, Run>] => [`/api/asp/${path}`, { GET: (req) => askIndex(req, `${path}?${POOL_HERE}`) }];
/** Every address here that leads to 0xbow. */
export const PATHS: [string, Record<string, Run>][] = [
  // What stands behind the # never leaves this server. It keeps the number apart from the lists.
  ["/api/people", { GET: (req) => askIndex(req, `${FIRST}#people`, { read: people, keep: 10 * MINUTE, list: false }) }],
  [`/api/asp/${SNAPSHOT}`, { GET: snapshot }],
  list("labels/rejected"),
  list("labels/poi-required"),
  list("association-set/leaves"),
  ["/api/relayer/v1/details", { GET: (req) => askRelayer(req, "v1/details", { keep: MINUTE, limits: reads }) }],
  [`/api/relayer/v1/quote/evm/${CHAIN_ID}/receive`, { POST: terms }],
  [`/api/relayer/v1/relay/evm/${CHAIN_ID}/withdrawal`, { POST: payment }],
];
