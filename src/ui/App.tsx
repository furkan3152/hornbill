import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import type { Address } from "viem";
import { PP_USDT, factory } from "../core/config.ts";
import { fetchPublicRecord } from "../core/record.ts";
import type { Scene, SceneState } from "../scene/scene.ts";
import { type Provider, type Wallet, connect, findWallets } from "../wallet.ts";
import { Below } from "./Below.tsx";
import { Lookup } from "./Lookup.tsx";
import { Stage } from "./Stage.tsx";
import { Story, storyScene } from "./Story.tsx";
import { Name, Sheet, useAction } from "./bits.tsx";

/** Brings the proving code, which the front page does not need. */
const loadAccount = () => import("./Account.tsx");
const Account = lazy(() => loadAccount().then((m) => ({ default: m.Account })));

export interface Who {
  address: Address;
  provider: Provider;
}

export function App() {
  const scene = useRef<Scene | null>(null);
  const [open, setOpen] = useState<"wallets" | "lookup" | "story" | null>(null);
  const [page, setPage] = useState(0);
  const [who, setWho] = useState<Who | null>(null);
  const [own, setOwn] = useState<Omit<SceneState, "flock"> | null>(null);
  const [flock, setFlock] = useState<number | null>(null);
  useEffect(() => {
    fetchPublicRecord()
      .then((r) => setFlock(new Set(r.deposits.filter((d) => d.asset.toLowerCase() === PP_USDT.toLowerCase()).map((d) => d.from.toLowerCase())).size))
      .catch(() => {});
  }, []);
  const state = useMemo<SceneState>(() => (open === "story" ? storyScene(page, flock) : { flock, mine: 0, home: true, nest: "bare", mist: 1, ...own }), [open, page, flock, own]);

  const story = () => {
    setPage(0);
    setOpen("story");
  };
  const start = () => {
    setOpen("wallets");
    void loadAccount();
  };
  if (who)
    return (
      <Stage state={state} scene={scene}>
        <Suspense fallback={<p className="busy hud-note">Loading</p>}>
          <Account key={who.address} {...who} scene={scene} setOwn={setOwn} onLeave={() => { setWho(null); setOwn(null); }} />
        </Suspense>
      </Stage>
    );
  return (
    <>
      <Stage state={state} scene={scene}>
        {open === "story" ? (
          <Story flock={flock} scene={scene} onPage={setPage} onStart={start} onClose={() => { setOpen(null); setTimeout(() => document.getElementById("watch")?.focus()); }} />
        ) : (
          <>
            <header className="hero">
              <h1><Name /></h1>
              <p className="tagline">Save in US Treasury bills, out of sight.</p>
              {factory() ? <p>Your wallet sits in the open. Your savings don’t have to.</p> : <p className="unfinished">Not finished: the nest is not on BNB Chain yet. Today you can only put in, earn interest and take back in public.</p>}
            </header>
            <a className="more" href="#how">How it works ↓</a>
            <nav className="plank" aria-label="Start">
              <button className="next" onClick={start}>Start saving</button>
              <button id="watch" onClick={story}>Watch the story</button>
              <button onClick={() => setOpen("lookup")}>Look up a wallet</button>
            </nav>
          </>
        )}
      </Stage>
      {open !== "story" && <Below />}
      {open === "lookup" && <Lookup onClose={() => setOpen(null)} />}
      {open === "wallets" && <Wallets onClose={() => setOpen(null)} onStory={story} onLookup={() => setOpen("lookup")} onPick={(w) => { setWho(w); setOpen(null); scrollTo(0, 0); }} />}
    </>
  );
}

function Wallets({ onPick, onClose, onStory, onLookup }: { onPick: (w: Who) => void; onClose: () => void; onStory: () => void; onLookup: () => void }) {
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [waited, setWaited] = useState(false);
  const [copied, setCopied] = useState(false);
  const { busy, run, status } = useAction();
  useEffect(() => findWallets(setWallets), []);
  useEffect(() => {
    const t = setTimeout(() => setWaited(true), 500);
    return () => clearTimeout(t);
  }, []);
  const pick = (w: Wallet) =>
    run("Waiting for your wallet", async () => {
      const address = await connect(w);
      w.provider.on?.("accountsChanged", () => location.reload());
      w.provider.on?.("chainChanged", () => location.reload());
      onPick({ address, provider: w.provider });
    });
  return (
    <Sheet title="Choose your wallet" onClose={onClose} busy={busy}>
      {wallets.length === 0 && waited && (
        <div className="stack">
          <p>No wallet found in this browser. On a computer, add a wallet extension and reload. On a phone, open this page inside your wallet’s own browser.</p>
          <button className="go" onClick={() => void navigator.clipboard.writeText(location.href).then(() => setCopied(true), () => {})}>{copied ? "Copied" : "Copy this page’s link"}</button>
          <p>You need no wallet for these:</p>
          <button className="plain" onClick={onStory}>Watch the story</button>
          <button className="plain" onClick={onLookup}>Look up a wallet</button>
        </div>
      )}
      <div className="stack">
        {wallets.map((w) => (
          <button key={w.name} className="go wallet" disabled={busy} onClick={() => void pick(w)}>
            {w.icon?.startsWith("data:image/") && <img src={w.icon} alt="" width="20" height="20" />}
            {w.name}
          </button>
        ))}
      </div>
      {status}
    </Sheet>
  );
}
