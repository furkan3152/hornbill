import { Component, type ReactNode, type RefObject, Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import type { Address } from "viem";
import { PP_USDT, isOpen } from "../core/config.ts";
import { fetchPublicRecord } from "../core/record.ts";
import type { Scene, SceneState } from "../scene/scene.ts";
import { type Provider, type Wallet, connect, findWallets, nothingWaits } from "../wallet.ts";
import { Guide } from "./Guide.tsx";
import { Lookup } from "./Lookup.tsx";
import { Stage } from "./Stage.tsx";
import { Story, storyScene } from "./Story.tsx";
import { Name, Sheet, useAction } from "./bits.tsx";

/** Brings the proving code, which the front page does not need. */
const loadAccount = () => import("./Account.tsx");
const Account = lazy(() => loadAccount().then((m) => ({ default: m.Account })));
const Rescue = lazy(() => import("./Rescue.tsx").then((m) => ({ default: m.Rescue })));

export interface Who {
  address: Address;
  provider: Provider;
}

export function App() {
  const scene = useRef<Scene | null>(null);
  const [open, setOpen] = useState<"wallets" | "lookup" | "story" | "guide" | "nest" | null>(null);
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
  const rescue = open === "nest" && <Suspense fallback={null}><Rescue address={who?.address} onClose={() => setOpen(null)} /></Suspense>;
  if (who)
    return (
      <Net>
      <Stage state={state} scene={scene}>
        <Creatures scene={scene} />
        <Suspense fallback={<p className="busy hud-note">Loading</p>}>
          <Account key={who.address} {...who} scene={scene} setOwn={setOwn} onNest={() => setOpen("nest")} onLeave={() => { setWho(null); setOwn(null); }} />
        </Suspense>
        {rescue}
      </Stage>
      </Net>
    );
  return (
    <Net>
      <Stage state={state} scene={scene}>
        {open === "story" ? (
          <Story flock={flock} scene={scene} onPage={setPage} onStart={start} onClose={() => { setOpen(null); setTimeout(() => document.getElementById("watch")?.focus()); }} />
        ) : (
          <>
            <Creatures scene={scene} onGuide={() => setOpen("guide")} />
            <header className="hero">
              <h1 aria-label="Hornbill">{[..."Hornbill"].map((l, i) => <span key={i} aria-hidden="true" className={i > 3 ? "bill" : ""} style={{ animationDelay: `${0.25 + i * 0.07}s` }}>{l}</span>)}</h1>
              <p className="tagline">Anyone who knows your wallet can see what you own.</p>
              <p>Put USDT into a pool many people share. Your savings come out in a separate vault that is not openly tied to your wallet.</p>
              {!isOpen() && <p className="unfinished">Still in testing: please do not put money in yet.</p>}
            </header>
            <button className="guide-tag" onClick={() => setOpen("guide")}><i aria-hidden="true" />Details and risks</button>
            <nav className="plank" aria-label="Start">
              <button id="watch" className={isOpen() ? "" : "next"} onClick={story}>See how it works<small>one minute, no wallet</small></button>
              <button onClick={() => setOpen("lookup")}>Look up a wallet<small>see what anyone sees</small></button>
              <button className={isOpen() ? "next" : ""} onClick={start}>Start saving<small>needs a wallet</small></button>
            </nav>
          </>
        )}
      </Stage>
      {open === "guide" && <Guide onClose={() => setOpen(null)} />}
      {open === "lookup" && <Lookup onClose={() => setOpen(null)} onStory={story} />}
      {open === "wallets" && <Wallets onClose={() => setOpen(null)} onStory={story} onLookup={() => setOpen("lookup")} onPick={(w) => { setWho(w); setOpen(null); }} onNest={() => setOpen("nest")} />}
      {rescue}
    </Net>
  );
}

/** Catches a screen that breaks, so that nobody faces an empty page and fears for their money. */
class Net extends Component<{ children: ReactNode }, { broken: boolean }> {
  state = { broken: false };
  static getDerivedStateFromError = () => ({ broken: true });
  render() {
    if (!this.state.broken) return this.props.children;
    return (
      <div className="fallen" role="alert">
        <p><strong>This screen broke. Your money did not move.</strong> It is on BNB Chain, in the pool and in your vault, not in this page.</p>
        <button className="go" onClick={() => location.reload()}>Load the page again</button>
      </div>
    );
  }
}

const CRIES = ["Kraa! Everyone down here heard that.", "In a crowd I am hard to pick out.", "The more of us, the harder it gets.", "I wall up my nest and leave one slit."];

/** The parts of the forest that answer when pressed: your bird, the light in the sky, the birdwatchers. */
function Creatures({ scene, onGuide }: { scene: RefObject<Scene | null>; onGuide?: () => void }) {
  const [said, setSaid] = useState(-1);
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!on) return;
    const t = setTimeout(() => setOn(false), 3200);
    return () => clearTimeout(t);
  }, [on, said]);
  return (
    <div className="creatures">
      <button className="spot sun" aria-label="Change the time of day" title="Change the time of day" onClick={() => scene.current?.turn()} />
      <button className="spot bird" aria-label="Your bird" onClick={() => { scene.current?.squawk(); setSaid((n) => (n + 1) % CRIES.length); setOn(true); }} />
      {onGuide && <button className="spot deck" tabIndex={-1} aria-hidden="true" title="Details and risks" onClick={onGuide} />}
      <p className="says" role="status">{on && <span key={said}>{CRIES[said]}</span>}</p>
    </div>
  );
}

function Wallets({ onPick, onClose, onStory, onLookup, onNest }: { onNest: () => void; onPick: (w: Who) => void; onClose: () => void; onStory: () => void; onLookup: () => void }) {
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
      // Every step checks account and network again before it sends, so this can wait for a transaction that is out.
      const reload = () => (nothingWaits() ? location.reload() : void setTimeout(reload, 1000));
      w.provider.on?.("accountsChanged", reload);
      w.provider.on?.("chainChanged", reload);
      onPick({ address, provider: w.provider });
    });
  return (
    <Sheet title="Choose your wallet" onClose={onClose} busy={busy}>
      {wallets.length === 0 && waited && (
        <div className="stack">
          <p>No wallet found in this browser. On a computer, add a wallet extension and reload. On a phone, open this page inside your wallet’s own browser.</p>
          <button className="go" onClick={() => void navigator.clipboard.writeText(location.href).then(() => setCopied(true), () => {})}>{copied ? "Copied" : "Copy this page’s link"}</button>
          <p>You need no wallet for these:</p>
          <a className="plain" href="/demo.mp4" target="_blank" rel="noreferrer">Watch the app in use</a>
          <button className="plain" onClick={onStory}>See how it works</button>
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
      <p className="hint">Only here for what is in your vault? That needs no wallet.<button className="link" disabled={busy} onClick={onNest}>Open a vault file</button></p>
      {status}
    </Sheet>
  );
}
