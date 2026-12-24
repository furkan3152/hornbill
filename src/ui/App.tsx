import { Component, type ReactNode, type RefObject, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PP_USDT, STORAGE_KEY, isOpen } from "../core/config.ts";
import type { Keeper } from "../core/keeper.ts";
import type { Practice } from "../core/practice.ts";
import { type PublicRecord, fetchPublicRecord } from "../core/record.ts";
import type { Flight, Scene, SceneState } from "../scene/scene.ts";
import { Break, breakScene } from "./Break.tsx";
import { Guide } from "./Guide.tsx";
import { See } from "./See.tsx";
import { Stage } from "./Stage.tsx";
import { Story, storyScene } from "./Story.tsx";
import { Name, Panel, useAction } from "./bits.tsx";

const loadJourney = () => import("./Journey.tsx");
const Journey = lazy(() => loadJourney().then((m) => ({ default: m.Journey })));

/** Whoever has money in a refill wallet gets to it, also while nobody else may start. */
const keepsOne = () => {
  try {
    return localStorage.getItem(STORAGE_KEY) !== null;
  } catch {
    return false;
  }
};
const FRONT: Omit<SceneState, "flock"> = { after: 0, mine: false, home: true, figs: 0, trail: null, mist: 2 };
const POOLED = { ...FRONT, mine: true, mist: 3 } as const;
/** The front page tells the story by itself, over and over: the straight way, the way through the pool, and what time does to both. In milliseconds. */
const USUAL = "The usual refill. One step back: your savings.";
const OURS = "With Hornbill. One step back: a crowd.";
const LATER = "One day quantum computers may lift the mist. Your nest stays walled up.";
const LOOP: { state: typeof FRONT; flight?: Flight; says?: string; dusk?: boolean; ms: number }[] = [
  { state: FRONT, ms: 3_000 },
  { state: { ...FRONT, figs: 1, trail: "nest" }, flight: "straight", says: USUAL, ms: 10_000 },
  { state: FRONT, ms: 1_500 },
  { state: POOLED, flight: "in", says: OURS, ms: 4_500 },
  { state: { ...POOLED, after: 6 }, says: OURS, ms: 3_000 },
  { state: { ...POOLED, after: 6, figs: 1, trail: "pool" }, flight: "refill", says: OURS, ms: 11_000 },
  { state: { ...POOLED, after: 6, figs: 1, trail: "pool", later: 99 }, dusk: true, says: LATER, ms: 12_000 },
];
function useLoop(on: boolean, scene: RefObject<Scene | null>) {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!on || matchMedia("(prefers-reduced-motion: reduce)").matches) return setN(0);
    const { flight, dusk, ms } = LOOP[n]!;
    if (dusk) scene.current?.turn();
    if (flight) void scene.current?.fly(flight);
    const t = setTimeout(() => setN((n + 1) % LOOP.length), ms);
    return () => clearTimeout(t);
  }, [on, n, scene]);
  return LOOP[n]!;
}

