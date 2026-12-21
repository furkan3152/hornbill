import { Suspense, lazy, useEffect, useState } from "react";
import type { Address } from "viem";
import { type Provider, type Wallet, connect, findWallets } from "../wallet.ts";
import { Landing } from "./Landing.tsx";
import { short, useAction } from "./bits.tsx";

/** Brings the proving code, which the front page does not need. */
const loadAccount = () => import("./Account.tsx");
const Account = lazy(() => loadAccount().then((m) => ({ default: m.Account })));

export function App() {
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [choosing, setChoosing] = useState(false);
  const [who, setWho] = useState<{ address: Address; provider: Provider } | null>(null);
  const { busy, run, status } = useAction();
  useEffect(() => findWallets(setWallets), []);

  const pick = (w: Wallet) =>
    run("Waiting for your wallet", async () => {
      const address = await connect(w);
      w.provider.on?.("accountsChanged", () => location.reload());
      w.provider.on?.("chainChanged", () => location.reload());
      setWho({ address, provider: w.provider });
      setChoosing(false);
      scrollTo(0, 0);
    });

  return (
    <>
      <header className="top">
        <div className="wrap">
          <a className="name" href="/">Unlisted</a>
          {who ? <span className="who">{short(who.address)}</span> : <button onClick={() => setChoosing(true)}>Connect wallet</button>}
        </div>
      </header>
      {choosing && !who && (
        <div className="chooser" role="dialog" aria-label="Choose a wallet">
          <div className="wrap">
            {wallets.length === 0 && <p>No wallet found in this browser. On a phone, open this page inside your wallet’s own browser.</p>}
            {wallets.map((w) => (
              <button key={w.name} disabled={busy} onClick={() => void pick(w)}>
                {w.icon?.startsWith("data:image/") && <img src={w.icon} alt="" width="20" height="20" />}
                {w.name}
              </button>
            ))}
            <button className="quiet" onClick={() => setChoosing(false)}>Close</button>
            {status}
          </div>
        </div>
      )}
      {who ? <Suspense fallback={<main className="wrap narrow"><p className="busy">Loading</p></main>}><Account key={who.address} {...who} /></Suspense> : <Landing onStart={() => { setChoosing(true); void loadAccount(); scrollTo(0, 0); }} />}
      <footer className="wrap">
        <p>Unlisted has no accounts. It is experimental software and not investment advice.</p>
      </footer>
    </>
  );
}
