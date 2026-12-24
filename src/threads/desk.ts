/** The page's side of its workers. Each starts when it is first needed. */
import type { Practice } from "../core/practice.ts";
import { shelf } from "../shelf.ts";
import type { Play } from "./play.ts";
import type { Real } from "./real.ts";
import { type FarKeeper, reach, reachKeeper, serve, start } from "./wire.ts";

/** Once, unless it goes wrong. */
const once = <T>(work: () => Promise<T>) => {
  let done: Promise<T> | null = null;
  return () => (done ??= work().catch((e) => ((done = null), Promise.reject(e))));
};

/** Who is in the pool, who filled a wallet, and the attack on the seal. */
export const player = once(async () => reach<Play>(await start(() => new Worker(new URL("./play.worker.ts", import.meta.url), { type: "module" }), () => import("./play.ts").then((m) => m.run))));
/** A new refill wallet with play money. */
export const newPractice = async (): Promise<FarKeeper<Practice>> => reachKeeper<Practice>(await (await player()).practise());

/** The refill wallet with real money. A worker has no storage that lasts, so the page lends it one entry of its own. */
export const openKeeper = once(async (): Promise<FarKeeper> => {
  const real = reach<Real>(await start(() => new Worker(new URL("./real.worker.ts", import.meta.url), { type: "module" }), () => import("./real.ts").then((m) => m.run)));
  const { port1, port2 } = new MessageChannel();
  serve(port1, shelf);
  const keeper = await reachKeeper(await real.open(port2));
  // Another tab may have changed what this browser keeps, or somebody comes back after hours.
  addEventListener("storage", () => void keeper.look());
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && void keeper.look());
  return keeper;
});
