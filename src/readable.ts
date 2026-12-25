import { BaseError, HttpRequestError, TimeoutError } from "viem";
import { NotYet, WouldLink } from "./core/nodes.ts";
import { NoFee, isNoFee } from "./core/tx.ts";
import { OLD, PART, SILENT, isOld, isPart } from "./parts.ts";

/** What nodes answer when they are busy, broken or behind. */
const BUSY = [-32005, -32002, -32603, 429];
/** Whether the node has said nothing about the step itself. */
function silent(e: BaseError): boolean {
  // A part of viem that does not load on a broken line hides the line that broke.
  if (e.walk((c) => c instanceof HttpRequestError || c instanceof TimeoutError || c instanceof TypeError)) return true;
  const last = e.walk() as { code?: number; reason?: string; message: string };
  const said = last.reason ?? last.message;
  return !/revert/i.test(said) && (BUSY.includes(last.code!) || /header not found|missing trie node|internal error/i.test(said));
}

/** The chain has looked at a step and refused it. */
export const REFUSED = "BNB Chain would not accept this step. Look at your balances, then try again.";
export const NO_ANSWER = "BNB Chain did not answer. Try again in a minute.";

/** What to tell the person. Only our own sentences pass as they are; a library's words say nothing useful to somebody with money at stake. */
export function readable(e: unknown): string {
  const x = (e ?? {}) as { code?: number; name?: string; message?: string };
  const text = x.message ?? "";
  if (isNoFee(e)) return new NoFee().message;
  if (e instanceof BaseError) {
    const ours = e.walk((c) => c instanceof WouldLink || c instanceof NotYet);
    if (ours) return ours.message;
    const no = e.walk((c) => c instanceof HttpRequestError && c.status === 429) as HttpRequestError | null;
    // Our own server gives each network so much a day, and says so.
    if (silent(e)) return /(Your network has|Many people have) [^."]+\. Try again [^."]+\./.exec(no?.details ?? "")?.[0] ?? NO_ANSWER;
    return REFUSED;
  }
  if ((e instanceof TypeError || e instanceof ReferenceError) && isOld(e)) return OLD;
  if (isPart(e)) return PART;
  if (e instanceof TypeError || e instanceof SyntaxError || x.name === "AbortError" || x.name === "TimeoutError") return SILENT;
  // Ours are plain errors, and whole sentences.
  if (e instanceof Error && x.name === "Error" && x.code === undefined && /[.?!]$/.test(text)) return text.split("\n")[0]!.slice(0, 400);
  return "Something went wrong. Look at your balances, then try again.";
}
