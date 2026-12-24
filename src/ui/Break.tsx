import { useEffect, useRef, useState } from "react";
import type { Trace } from "../core/codebreaker.ts";
import { NAME, doc } from "../name.ts";
import { Choices, Panel, useAction } from "./bits.tsx";

/** Made-up people who use the pool the way its documents show. */
const USUAL = 12;
const SEALED = [1, 3, 5, 10] as const;
const WAYS: readonly [Trace["by"], string][] = [
  ["signature", "The wallet’s own"],
  ["viewing key", "The one in the pool’s list"],
  ["throwaway key", "The one-time key of each note"],
];
const breathe = () => new Promise<void>((r) => setTimeout(r));
const make = (sealed: number) => import("../core/rehearsal.ts").then((m) => m.rehearse(USUAL, sealed));

/** The attack on the seal, run right here: the pool's own SDK, made-up people, and every private key handed over. */
export function Break({ next, onTry, onClose }: { /** Where the last button leads. */ next: string; onTry: () => void; onClose: () => void }) {
  const [sealed, setSealed] = useState<(typeof SEALED)[number]>(3);
  const [got, setGot] = useState<{ by: Record<Trace["by"], { usual: number; ours: number }>; left: number } | null>(null);
  const { busy, run, status } = useAction();
  const people = useRef<{ n: number; made: ReturnType<typeof make> }>(null);
  const ready = (n: number) => {
    if (people.current?.n !== n) people.current = { n, made: make(n) };
    return people.current.made;
  };
  useEffect(() => void ready(sealed).catch(() => (people.current = null)), [sealed]);
  const open = () =>
    void run("Trying every key on every note", async () => {
      const [{ breakOpen }, made] = await Promise.all([import("../core/codebreaker.ts"), ready(sealed)]);
      const { traces, left } = await breakOpen(made.logs, made.loot, breathe);
      const ours = new Set(made.people.filter((p) => p.sealed).map((p) => p.address));
      const owners = (by: Trace["by"], mine: boolean) => new Set(traces.filter((t) => t.by === by && ours.has(t.owner) === mine).map((t) => t.owner)).size;
      setGot({ by: Object.fromEntries(WAYS.map(([by]) => [by, { usual: owners(by, false), ours: owners(by, true) }])) as NonNullable<typeof got>["by"], left: left.payments.length });
    });
  if (!got)
    return (
      <Panel title="Break the seal" onClose={onClose}>
        <p>In every collar hangs a name tag: a sealed note that says whose money it was. One day a quantum computer may work out the key to it from what stands on the chain. No computer can do that today, so we hand you all the keys.</p>
        <p>{USUAL} made-up people use the pool the usual way. A few more use {NAME}.</p>
        <Choices legend={`With ${NAME}`} name="sealed" options={SEALED.map((n) => ({ value: n, label: String(n) }))} value={sealed} onChange={setSealed} disabled={busy} />
        {status}
        <div className="row"><button className="plain" onClick={onClose}>Close</button><button className="go" disabled={busy} onClick={open}>Open them all</button></div>
      </Panel>
    );
  const all = Object.values(got.by);
  const lie = Math.max(...all.map((g) => g.usual));
  const broken = Math.max(...all.map((g) => g.ours));
  const one = sealed === 1;
  return (
    <Panel title={`${lie} of ${USUAL} lie open. The ${one ? "sealed one" : `${sealed} sealed ones`} ${broken ? "too" : one ? "does not" : "do not"}.`} step="got" onClose={onClose}>
      <table className="ways-in">
        <thead><tr><th scope="col">Key we handed over</th><th scope="col">Usual</th><th scope="col">Sealed</th></tr></thead>
        <tbody>
          {WAYS.map(([by, text]) => <tr key={by}><th scope="row">{text}</th><td>{got.by[by].usual} of {USUAL}</td><td>{got.by[by].ours || "none"}</td></tr>)}
          <tr><th scope="row">Cross those out, then guess</th><td>–</td><td>1 in {got.left}</td></tr>
        </tbody>
      </table>
      <p className="notice">{one ? "Only one is left over, so they know it is you. The seal needs company." : "So the seal hides you among the sealed ones only. The more people use it, the better."}</p>
      <p className="hint">Made-up accounts, opened in your browser with the pool’s own tools. The seal hides who refilled whom. It does not protect the money itself. <a href={doc("seal")} target="_blank" rel="noreferrer">How it works</a></p>
      <div className="row"><button className="plain" onClick={() => setGot(null)}>Again</button><button className="go" onClick={onTry}>{next}</button></div>
    </Panel>
  );
}
