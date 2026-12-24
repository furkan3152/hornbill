import { useEffect, useState } from "react";
import { NAME, doc } from "../name.ts";
import { player } from "../threads/desk.ts";
import type { Broken } from "../threads/play.ts";
import { Choices, Panel, useAction } from "./bits.tsx";

const SEALED = [1, 3, 5, 10] as const;
const KEYS: Record<Broken["by"][number]["by"], string> = {
  signature: "The wallet’s own",
  "viewing key": "The one in the pool’s list",
  "throwaway key": "The one-time key of each note",
};

/** The attack on the seal, run right here: the pool's own SDK, made-up people, and every private key handed over. */
export function Break({ next, onTry, onClose }: { /** Where the last button leads. */ next: string; onTry: () => void; onClose: () => void }) {
  const [sealed, setSealed] = useState<(typeof SEALED)[number]>(3);
  const [got, setGot] = useState<Broken | null>(null);
  const { busy, run, status } = useAction();
  useEffect(() => void player().then((p) => p.rehearse(sealed)).catch(() => {}), [sealed]);
  const open = () => void run("Trying every key on every note", async () => setGot(await (await player()).crack(sealed)));
  if (!got)
    return (
      <Panel title="Break the seal" onClose={onClose}>
        <p>In every collar hangs a name tag: a sealed note that says whose money it was. One day a quantum computer may work out the key to it from what stands on the chain. No computer can do that today, so we hand you all the keys.</p>
        <p>Twelve made-up people use the pool the usual way. A few more use {NAME}.</p>
        <Choices legend={`With ${NAME}`} name="sealed" options={SEALED.map((n) => ({ value: n, label: String(n) }))} value={sealed} onChange={setSealed} disabled={busy} />
        {status}
        <div className="row"><button className="plain" onClick={onClose}>Close</button><button className="go" disabled={busy} onClick={open}>Open them all</button></div>
      </Panel>
    );
  const lie = Math.max(...got.by.map((g) => g.usual));
  const broken = Math.max(...got.by.map((g) => g.sealed));
  const one = sealed === 1;
  return (
    <Panel title={`${lie} of ${got.usual} lie open. The ${one ? "sealed one" : `${sealed} sealed ones`} ${broken ? "too" : one ? "does not" : "do not"}.`} step="got" onClose={onClose}>
      <table className="ways-in">
        <thead><tr><th scope="col">Key we handed over</th><th scope="col">Usual</th><th scope="col">Sealed</th></tr></thead>
        <tbody>
          {got.by.map(({ by, usual, sealed }) => <tr key={by}><th scope="row">{KEYS[by]}</th><td>{usual} of {got.usual}</td><td>{sealed || "none"}</td></tr>)}
          <tr><th scope="row">Cross those out, then guess</th><td>–</td><td>1 in {got.left}</td></tr>
        </tbody>
      </table>
      <p className="notice">{one ? "Only one is left over, so they know it is you. The seal needs company." : "So the seal hides you among the sealed ones only. Alone it hides nothing. The more people use it, the better."}</p>
      <p className="hint">Made-up accounts, opened in your browser with the pool’s own tools. The seal hides who refilled whom. It does not protect the money itself. <a href={doc("seal")} target="_blank" rel="noreferrer">How it works</a></p>
      <div className="row"><button className="plain" onClick={() => setGot(null)}>Again</button><button className="go" onClick={onTry}>{next}</button></div>
    </Panel>
  );
}