export function App() {
  const scene = useRef<Scene | null>(null);
  const [open, setOpen] = useState<"see" | "story" | "break" | "guide" | null>(null);
  const [page, setPage] = useState(0);
  /** How many of the made-up people the attack has found, once it has begun. */
  const [found, setFound] = useState<number>();
  const [going, setGoing] = useState<{ keeper: Keeper; play?: Practice } | null>(null);
  const [own, setOwn] = useState<SceneState | null>(null);
  const [record, setRecord] = useState<PublicRecord | null>(null);
  const { busy, failed, run, status } = useAction();
  const reading = useRef<Promise<PublicRecord> | null>(null);
  const read = useCallback(() => (reading.current ??= fetchPublicRecord().then((r) => (setRecord(r), r), (e) => { reading.current = null; throw e; })), []);
  useEffect(() => void read().catch(() => {}), [read]);
  const flock = useMemo(() => record && new Set(record.deposits.filter((d) => d.asset.toLowerCase() === PP_USDT.toLowerCase()).map((d) => d.from.toLowerCase())).size, [record]);
  const front = useLoop(!going && open !== "story" && open !== "break", scene);
  const state = useMemo<SceneState>(() => (open === "story" ? storyScene(page, flock) : open === "break" ? breakScene(found) : (own ?? { flock, ...front.state })), [open, page, found, flock, own, front]);

  const real = useRef<Keeper | null>(null);
  const start = () =>
    void run("Opening", async () => {
      real.current ??= (await import("../live.ts")).openKeeper();
      setGoing({ keeper: real.current });
    });
  const practise = () => {
    setOpen(null);
    void run("Reading who is in the pool", async () => {
      const [{ createPractice }, record] = await Promise.all([import("../core/practice.ts"), read(), loadJourney()]);
      const play = createPractice({ record });
      setGoing({ keeper: play, play });
    });
  };
  const leave = () => {
    going?.play?.stop();
    setGoing(null);
    setOwn(null);
  };
  const story = () => {
    setPage(0);
    setOpen("story");
  };
  const attack = () => {
    setFound(undefined);
    setOpen("break");
  };
  /** Closes a panel and puts the keyboard back on the button that opened it. */
  const close = (id: string) => () => {
    setOpen(null);
    setTimeout(() => document.getElementById(id)?.focus());
  };
  const mine = keepsOne();
  const ready = isOpen() || mine;
  return (
    <Net>
      <Stage state={state} scene={scene}>
        <Creatures scene={scene} onGuide={() => setOpen("guide")} />
        <p className="bar">
          <span className="wordmark"><Name /></span>
          <button className="tag" aria-label="Details and risks" onClick={() => setOpen("guide")}><i aria-hidden="true" /><span>Details<span> and risks</span></span></button>
          {going && <button className="tag leave" onClick={leave}>Leave</button>}
        </p>
        {open === "story" ? (
          <Story scene={scene} onPage={setPage} onBreak={attack} onClose={close("story")} />
        ) : open === "break" ? (
          <Break onFound={setFound} onTry={practise} onClose={close("break")} />
        ) : going ? (
          <Suspense fallback={<Panel title="Loading">{null}</Panel>}>
            <Journey {...going} flock={flock} scene={scene} onScene={setOwn} onClose={leave} />
          </Suspense>
        ) : (
          <>
            <header className="hero">
              <h1>They see your pocket. Not your nest.</h1>
              <p>Hornbill refills your small wallet from a shared pool, so that one step back nobody finds your savings. The link is sealed against quantum computers too.</p>
              {!isOpen() && <p className="paper">In testing: no real money yet</p>}
            </header>
            <div className="saying">{busy || failed || !front.says ? status : <p key={front.says} aria-hidden="true">{front.says}</p>}</div>
            <nav className={`plank front ${ready ? "five" : ""}`} aria-label="Start">
              {ready && <button className="next" disabled={busy} onClick={start}>{mine ? "My refill wallet" : "Start"}</button>}
              <button className={ready ? "" : "next"} disabled={busy} onClick={practise}>Try it with play money</button>
              <button onClick={() => setOpen("see")}>What do they see?</button>
              <button id="break" onClick={attack}>Break the seal</button>
              <button id="story" onClick={story}>How it works</button>
            </nav>
          </>
        )}
      </Stage>
      {open === "guide" && <Guide onClose={() => setOpen(null)} />}
      {open === "see" && <See onClose={() => setOpen(null)} onTry={practise} />}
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
        <p><strong>This screen broke. Your money did not move.</strong> It is on BNB Chain, in the pool and in your wallets, not in this page.</p>
        <button className="go" onClick={() => location.reload()}>Load the page again</button>
      </div>
    );
  }
}

const CRIES = ["Kraa! Everyone down here heard that.", "I only carry pocket money.", "The nest? What nest?", "In a crowd I am hard to pick out."];

/** The parts of the forest that answer when pressed: the bird, the light in the sky, the two on the tower. */
function Creatures({ scene, onGuide }: { scene: RefObject<Scene | null>; onGuide: () => void }) {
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
      <button className="spot bird" aria-label="The bird" onClick={() => { if (!scene.current?.squawk()) return; setSaid((n) => (n + 1) % CRIES.length); setOn(true); }} />
      <button className="spot deck" tabIndex={-1} aria-hidden="true" title="Details and risks" onClick={onGuide} />
      <p className="says" role="status">{on && <span key={said}>{CRIES[said]}</span>}</p>
    </div>
  );
}
