import { BaseError, HttpRequestError, TimeoutError } from "viem";
import { NotYet, WouldLink } from "./core/nodes.ts";
import { NoFee, isNoFee } from "./core/tx.ts";
import { OLD, PART, SILENT, isOld, isPart } from "./parts.ts";

/** What nodes answer when they are busy, broken or behind. */
const BUSY = [-32005, -32002, -32016, -32603, 429];
/** Whether the node has said nothing about the step itself. */
function silent(e: BaseError): boolean {
  // A part of viem that does not load on a broken line hides the line that broke.
  if (e.walk((c) => c instanceof HttpRequestError || c instanceof TimeoutError || c instanceof TypeError)) return true;
  const last = e.walk() as { code?: number; reason?: string; message: string };
  const said = last.reason ?? last.message;
  return !/revert/i.test(said) && (BUSY.includes(last.code!) || /header not found|missing trie node|internal error|rate limit|timeout/i.test(said));
}

/** The SDK puts an error of its own around what a node said and hands on only its words. */
const overheard = (e: unknown) => e instanceof Error && e.name !== "Error" && !/revert/i.test(e.message) && /request failed|took too long|failed to fetch|header not found|missing trie node|internal error|limit exceeded|rate limit|timeout|resource (not|un)\s?available/i.test(e.message);

/** The chain has looked at a step and refused it. */
export const REFUSED = "BNB Chain would not accept this step. Look at your balances, then try again.";
export const NO_ANSWER = "BNB Chain did not answer. Try again in a minute.";

/** What our own server says when it gives this network, or everybody, no more for a while. */
export function tooOften(e: unknown): string | undefined {
  for (let x = e as { cause?: unknown; status?: number; details?: string } | undefined; x; x = x.cause as typeof x)
    if (x instanceof HttpRequestError && x.status === 429) return /(Your network has|Many people have) [^."]+\. Try again [^."]+\./.exec(x.details)?.[0];
  return undefined;
}

/** What is thrown when a node could not say what the pool holds. */
export const unanswered = (cause: unknown): Error => {
  const later = tooOften(cause);
  return new Error(later ? `${later} Your money has not moved.` : "BNB Chain did not answer. Your money has not moved. Try again in a minute.", { cause });
};

/** Every proof needs it, also the one for the way out in public, and so does reading the notes. Some private or locked modes switch it off. The library puts an error of its own around the browser's. */
const NO_PROOFS = "This browser has WebAssembly switched off, so it can neither read nor move what is in the pool. Your money has not moved. Open this page in another browser with your 12 words, or switch it on.";
function needsProofs(e: unknown): boolean {
  if (typeof WebAssembly !== "undefined") return false;
  for (let x = e as { cause?: unknown; message?: string } | undefined; x; x = x.cause as typeof x) if (/WebAssembly/.test(x.message ?? "")) return true;
  return false;
}

/** What this app says when a proof file does not come. */
const missing = new Set<string>();
export const unloaded = (text: string): Error => (missing.add(text), new Error(text));
/** The SDK hands on nothing but the words of such an error, behind some of its own. Only what this app has said itself is taken out again. */
export function whyUnloaded(e: unknown): string | undefined {
  const text = /^Failed to load artifacts for circuit "\w+": (.+)$/s.exec((e as Error | null)?.message ?? "")?.[1];
  return text && missing.has(text) ? text : undefined;
}

/** What to tell the person. Only our own sentences pass as they are; a library's words say nothing useful to somebody with money at stake. */
export function readable(e: unknown): string {
  const why = whyUnloaded(e);
  if (why) return readable(new Error(why));
  const x = (e ?? {}) as { code?: number; name?: string; message?: string };
  const text = x.message ?? "";
  if (isNoFee(e)) return new NoFee().message;
  if (needsProofs(e)) return NO_PROOFS;
  if (e instanceof BaseError) {
    const ours = e.walk((c) => c instanceof WouldLink || c instanceof NotYet);
    if (ours) return ours.message;
    if (silent(e)) return tooOften(e) ?? NO_ANSWER;
    return REFUSED;
  }
  if ((e instanceof TypeError || e instanceof ReferenceError) && isOld(e)) return OLD;
  if (isPart(e)) return PART;
  if (e instanceof TypeError || e instanceof SyntaxError || x.name === "AbortError" || x.name === "TimeoutError") return SILENT;
  // Ours are plain errors, and whole sentences.
  if (e instanceof Error && x.name === "Error" && x.code === undefined && /[.?!]$/.test(text)) return text.split("\n")[0]!.slice(0, 400);
  if (overheard(e)) return NO_ANSWER;
  return "Something went wrong. Look at your balances, then try again.";
}
