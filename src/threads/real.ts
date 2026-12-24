/** The refill wallet with real money. It brings the proving code, so it is loaded only when somebody asks for it. */
import { circuitsAt } from "../core/circuits.ts";
import { PUBLIC_NODES, servicesAt } from "../core/config.ts";
import { type Keeper, createKeeper } from "../core/keeper.ts";
import { connect } from "../core/tools.ts";
import { readable } from "../readable.ts";
import type { Shelf } from "../shelf.ts";
import { storeOn } from "../store.ts";
import { type Far, type Port, reach, serve, serveKeeper } from "./wire.ts";

export interface Real {
  /** Opens what the page keeps. The page lends its storage at one door and gets the wallet at the other. */
  open(shelf: MessagePort): Promise<MessagePort>;
}

const circuits = circuitsAt("/circuits");
/** Four to fifteen seconds between two transactions. It hides nothing: whoever knows this looks for exactly such pauses. docs/attack.md says so. */
const pause = () => new Promise<void>((r) => setTimeout(r, 4_000 + Math.random() * 11_000));

async function keeperOn(shelf: Far<Shelf>): Promise<Keeper> {
  const keeper = createKeeper(connect({ ours: `${location.origin}/api/rpc`, nodes: PUBLIC_NODES, services: servicesAt(location.origin), circuits, store: storeOn(shelf), pause }));
  // Now and not when they are needed: a question at that moment would tell our server when the refill wallet puts money in or takes it out in public.
  for (const name of ["deposit", "ragequit"]) for (const get of Object.values(circuits)) void get(name).catch(() => {});
  // Nobody sees it before it knows whether this browser keeps a refill wallet.
  await new Promise<void>((known) => {
    const leave = keeper.watch(() => (leave(), known()));
    void keeper.look();
  });
  const thenLook = (done: boolean) => {
    if (done) void keeper.look();
    return done;
  };
  return { ...keeper, keep: async (words) => thenLook(await keeper.keep(words)), use: async (at, big) => thenLook(await keeper.use(at, big)) };
}

export function run(port: Port): void {
  const real: Real = {
    async open(shelf) {
      const { port1, port2 } = new MessageChannel();
      serveKeeper(port1, await keeperOn(reach<Shelf>(shelf)), readable);
      return port2;
    },
  };
  serve(port, real, readable);
  port.postMessage("up", []);
}
