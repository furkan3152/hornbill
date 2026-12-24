import { Component, type ReactNode, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PP_USDT, STORAGE_KEY, isOpen } from "../core/config.ts";
import type { Keeper } from "../core/keeper.ts";
import type { Practice } from "../core/practice.ts";
import { type PublicRecord, fetchPublicRecord } from "../core/record.ts";
import type { SceneName } from "../film/clips.ts";
import { Break } from "./Break.tsx";
import { Front, TALES, type Tale, type Way } from "./Front.tsx";
import { Guide } from "./Guide.tsx";
import { See } from "./See.tsx";
import { type Shown, Stage } from "./Stage.tsx";
import { PAGES, Story } from "./Story.tsx";
import { Panel, useAction } from "./bits.tsx";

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
export const IDLE: Shown = { name: "idle", loop: true };

export function App() {
  const [open, setOpen] = useState<"see" | "story" | "break" | "guide" | null>(null);
  const [page, setPage] = useState(0);
  const [leaf, setLeaf] = useState<SceneName>("idle");
  /** The front page tells its three stories one after the other, until somebody picks one. */
  const [tale, setTale] = useState<Tale>("usual");
  const [picked, setPicked] = useState(false);
  const [going, setGoing] = useState<{ keeper: Keeper; play?: Practice } | null>(null);
  const [own, setOwn] = useState<Shown>(IDLE);
  const [record, setRecord] = useState<PublicRecord | null>(null);
  const { busy, failed, run, status } = useAction();
  const reading = useRef<Promise<PublicRecord> | null>(null);
  const read = useCallback(() => (reading.current ??= fetchPublicRecord().then((r) => (setRecord(r), r), (e) => { reading.current = null; throw e; })), []);
  useEffect(() => void read().catch(() => {}), [read]);
  const people = useMemo(() => record && new Set(record.deposits.filter((d) => d.asset.toLowerCase() === PP_USDT.toLowerCase()).map((d) => d.from.toLowerCase())).size, [record]);

  const scene = useMemo<Shown>(() => {
    if (open === "guide") return { name: leaf, loop: true };
    if (open === "story") return { name: PAGES[page]!.scene, loop: true };
    if (open === "break") return { name: "later", loop: true };
    return going ? own : { name: tale, loop: picked };
  }, [open, leaf, page, going, own, tale, picked]);
  const after = TALES[(TALES.indexOf(tale) + 1) % TALES.length]!;
  /** What played once is over. */
  const ended = () => (going ? setOwn(IDLE) : setTale(after));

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
    setOwn(IDLE);
  };
  const story = () => {
    setPage(0);
    setOpen("story");
  };
  /** Closes a page and puts the keyboard back on the button that opened it. */
  const close = (id: string) => () => {
    setOpen(null);
    setTimeout(() => document.getElementById(id)?.focus());
  };

  const mine = keepsOne();
  const ready = isOpen() || mine;
  const see: Way = { text: "Look one step back", icon: "prints", id: "see", go: () => setOpen("see") };
  const how: Way = { text: "How it works", icon: "book", id: "story", go: story };
  const play: Way = { text: "Try it with play money", icon: "hat", go: practise };
  const mended: Way = { text: mine ? "My refill wallet" : "Refill a wallet", icon: "pocket", go: start };
  const front = !going && open !== "story" && open !== "break" && open !== "guide";
  return (
    <Net>
      <Stage scene={scene} next={going ? "covered" : after} onEnded={ended}>
        {open === "story" ? (
          <Story page={page} onPage={setPage} onBreak={() => setOpen("break")} onClose={close("story")} />
        ) : open === "break" ? (
          <Break next={going ? "Back to my refill" : "Try it with play money"} onTry={going ? () => setOpen(null) : practise} onClose={close("break")} />
        ) : open === "guide" ? (
          <Guide onScene={setLeaf} onClose={close("guide")} />
        ) : going ? (
          <Suspense fallback={<Panel title="Loading">{null}</Panel>}>
            <Journey {...going} onScene={setOwn} onBreak={() => setOpen("break")} onClose={leave} />
          </Suspense>
        ) : null}
        {front && (
          <Front
            tale={tale}
            onTale={(t) => { setTale(t); setPicked(true); }}
            people={people}
            note={isOpen() ? undefined : "No real money yet"}
            ways={ready ? [mended, play, see] : [play, see, how]}
            more={[...(ready ? [how] : []), { text: "Break the seal", icon: "days", id: "break", go: () => setOpen("break") }, { text: "Details and risks", icon: "book", id: "guide", go: () => setOpen("guide") }]}
            busy={busy}
            status={busy || failed ? status : null}
          />
        )}
      </Stage>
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
        <button className="patch red" onClick={() => location.reload()}>Load the page again</button>
      </div>
    );
  }
}
