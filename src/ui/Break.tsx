import { useEffect, useRef, useState } from "react";
import type { Trace } from "../core/codebreaker.ts";
import type { SceneState } from "../scene/scene.ts";
import { Panel, useAction } from "./bits.tsx";

/** Made-up people who use the pool the way its documents show. One more uses Hornbill. */
const USUAL = 12;
/** One bird for each of them, and your own bird walled up in their middle. */
export const breakScene = (found?: number): SceneState => ({ flock: 0, after: USUAL, mine: true, home: true, figs: 1, trail: "pool", mist: 3, later: found });

const WAYS: readonly [Trace["by"], string][] = [
  ["signature", "Sign again with the wallet’s own key"],
  ["viewing key", "Read the notes with the key in the pool’s list"],
  ["throwaway key", "Read them with the one-time key on each note"],
];
const rest = (ms: number) => new Promise<void>((r) => setTimeout(r, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : ms));
const make = () => import("../core/rehearsal.ts").then((m) => m.rehearse(USUAL, 1));

/** The attack on the seal, run right here: the pool's own SDK, made-up people, and every private key handed over. */
export function Break({ onFound, onTry, onClose }: { onFound: (n: number) => void; onTry: () => void; onClose: () => void }) {
  const [got, setGot] = useState<Record<Trace["by"], { usual: number; ours: number }> | null>(null);
  const { busy, failed, run, status } = useAction();
  const people = useRef<ReturnType<typeof make>>(null);
  useEffect(() => void (people.current ??= make()).catch(() => (people.current = null)), []);
  const open = () =>
    void run("Trying every key on every note", async () => {
      onFound(0);
      const [{ breakOpen }, made] = await Promise.all([import("../core/codebreaker.ts"), (people.current ??= make()), rest(1_600)]);
      const { traces } = await breakOpen(made.logs, made.loot, () => rest(0));
      const sealed = new Set(made.people.filter((p) => p.sealed).map((p) => p.address));
      const owners = (by: Trace["by"], ours: boolean) => new Set(traces.filter((t) => t.by === by && sealed.has(t.owner) === ours).map((t) => t.owner)).size;
      const found = Object.fromEntries(WAYS.map(([by]) => [by, { usual: owners(by, false), ours: owners(by, true) }])) as NonNullable<typeof got>;
      const all = new Set(traces.filter((t) => !sealed.has(t.owner)).map((t) => t.owner)).size;
      onFound(all);
      await rest(all * 200 + 900);
      setGot(found);
    });
  // While it runs, the forest shows it: nothing stands in front.
  if (busy) return <div className="saying">{status}</div>;
  if (!got)
    return (
      <Panel title="Break the seal" onClose={onClose}>
        <p>Twelve made-up people use the pool the usual way, and one uses Hornbill. One day a quantum computer may work out the private key behind every public key on the chain. Nobody can do that yet, so we hand you all of them.</p>
        <p>Now your browser tries to find out whose money paid whom.</p>
        {failed && status}
        <div className="row"><button className="plain" onClick={onClose}>Close</button><button className="go" onClick={open}>Open them all</button></div>
      </Panel>
    );
  const lie = Math.max(...Object.values(got).map((g) => g.usual));
  const ours = Object.values(got).some((g) => g.ours);
  return (
    <Panel className="low" title={`${lie} of ${USUAL} lie open. Hornbill’s ${ours ? "does too" : "does not"}.`} onClose={onClose}>
      <table className="ways">
        <thead><tr><th scope="col">Three ways in</th><th scope="col">Usual</th><th scope="col">Hornbill</th></tr></thead>
        <tbody>{WAYS.map(([by, text]) => <tr key={by}><th scope="row">{text}</th><td>{got[by].usual} of {USUAL}</td><td>{got[by].ours || "none"}</td></tr>)}</tbody>
      </table>
      <div className="stack">
        <p>Still in sight: that this account is sealed, how much was paid and when. The seal hides who refilled whom. It does not protect the money itself. <a href="https://github.com/furkan3152/hornbill/blob/main/docs/seal.md" target="_blank" rel="noreferrer">How it works</a></p>
        <div className="row"><button className="plain" onClick={onClose}>Close</button><button className="go" onClick={onTry}>Try it with play money</button></div>
      </div>
    </Panel>
  );
}
