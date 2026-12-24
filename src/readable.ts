import { BaseError, HttpRequestError, TimeoutError } from "viem";
import { NotYet, WouldLink } from "./core/nodes.ts";
import { NoFee, isNoFee } from "./core/tx.ts";

/** What to tell the person. Only our own sentences pass as they are; a library's words say nothing useful to somebody with money at stake. */
export function readable(e: unknown): string {
  const x = (e ?? {}) as { code?: number; name?: string; message?: string };
  const text = x.message ?? "";
  if (isNoFee(e)) return new NoFee().message;
  if (e instanceof BaseError) {
    const ours = e.walk((c) => c instanceof WouldLink || c instanceof NotYet);
    if (ours) return ours.message;
    if (e.walk((c) => c instanceof HttpRequestError || c instanceof TimeoutError)) return "BNB Chain did not answer. Try again in a minute.";
    return "BNB Chain would not accept this step. Look at your balances, then try again.";
  }
  if (e instanceof TypeError || x.name === "AbortError" || x.name === "TimeoutError") return "A service did not answer. Check your connection and try again in a minute.";
  if (e instanceof Error && x.code === undefined && text) return text.split("\n")[0]!.slice(0, 400);
  return "Something went wrong. Look at your balances, then try again.";
}
