/** The page's side of its workers. Each starts when it is first needed. */
import type { Practice } from "../core/practice.ts";
import type { Play } from "./play.ts";
import { type FarKeeper, reach, reachKeeper, start } from "./wire.ts";

/** Once, unless it goes wrong. */
const once = <T>(work: () => Promise<T>) => {
  let done: Promise<T> | null = null;
  return () => (done ??= work().catch((e) => ((done = null), Promise.reject(e))));
};

/** Who is in the pool, who filled a wallet, and the attack on the seal. */
export const player = once(async () => reach<Play>(await start(() => new Worker(new URL("./play.worker.ts", import.meta.url), { type: "module" }), () => import("./play.ts").then((m) => m.run))));
/** A new refill wallet with play money. */
export const newPractice = async (): Promise<FarKeeper<Practice>> => reachKeeper<Practice>(await (await player()).practise());

/** The refill wallet with real money. */
export const openKeeper = once(async (): Promise<FarKeeper> => {
  const { port1, port2 } = new MessageChannel();
  await (await import("../live.ts")).run(port1);
  return reachKeeper(port2);
});
