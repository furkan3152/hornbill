/** The refill wallet with real money. It brings the proving code, so the page loads it only when somebody asks for it. */
import { DEFAULT_CIRCUIT_MANIFEST } from "@0xbow/privacy-pools-v2-sdk";
import { PUBLIC_NODES } from "./core/config.ts";
import { type Keeper, createKeeper } from "./core/keeper.ts";
import { connect } from "./core/tools.ts";
import * as store from "./store.ts";

const manifest = DEFAULT_CIRCUIT_MANIFEST as Record<string, Record<string, string>>;
/** The file's own hash stands in its address, so the browser may keep it for good and does not have to ask again. */
const circuit = (file: string, hash: string) => async (name: string) => {
  const res = await fetch(`/circuits/${name}/${file}?v=${manifest[name]![hash]}`);
  if (!res.ok) throw new Error("A proof file did not load. Check your connection and try again.");
  return new Uint8Array(await res.arrayBuffer());
};
const circuits = { getWasm: circuit("wasm", "wasmSha256"), getProvingKey: circuit("zkey", "provingKeySha256"), getVerificationKey: circuit("vkey.json", "verificationKeySha256") };
/** Four to fifteen seconds between two transactions, as somebody takes who presses the buttons by hand. */
const pause = () => new Promise<void>((r) => setTimeout(r, 4_000 + Math.random() * 11_000));

export function openKeeper(): Keeper {
  const keeper = createKeeper(connect({ ours: `${location.origin}/api/rpc`, nodes: PUBLIC_NODES, circuits, store, pause }));
  // Now and not when they are needed: a question at that moment would tell our server when the refill wallet puts money in or takes it out in public.
  for (const name of ["deposit", "ragequit"]) for (const get of Object.values(circuits)) void get(name).catch(() => {});
  // Another tab may have changed what this browser keeps, or somebody comes back after hours.
  addEventListener("storage", () => void keeper.look());
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && void keeper.look());
  void keeper.look();
  return {
    ...keeper,
    keep(words) {
      const done = keeper.keep(words);
      if (done) {
        void store.keepStorage();
        void keeper.look();
      }
      return done;
    },
    use(at, big) {
      const done = keeper.use(at, big);
      if (done) void keeper.look();
      return done;
    },
  };
}
