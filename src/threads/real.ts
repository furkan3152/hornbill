/** The refill wallet with real money. It brings the proving code, so it is loaded only when somebody asks for it. */
import { circuitsAt, loadAhead } from "../core/circuits.ts";
import { PUBLIC_NODES, copyAt, servicesAt } from "../core/config.ts";
import { type Keeper, createKeeper } from "../core/keeper.ts";
import { payees } from "../core/payout.ts";
import { partners } from "../core/pocket.ts";
import { type Places, connect } from "../core/tools.ts";
import { readable } from "../readable.ts";
import type { Shelf } from "../shelf.ts";
import { storeOn } from "../store.ts";
import { type Far, type Port, reach, serve, serveKeeper } from "./wire.ts";

export interface Real {
  /** Opens what the page keeps. The page lends its storage at one door and gets the wallet at the other. */
  open(shelf: MessagePort, /** The most that may be in the pool, in USDT. */ most: number, /** Which copy of BNB Chain, on the test network. */ copy?: string): Promise<MessagePort>;
}

const circuits = circuitsAt("/circuits");
/** Four to fifteen seconds between two transactions. It hides nothing: whoever knows this looks for exactly such pauses. docs/attack.md says so. */
const pause = () => new Promise<void>((r) => setTimeout(r, 4_000 + Math.random() * 11_000));

/** Where everything is asked. On the test network no question and no payment goes anywhere else. */
export const places = (origin: string, copy?: string): Omit<Places, "circuits" | "store" | "pause" | "most"> => {
  if (!copy) return { ours: `${origin}/api/rpc`, nodes: PUBLIC_NODES, services: servicesAt(origin) };
  const { ours, nodes, services, links, payouts } = copyAt(origin, copy);
  return { ours, nodes, services, partners: (of) => partners(of, links), receivers: (hashes) => payees(hashes, payouts) };
};

/** On the test network nobody screens a deposit, so the page asks for a yes by itself. */
function approveAll(keeper: Keeper, at: string) {
  const asked = new Set<string>();
  keeper.watch(() => {
    for (const { label } of keeper.view().pool?.waiting ?? []) {
      if (asked.has(label)) continue;
      asked.add(label);
      void fetch(at, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ of: label }) })
        .then((r) => (r.ok ? new Promise((r) => setTimeout(r, 6_000)) : Promise.reject(r.status)))
        .then(() => keeper.look())
        // The next look finds it waiting still, and asks again.
        .catch(() => asked.delete(label));
    }
  });
}

async function keeperOn(shelf: Far<Shelf>, most: number, copy?: string): Promise<Keeper> {
  const keeper = createKeeper(connect({ ...places(location.origin, copy), circuits, most, store: storeOn(shelf), pause: copy ? async () => {} : pause }));
  if (copy) approveAll(keeper, copyAt(location.origin, copy).approve);
  loadAhead(circuits, keeper);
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
    async open(shelf, most, copy) {
      const { port1, port2 } = new MessageChannel();
      serveKeeper(port1, await keeperOn(reach<Shelf>(shelf), most, copy), readable);
      return port2;
    },
  };
  serve(port, real, readable);
  port.postMessage("up", []);
}
