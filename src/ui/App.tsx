import { type RefObject, Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import type { Address } from "viem";
import { PP_USDT, factory } from "../core/config.ts";
import { fetchPublicRecord } from "../core/record.ts";
import type { Scene, SceneState } from "../scene/scene.ts";
import { type Provider, type Wallet, connect, findWallets } from "../wallet.ts";
import { Guide } from "./Guide.tsx";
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
  const [open, setOpen] = useState<"wallets" | "lookup" | "story" | "guide" | null>(null);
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
        <Creatures scene={scene} />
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
            <Creatures scene={scene} onGuide={() => setOpen("guide")} />
            <header className="hero">
              <h1 aria-label="Hornbill">{[..."Hornbill"].map((l, i) => <span key={i} aria-hidden="true" className={i > 3 ? "bill" : ""} style={{ animationDelay: `${0.25 + i * 0.07}s` }}>{l}</span>)}</h1>
              <p className="tagline">Save in US Treasury bills, out of sight.</p>
              {factory() ? <p>Your wallet sits in the open. Your savings don’t have to.</p> : <p className="unfinished">Not finished: no nests on BNB Chain yet. For now you can put in, earn interest and take back in public.</p>}
            </header>
            <button className="guide-tag" onClick={() => setOpen("guide")}><i aria-hidden="true" />How it works</button>
            <nav className="plank" aria-label="Start">
              <button className="next" onClick={start}>Start saving</button>
              <button id="watch" onClick={story}>Watch the story</button>
              <button onClick={() => setOpen("lookup")}>Look up a wallet</button>
            </nav>
          </>
        )}
      </Stage>
      {open === "guide" && <Guide onClose={() => setOpen(null)} />}
      {open === "lookup" && <Lookup onClose={() => setOpen(null)} />}
      {open === "wallets" && <Wallets onClose={() => setOpen(null)} onStory={story} onLookup={() => setOpen("lookup")} onPick={(w) => { setWho(w); setOpen(null); }} />}
    </>
  );
}

const CRIES = ["Kraa! Everyone down here heard that.", "In the mist I am only a shape.", "Every new bird makes the mist thicker.", "I wall up my nest and leave one slit."];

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
      {onGuide && <button className="spot deck" tabIndex={-1} aria-hidden="true" title="The birdwatchers’ notebook" onClick={onGuide} />}
      <p className="says" role="status">{on && <span key={said}>{CRIES[said]}</span>}</p>
    </div>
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
