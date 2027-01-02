import { useEffect, useRef, useState } from "react";
import type { Hex } from "viem";
import { FAR, LEAST_IN, LINKED, REFILLS, type Refill, UNREAD, onTestNet } from "../core/config.ts";
import type { Attempt } from "../core/spend.ts";
import { NAME } from "../name.ts";
import { remind } from "../remind.ts";
import { Crowd, Deal } from "./Deal.tsx";
import type { Place } from "./Journey.tsx";
import type { Exit } from "./Out.tsx";
import { CENT, Choices, FeeTo, Links, Panel, Pays, Sheet, TxLink, type Way, brief, cents, current, inside, outside, same, short } from "./bits.tsx";
import { Icon } from "./icons.tsx";
import { type Act, type Moment, awaited, before, read, sayNow, underWay } from "./now.ts";

const ONE = 10n ** 18n;

/** The refills: how many people one can hide behind, and the next step. */
export function Home({ keeper, v, play, taken, returned, size: chosen, setSize, onDays, onSee, onOut, onAgain, onClose }: Place & { /** Everything has just been taken out of the pool. */ taken?: boolean; /** What has just gone back to the savings. */ returned: string | null; size: Refill; setSize: (r: Refill) => void; /** Days go by. */ onDays: () => void; onSee: () => void; onOut: (way?: Exit) => void; onAgain: (step: "small" | "fill") => void; onClose: () => void }) {
  /** What the page warns of before it pays. It keeps the place it has warned of. */
  const [asking, setAsking] = useState<{ why: "high" | "early" | "unread"; place: number } | null>(null);
  const [skipping, setSkipping] = useState(false);
  /** Until the page knows how a refill ended. */
  const [paying, setPaying] = useState(false);
  /** The refill that has just come in. */
  const [came, setCame] = useState<Moment["came"]>(null);
  const open = underWay(v);
  /** This page only ever tries it again as it was. */
  const late = awaited(v);
  const size = late && !late.home ? (Number(BigInt(late.usdt) / ONE) as Refill) : chosen;
  const moment = { size, now: Date.now() / 1000, play: !!play, test: onTestNet(), came, skipping, paying, taken };
  const { c, reach, high, early, spent, meanwhile, going, busy, draw, from, days, worth, payable } = read(v, moment);
  const say = sayNow(v, moment);
  const [tries, setTries] = useState(0);
  /** The day that is in the file for the calendar. */
  const [saved, setSaved] = useState(0);
  useEffect(() => {
    if (!draw) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    void keeper.plan(from!).then((done) => done || (t = setTimeout(() => setTries(tries + 1), 3_000)));
    return () => clearTimeout(t);
  }, [draw, tries]);
  // One that had not shown up may arrive later, by itself.
  const hoped = useRef<{ a: Attempt; had: Hex[] | null } | null>(null);
  useEffect(() => {
    const [a, h] = [open, hoped.current];
    if (a) {
      const again = h && same(h.a.to, a.to) && h.a.usdt === a.usdt && h.a.input === a.input;
      return void (hoped.current = again ? h : { a, had: v.payments && v.payments.map((p) => p.hash) });
    }
    // The payments are read again after it is known that this one is no longer open.
    if (!h || !v.payments) return;
    hoped.current = null;
    const usdt = BigInt(h.a.usdt);
    const it = v.payments.find((p) => p.to && same(p.to, h.a.to) && p.usdt > usdt - CENT && p.usdt < usdt + CENT && (h.had ? !h.had.includes(p.hash) : p.time > h.a.at - 60));
    if (it) setCame({ usdt: Number(usdt / ONE), home: h.a.home });
  }, [open, v.payments]);
  const refill = async (anyway?: boolean) => {
    const easy = high ? c?.place : undefined;
    setAsking(null);
    setCame(null);
    // What is left afterwards must not choose another one.
    setSize(size);
    setPaying(true);
    const done = await keeper.refill(size, anyway, v.open);
    setPaying(false);
    if (done) setCame({ usdt: size, easy });
    else if (keeper.view().trouble === UNREAD) setAsking({ why: "unread", place: 0 });
  };
  const warn = (why: "high" | "early") => setAsking({ why, place: c!.place });
  /** Never past a warning. */
  const guarded = () => (high ? warn("high") : early ? warn("early") : void refill());
  const skip = async () => {
    setSkipping(true);
    setCame(null);
    onDays();
    // As long as the sun goes up and down in the street.
    await new Promise((r) => setTimeout(r, 2_300));
    await play!.skip(days);
    setSkipping(false);
  };

  const ways: Record<Act, () => Way> = {
    pay: () => ({ text: `Refill ${size} USDT`, icon: "pocket", pays: true, off: !payable, go: guarded }),
    retry: () => ({ text: "Try the same again", icon: "pocket", pays: true, off: busy || !c, go: guarded }),
    // Against the page's advice. With play money there is nothing to gain from it.
    anyway: () => ({ text: spent ? "Refill this one anyway" : "Refill now anyway", icon: "pocket", off: busy || !c || size > reach, go: () => warn(high ? "high" : "early") }),
    instead: () => {
      const { smaller } = read(v, moment);
      return { text: `Take ${smaller} instead`, icon: "pocket", off: busy, go: () => setSize(smaller!) };
    },
    pass: () => ({ text: days === 1 ? "Skip a day" : early ? `Skip ${days} days` : "Skip a week", icon: "days", off: busy, go: () => void skip() }),
    remind: () => ({ text: "Remind me", icon: "days", go: () => (remind(v.small.at(-1)!.day!), setSaved(v.small.at(-1)!.day!)) }),
    small: () => ({ text: "Take a new small wallet", icon: "pocket", off: busy, go: () => onAgain("small") }),
    fill: () => ({ text: v.loose!.usdt >= BigInt(LEAST_IN) * ONE ? "Put it in the pool" : v.loose!.usdt > CENT || reach >= REFILLS[0] ? "Pay in more" : "Pay in again", icon: "pocket", off: busy, go: () => onAgain("fill") }),
    again: () => ({ text: "Send it again", icon: "pocket", pays: true, off: busy, go: () => void keeper.start() }),
    on: () => ({ text: "Go on", icon: "pocket", go: () => setCame(null) }),
    see: () => ({ text: "What do they see?", icon: "prints", go: onSee }),
    // What comes out next is another payment than the one that has just come in.
    out: () => ({ text: "Take money out", icon: "house", off: skipping, go: () => (setCame(null), onOut()) }),
    back: () => ({ text: outside(v) - v.loose!.usdt > CENT ? "Finish it" : "Send it back", icon: "house", off: busy, go: () => onOut("back") }),
    refused: () => ({ text: "Take it out", icon: "house", off: busy, go: () => onOut("public") }),
  };
  const tx = say.tx && <> <TxLink hash={say.tx}>Look at it</TxLink></>;
  const next = say.next && ways[say.next]();
  const idle = !going && !skipping;
  const linked = !!v.trouble?.endsWith(LINKED);
  /** The refills are what this page is about right now. */
  const refills = idle && !came && !late && !linked && reach >= REFILLS[0];
  /** How many would be suspected before this person. */
  const shown = refills && size <= reach && !!c;
  const also: Act[] = refills && ![say.next, ...say.also].includes("small") ? [...say.also, "small"] : say.also;
  return (
    <>
      <Panel title={say.title} onClose={onClose}>
        <Deal
          savings={shown || (came && !came.home) ? ((came ? came.easy : high) ? { eye: "open", more: "Easy to guess" } : { eye: "shut", sum: "•••" }) : { more: inside(v).length ? "Paid in" : undefined }}
          pool={{
            sum: v.unread && worth === 0n ? "?" : brief(worth),
            more: shown ? <Crowd n={c!.place - 1} need={FAR - 1} /> : undefined,
          }}
          pocket={{ sum: v.holds ? brief(v.holds.usdt) : "…", more: `${meanwhile ? "New small wallet" : "Small wallet"} ${short(current(v)!)}`, lit: !!came && !came.home }}
          first="done"
          pays={came && !came.home ? String(came.usdt) : refills || going ? String(size) : undefined}
          second={going ? "moves" : came && !came.home ? "done" : say.next === "pay" ? "next" : "wait"}
        />
        {refills && <Choices legend="Refill, in USDT" name="size" options={REFILLS.map((r) => ({ value: r, label: String(r) }))} value={size} onChange={setSize} disabled={busy} />}
        {refills && size <= reach && (shown ? (
          <p className={`total ${high ? "" : "fine"}`} aria-live="polite"><b>{before(c!.place)}</b>{" "}
            <span>{`${c!.place === 2 ? "looks" : "look"} more likely than you to have sent this refill. ${high ? `You would stand out. It takes at least ${FAR - 1}.` : "You blend in at a glance, not for somebody who studies the pool."}`}</span></p>
        ) : !v.unread && <p className="busy" role="status">Counting whom you can hide behind</p>)}
        {idle && returned && <p className="notice" role="status">{returned}</p>}
        {idle && v.trouble ? <p className="error" role="alert"><span>{v.trouble}</span>{tx} <button className="link" onClick={() => void keeper.hush()}>Close</button></p> : say.text && <p role="status"><span>{say.text}</span>{tx}</p>}
        {idle && say.next === "remind" && saved === v.small.at(-1)!.day && <p className="notice" role="status">Open the saved file {NAME.toLowerCase()}.ics to put it into your calendar.</p>}
        {idle && <FeeTo v={v} />}
        {idle && !came && say.asides.map((a) => {
          const way = a.act && ways[a.act]();
          return <p key={a.text} className="sum">{a.tx ? <TxLink hash={a.tx}>{a.text}</TxLink> : a.text}{a.sum !== undefined && <>: <b>{`${cents(a.sum)} USDT`}</b></>} {way && <button className="link" disabled={way.off} onClick={way.go}>{way.text}</button>}</p>;
        })}
        <nav className="ways" aria-label="Your wallet">
          {/* Each step is a button of its own, so that a press that began on one never ends on another when a new count comes in. */}
          {next && <Pays key={next.text} className={`patch ${say.plain || say.next === "pass" || say.next === "anyway" ? "" : "red"}`} sleeps={next.pays} off={next.off} go={next.go}><Icon name={next.icon} /><span>{next.text}</span></Pays>}
          {idle && <Links of={also.map((a) => ways[a]())} />}
        </nav>
      </Panel>
      {asking && (
        <Sheet title={asking.why === "high" ? "You would be easy to pick out" : asking.why === "early" ? "Too early" : "Its history could not be read"} onClose={() => setAsking(null)}>
          <p>{asking.why === "early" ? `Whoever knows ${NAME} looks for refills on the first day it says go. In our test they named the right wallet in 95% of those, and in about half to two thirds on a random day. A refill stays on the chain for good.` : asking.why === "high" ? `${asking.place === 1 ? "Nobody else" : `Only ${before(asking.place)}`} would be suspected before you, so whoever looks closely gets to you ${asking.place === 1 ? "at once" : "soon"}. And a refill stays on the chain for good. ${spent ? "Waiting does not change that here. Better take a new small wallet." : from === null ? "Waiting alone may not change that." : `Better wait until there are at least ${FAR - 1}.`}` : UNREAD}</p>
          {onTestNet() && <p className="hint">This is test money, so go on and see how it works.</p>}
          <div className="row">
            <Pays className={onTestNet() ? "go" : "plain"} sleeps go={() => void refill(asking.why === "unread")}>Refill anyway</Pays>
            <button className={onTestNet() ? "plain" : "go"} onClick={() => setAsking(null)}>{asking.why === "high" && (spent || from === null) ? "Not now" : "Wait"}</button>
          </div>
        </Sheet>
      )}
    </>
  );
}
