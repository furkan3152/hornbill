import { useState } from "react";
import { type Entry, forget } from "../moves.ts";
import type { SheetProps } from "./Account.tsx";
import { type Act, AddressLink } from "./bits.tsx";

/** A note on this device that cannot be read. Only the user, after a look at the chain, may drop it. */
export function Broken({ what, kept, address, store, reread, refresh, busy, run }: SheetProps & Act & { what: Entry }) {
  const [sure, setSure] = useState(false);
  return (
    <div className="stack">
      <p className="error">{kept.broken.find((b) => b.what === what)?.text}</p>
      <p>Look at {kept.nest && what !== "deposit" ? <AddressLink address={kept.nest.nest}>your vault on BscScan</AddressLink> : <AddressLink address={address}>your wallet on BscScan</AddressLink>}. If you started something in the last hour, wait until that hour is over: it may still go through.</p>
      <label className="agree">
        <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} disabled={busy} />
        <span>I looked, and nothing is on its way.</span>
      </label>
      <button className="go" disabled={!sure || busy} onClick={() => void run("Forgetting it", async () => { forget(store, kept.nest?.nest ?? null, what); reread(); await refresh(); })}>Forget this entry</button>
    </div>
  );
}
