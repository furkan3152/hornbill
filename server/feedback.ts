/**
 * What people tell us about the app. It becomes one line in the log of the host,
 * without the visitor's address, and is kept nowhere else.
 */
import { secret } from "../src/secret.ts";
import { Limiter } from "./limit.ts";

const each = new Limiter(5, 600_000);
const all = new Limiter(300, 86_400_000);
const ANSWERS = ["yes", "partly", "maybe", "no"];
const LONGEST = 1000;
/** Addresses, transactions, keys and mail addresses: nobody has to be found by what they told us. */
const NAMES = /\b(0x)?[0-9a-f]{32,}\b|\b0x[0-9a-f]{8,}\b|\S+@\S+\.\w+/gi;

const fail = (status: number, error: string, headers?: HeadersInit) => Response.json({ error }, { status, headers });

export async function POST(req: Request): Promise<Response> {
  const { clear, use, text = "", play, test } = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  if (!ANSWERS.includes(clear as string) || !ANSWERS.includes(use as string) || typeof text !== "string" || text.length > LONGEST) return fail(400, "This could not be read.");
  if (secret(text)) return fail(400, "This looks like the words of a wallet. Never send them to anybody. Take them out.");
  const who = req.headers.get("x-client-ip") || "unknown";
  if (!each.take(who)) return fail(429, "Thank you, that was enough for now. Try again in ten minutes.", { "retry-after": String(each.wait) });
  if (!all.take("all")) return fail(429, "Too many people have written today. Try again tomorrow.", { "retry-after": String(all.wait) });
  console.log(`feedback ${JSON.stringify({ clear, use, play: play === true, test: test === true, text: text.replace(/\s+/g, " ").trim().replace(NAMES, "[…]") })}`);
  return Response.json({ ok: true });
}
