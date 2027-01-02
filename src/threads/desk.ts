/** The page's side of its workers. Each starts when it is first needed. */
import type { Practice } from "../core/practice.ts";
import { copyAt, mostIn, onTestNet } from "../core/config.ts";
import { shelf, testShelf } from "../shelf.ts";
import type { Play } from "./play.ts";
import type { Real } from "./real.ts";
import { type FarKeeper, reach, reachKeeper, serve, start } from "./wire.ts";

/** Once, unless it goes wrong. */
const once = <T>(work: () => Promise<T>) => {
  let done: Promise<T> | null = null;
  return () => (done ??= work().catch((e) => ((done = null), Promise.reject(e))));
};

/** Which copy of BNB Chain the test network is right now. Undefined on the real one. The first question starts it, which takes half a minute. */
export const testCopy = once(async (): Promise<string | undefined> => {
  if (!onTestNet()) return undefined;
  const res = await fetch("/api/test", { signal: AbortSignal.timeout(130_000) }).catch(() => null);
  const { id, error } = ((await res?.json().catch(() => null)) ?? {}) as { id?: string; error?: string };
  if (!id) throw new Error(error ?? "The test network did not answer. Try again in a minute.");
  return id;
});
/** Test money, as two payments out of a savings wallet that is made up for it. */
export async function gift(of: string): Promise<void> {
  const res = await fetch(copyAt(location.origin, (await testCopy())!).gift, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ of }), signal: AbortSignal.timeout(90_000) }).catch(() => null);
  if (!res?.ok) throw new Error(((await res?.json().catch(() => null)) as { error?: string } | null)?.error ?? "No test money came. Try again in a minute.");
}

/** Who is in the pool, who filled a wallet, and the attack on the seal. */
export const player = once(async () => reach<Play>(await start(() => new Worker(new URL("./play.worker.ts", import.meta.url), { type: "module" }), () => import("./play.ts").then((m) => m.run))));
/** A new refill wallet with play money. */
export const newPractice = async (): Promise<FarKeeper<Practice>> => reachKeeper<Practice>(await (await player()).practise());

/** The refill wallet with real money, or the one of the test network. A worker has no storage that lasts, so the page lends it one entry of its own. */
export const openKeeper = once(async (): Promise<FarKeeper> => {
  const real = reach<Real>(await start(() => new Worker(new URL("./real.worker.ts", import.meta.url), { type: "module" }), () => import("./real.ts").then((m) => m.run)));
  const copy = await testCopy();
  const { port1, port2 } = new MessageChannel();
  serve(port1, copy ? testShelf(copy) : shelf);
  const keeper = await reachKeeper(await real.open(port2, mostIn(), copy));
  // Another tab may have changed what this browser keeps, or somebody comes back after hours.
  addEventListener("storage", () => void keeper.look());
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && void keeper.look());
  return keeper;
});
