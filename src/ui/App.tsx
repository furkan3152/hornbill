import { Component, type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { STORAGE_KEY, isOpen, onTestNet, playSmall } from "../core/config.ts";
import type { SceneName } from "../film/clips.ts";
import { NAME } from "../name.ts";
import { OLD, isOld } from "../parts.ts";
import { testKeys } from "../shelf.ts";
import { newPractice, openKeeper, player, testCopy } from "../threads/desk.ts";
import { Break } from "./Break.tsx";
import { Feedback } from "./Feedback.tsx";
import { Front, type Tale } from "./Front.tsx";
import { Guide } from "./Guide.tsx";
import type { Journey, Trip } from "./Journey.tsx";
import { See } from "./See.tsx";
import { type Shown, Stage } from "./Stage.tsx";
import { PAGES, Story } from "./Story.tsx";
import { type Way, anyAddress, isTest, useAction } from "./bits.tsx";

const loadJourney = () => import("./Journey.tsx").then((m) => m.Journey);

/** Whoever has money in a refill wallet gets to it, also while nobody else may start. */
const keepsOne = () => {
  try {
    return onTestNet() ? testKeys().length > 0 : localStorage.getItem(STORAGE_KEY) !== null;
  } catch {
    return false;
  }
};
export const IDLE: Shown = { name: "idle", loop: true };

export function App() {
  const [open, setOpen] = useState<"see" | "story" | "break" | "guide" | "feedback" | null>(null);
  const [page, setPage] = useState(0);
  const [leaf, setLeaf] = useState<SceneName>("idle");
  /** The front page shows how it goes the usual way, and then how it goes here. The rest is for whoever asks. */
  const [tale, setTale] = useState<Tale>("usual");
  const [picked, setPicked] = useState(false);
  const [going, setGoing] = useState<(Trip & { On: typeof Journey }) | null>(null);
  const [own, setOwn] = useState<Shown>(IDLE);
  const [people, setPeople] = useState<number | null>(null);
  const { doing, wrong, hush, run } = useAction();
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    /** Until somebody answers, with longer and longer breaks. */
    const count = (pause: number) => void player().then((p) => p.people()).then(setPeople, () => (t = setTimeout(count, pause, pause * 2)));
    count(5_000);
    return () => clearTimeout(t);
  }, []);

  // A new copy knows nothing of what was done on the one before it, so the page begins anew as well.
  useEffect(() => {
    if (!onTestNet()) return;
    const t = setInterval(() => void (async () => {
      const { id } = (await (await fetch("/api/test")).json()) as { id?: string };
      const mine = await testCopy();
      if (id && mine && id !== mine) location.reload();
    })().catch(() => {}), 60_000);
    void testCopy().catch(() => {});
    return () => clearInterval(t);
  }, []);

  const scene = useMemo<Shown>(() => {
    if (open === "guide") return { name: leaf, loop: true };
    if (open === "story") return { name: PAGES[page]!.scene, loop: true };
    if (open === "break") return { name: "later", loop: true };
    // Twice, so that there is time to read.
    return going ? own : { name: tale, loop: picked || tale !== "usual", rounds: 2 };
  }, [open, leaf, page, going, own, tale, picked]);
  /** What played once is over. */
  const ended = () => (going ? setOwn(IDLE) : setTale("covered"));

  /** Puts the keyboard on a button that is there again, a moment later: the page may still have to draw it. */
  const focus = (id: string) => setTimeout(() => document.getElementById(id)?.focus(), 60);
  const start = (old?: boolean) =>
    void run(onTestNet() ? "Starting the testnet" : "Opening", async () => {
      // Without it there is no proof, so nobody may pay in and find out then. Whoever has paid in already still gets to the 12 words.
      if (typeof WebAssembly === "undefined" && !mine) throw new Error("This browser has WebAssembly switched off, as some private or locked modes do. Without it no money can go into the pool or come out again. Nothing has moved. Switch it on, or open this page in another browser.");
      const [On, keeper] = await Promise.all([loadJourney(), openKeeper()]);
      const fresh = await keeper.make();
      // Test money needs no words on paper. The wallet and its pocket are made here, and the first page is the one where money moves.
      if (onTestNet() && !old && !keeper.view().address && (await keeper.keep(fresh))) await keeper.use(anyAddress());
      setGoing({ On, keeper, fresh, old });
    }).then(() => focus("start"));
  const practise = () => {
    setOpen(null);
    void run("Reading who is in the pool", async () => {
      const [On, play] = await Promise.all([loadJourney(), newPractice()]);
      const fresh = await play.make();
      await play.keep(fresh);
      await play.use(playSmall(0));
      setGoing({ On, keeper: play, play, fresh });
    }).then(() => focus("start"));
  };
  const leave = () => {
    void going?.play?.stop();
    setGoing(null);
    setOwn(IDLE);
    focus("start");
  };
  const toBreak = useCallback(() => setOpen("break"), []);
  const story = () => {
    setPage(0);
    setOpen("story");
  };
  /** Closes a page and puts the keyboard back on the button that opened it. */
  const close = (id: string) => () => {
    setOpen(null);
    focus(id);
  };

  const mine = keepsOne();
  const ready = isOpen() || mine;
  const see: Way = { text: "Look up a wallet", icon: "prints", id: "see", go: () => setOpen("see") };
  const how: Way = { text: "How it works", icon: "book", id: "story", go: story };
  const play: Way = { text: "Try it with play money", icon: "hat", go: practise };
  const mended: Way = { text: mine ? "My refill wallet" : onTestNet() ? "Start" : "Refill a wallet", icon: "pocket", go: () => start() };
  /** The way out is open to whoever has the words of a refill wallet, on any device. */
  const back: Way = { text: "I have 12 words", icon: "pocket", go: () => start(true) };
  const front = !going && open !== "story" && open !== "break" && open !== "guide";
  const note = onTestNet() ? "Test money only" : !isTest() ? undefined : ready ? "A test with real money" : "No real money yet";
  return (
    <Net>
      <Stage scene={scene} next="covered" onEnded={ended}>
        {open === "story" ? (
          <Story page={page} onPage={setPage} onBreak={toBreak} onTry={practise} onClose={close("story")} />
        ) : open === "break" ? (
          <Break onTry={practise} onClose={close("guide")} />
        ) : open === "guide" ? (
          <Guide onScene={setLeaf} onBreak={toBreak} onClose={close("guide")} />
        ) : going ? (
          <going.On {...going} onScene={setOwn} onClose={leave} />
        ) : null}
        {/* On a phone there is no room for it on the tag. */}
        {front && <p className="sky"><b>{NAME}</b>{note && <span>{note}</span>}</p>}
        {/* Plain links: the page is loaded anew, so nothing of one side is left on the other. */}
        {front && (
          <nav className="nets" aria-label="Network">
            <a href="/" aria-current={onTestNet() ? undefined : "page"}>Mainnet</a>
            <a href="/?testnet" aria-current={onTestNet() ? "page" : undefined}>Testnet</a>
          </nav>
        )}
        {front && (
          <Front
            tale={tale}
            onTale={(t) => { setTale(t); hush(); }}
            onTouch={() => setPicked(true)}
            onSee={see.go}
            people={people}
            note={note}
            way={ready ? mended : play}
            more={[...(ready && !onTestNet() ? [play] : []), how, see, { text: "Questions and risks", icon: "book", id: "guide", go: () => setOpen("guide") }, ...(ready && !onTestNet() ? [] : [...(ready ? [] : [back]), { text: "And quantum?", icon: "coat" as const, go: toBreak }]), { text: "Give feedback", icon: "book", id: onTestNet() ? "tell" : "feedback", go: () => setOpen("feedback") }]}
            doing={doing}
            wrong={wrong}
          />
        )}
      </Stage>
      {open === "feedback" && <Feedback onClose={() => setOpen(null)} />}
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
        {/* A payment goes on in its worker without the screen. */}
        <p><strong>{isOld() ? OLD : "This screen broke."}</strong> Your money is on BNB Chain, in the pool and in your wallets, not in this page. A payment that was on its way may still arrive, so look before you pay again.</p>
        <button className="patch red" onClick={() => location.reload()}>Load the page again</button>
      </div>
    );
  }
}
