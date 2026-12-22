import { type ReactNode, useCallback, useEffect, useState } from "react";
import type { Address } from "viem";
import type { NestFile } from "../core/backup.ts";
import { type Balances, type SignedOrder, assertNest, nestBalances, settleOrder } from "../core/exit.ts";
import { type Prices, readPrices } from "../core/prices.ts";
import { ORDER_ENDED } from "../moves.ts";
import { backupProven, nests, openOrder, withLock } from "../store.ts";
import { nestChain, readable } from "../wallet.ts";
import { Build } from "./Build.tsx";
import { OpenOrder } from "./Order.tsx";
import { FromNest } from "./TakeOut.tsx";
import { AddressLink, Sheet, short, useAction } from "./bits.tsx";

/** The nest by itself: its file and passphrase reach it without a wallet, the pool or the relayer. */
/** `address`: the wallet that is open on the page, if any. */
export function Rescue({ address, onClose }: { address?: Address; onClose: () => void }) {
  const { busy, run, status } = useAction();
  const [list, setList] = useState(() => nests().filter(backupProven));
  const [nest, setNest] = useState<NestFile | null>(null);
  const [inside, setInside] = useState<Balances | null>(null);
  const [prices, setPrices] = useState<Prices | null>(null);
  const [order, setOrder] = useState<SignedOrder | null>(null);
  const [note, setNote] = useState<ReactNode>(null);
  /** The saved order cannot be read, so nobody knows here whether one is still open. */
  const [lost, setLost] = useState<string | null>(null);
  const [sure, setSure] = useState(false);

  const look = useCallback(async (n: NestFile) => {
    await assertNest(nestChain, n);
    setLost(null);
    let open: SignedOrder | null = null;
    try {
      open = openOrder(n.nest).get();
    } catch (e) {
      setLost(readable(e));
    }
    if (open)
      await withLock("nest", async () => {
        const end = await settleOrder({ client: nestChain, order: open! });
        if (end.state === "open") return;
        openOrder(n.nest).save(null);
        open = null;
        setNote(ORDER_ENDED[end.state]);
      });
    const [b, p] = await Promise.all([nestBalances(nestChain, n.nest), readPrices(nestChain).catch(() => null)]);
    setInside(b);
    setPrices(p);
    setOrder(open);
  }, []);
  const go = (n: NestFile) => {
    setNest(n);
    setInside(null);
    void run("Looking into the vault", () => look(n));
  };
  useEffect(() => void (list.length === 1 && go(list[0]!)), []);

  const act = { busy, run };
  const refresh = () => (nest ? look(nest) : Promise.resolve());
  const reread = () => nest && setOrder(openOrder(nest.nest).get());
  let body;
  if (!nest)
    body = (
      <>
        <p>No wallet and no pool needed: the vault opens with its own file and passphrase.</p>
        {list.map((n) => <button key={n.nest} className="go" disabled={busy} onClick={() => go(n)}>Open {short(n.nest)}</button>)}
        <Build {...act} restore onNest={(n) => { setList(nests().filter(backupProven)); go(n); }} />
      </>
    );
  else if (!inside) body = !busy && <button className="go" onClick={() => go(nest)}>Look again</button>;
  else if (lost)
    body = (
      <div className="stack">
        <p className="error">{lost}</p>
        <label className="agree">
          <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} disabled={busy} />
          <span>I looked at the vault on BscScan, and my last order was more than 10 minutes ago.</span>
        </label>
        <button className="go" disabled={!sure || busy} onClick={() => { openOrder(nest.nest).forget(); go(nest); }}>Forget that order</button>
      </div>
    );
  else if (order) body = <OpenOrder {...act} address={address} nest={nest.nest} order={order} refresh={refresh} finish={async (_, line) => { setNote(line); await refresh(); }} />;
  else body = <FromNest key={JSON.stringify(inside, (_, v) => (typeof v === "bigint" ? String(v) : v))} {...act} address={address} nest={nest} held={{ nest: inside, prices }} reread={reread} finish={async (_, line) => { setNote(line); await refresh(); }} />;
  return (
    <Sheet title={nest ? "Your vault" : "Open a vault"} onClose={onClose} busy={busy}>
      {note && <p className="notice" role="status">{note}</p>}
      {body}
      {status}
      {nest && !busy && <p className="hint which">Vault <AddressLink address={nest.nest} /><button className="link" onClick={() => { setNest(null); setNote(null); }}>Another vault</button></p>}
    </Sheet>
  );
}
