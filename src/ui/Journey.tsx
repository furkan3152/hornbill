import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type Refill, isOpen, onTestNet } from "../core/config.ts";
import type { View } from "../core/keeper.ts";
import type { Practice } from "../core/practice.ts";
import { waits } from "../film/turn.ts";
import { NAME } from "../name.ts";
import type { FarKeeper } from "../threads/wire.ts";
import { IDLE } from "./App.tsx";
import { Feedback } from "./Feedback.tsx";
import { Home } from "./Home.tsx";
import { type Exit, Out } from "./Out.tsx";
import { SeeMine } from "./See.tsx";
import type { Shown } from "./Stage.tsx";
import { CENT, Panel, current, outside } from "./bits.tsx";
import { firstSize, toFill } from "./now.ts";
import { Closed, Fill, Small, Words, Working, isEmpty } from "./steps.tsx";

export interface Trip {
  keeper: FarKeeper;
  /** The same keeper when it plays with play money. */
  play?: FarKeeper<Practice>;
  /** Twelve new words, in case there is no refill wallet yet. */
  fresh: string;
  /** Somebody comes back with the words of one. */
  old?: boolean;
}
export interface Place extends Trip {
  v: View;
}

/** Everything that happens with one refill wallet: the steps to fill it, then the refills. */
export function Journey({ keeper, play, fresh, old, onScene, onClose }: Trip & { onScene: (s: Shown) => void; onClose: () => void }) {
  const v = useSyncExternalStore(keeper.watch, keeper.view, keeper.view);
  const [chosen, setSize] = useState<Refill | null>(null);
  const [open, setOpen] = useState<{ sheet: "see" } | { sheet: "out"; way?: Exit } | null>(null);
  const [telling, setTelling] = useState(false);
  const out = (way?: Exit) => setOpen({ sheet: "out", way });
  /** A step somebody went back to. */
  const [again, setAgain] = useState<"small" | "fill" | null>(null);
  /** What has just gone back to the savings. It stands on the page until something else happens. */
  const [went, setWent] = useState<string | null>(null);
  const returned = outside(v) < CENT ? went : null;
  useEffect(() => void (v.job && setWent(null)), [v.job]);
  /** Everything has just been taken out of the pool here. It counts until the money is home, or goes in again. */
  const [taken, setTaken] = useState(false);
  useEffect(() => void (taken && (v.job?.what === "start" || (!v.job && outside(v) < CENT)) && setTaken(false)), [v]);
  /** The wallet that a small one turned out to be tied to. */
  const [tied, setTied] = useState(false);
  const size = chosen ?? (v.pool ? firstSize(v) : 20);
  const at = current(v);
  useEffect(() => onScene(tied ? { name: "usual", loop: true } : IDLE), [onScene, tied]);

  /** With real money the lists, the proofs and the payment come before the films. */
  const loads = !play && !!v.address && (!!v.job || (!v.pool && !v.trouble));
  useEffect(() => (loads ? waits() : undefined), [loads]);

  // The street answers once the money has moved, never before.
  const was = useRef(v);
  useEffect(() => {
    const old = was.current;
    was.current = v;
    if (old.address === v.address && old.payments && (v.payments?.length ?? 0) > old.payments.length) onScene({ name: "covered", loop: false });
  }, [v, onScene]);

  /** This page had a wallet open. If there is none now, somebody has emptied the browser's storage. */
  const had = useRef(false);
  if (v.address) had.current = true;
  /** It was opened with words that somebody typed. Null when this browser had kept it. */
  const typed = useRef<boolean | null>(null);
  /** Only one that was made just now is empty for sure. */
  const unread = typed.current !== false && (!v.loose || !v.pool);

  const place = { keeper, v, play, fresh, old };
  const back = again && (() => setAgain(null));
  const step = () => {
    if (!v.address) return <Words {...place} gone={had.current} onTyped={(yes) => (typed.current = yes)} onClose={onClose} />;
    // Its way home runs in a sheet before this page, which stays as it is meanwhile.
    if (!play && !isOpen() && v.loose && v.pool && (v.job ? v.job.what !== "start" : !v.step) && (toFill(v) || isEmpty(v))) return <Closed v={v} returned={returned} taken={taken} onOut={() => out("back")} onWords={() => out("words")} onClose={onClose} />;
    if ((!at && !unread) || again === "small") return <Small {...place} typed={!!typed.current} onTied={setTied} onDone={() => (setAgain(null), setSize(null))} onOut={() => out()} onWords={() => out("words")} onClose={back ?? onClose} />;
    if (v.job?.what === "start") return <Working {...place} />;
    if (!v.loose || !v.pool) {
      return (
        <Panel title="Your refill wallet" onClose={onClose}>
          {v.trouble ? <p className="error" role="alert">{v.trouble}</p> : <p className="busy" role="status">Reading what is in it</p>}
          {v.trouble && v.loose && (
            <>
              {typeof WebAssembly !== "undefined" && <p>{NAME} looks again by itself. If it stays like this, your money can still come home.</p>}
              <div className="row"><button className="plain" onClick={() => out()}>Take money out</button></div>
            </>
          )}
        </Panel>
      );
    }
    if (v.sealed !== false && (again === "fill" || (toFill(v) && !taken))) return <Fill {...place} returned={returned} onDone={() => setAgain(null)} onOut={() => out()} onWords={() => out("words")} onSmall={() => setAgain("small")} onClose={back ?? onClose} />;
    return <Home {...place} taken={taken} returned={returned} size={size} setSize={setSize} onDays={() => onScene({ name: "days", loop: false })} onSee={() => setOpen({ sheet: "see" })} onOut={out} onAgain={setAgain} onClose={onClose} />;
  };
  return (
    <>
      {step()}
      {(play || onTestNet()) && <p className="ribbon">{play ? "Practice with play money" : "Testnet, no real money"} <button className="link" onClick={() => setTelling(true)}>Give feedback</button></p>}
      {telling && <Feedback play={!!play} onClose={() => setTelling(false)} />}
      {open?.sheet === "see" && <SeeMine {...place} onFinish={onClose} onClose={() => setOpen(null)} />}
      {open?.sheet === "out" && v.loose && <Out {...place} first={open.way} onBack={setWent} onTaken={() => setTaken(true)} onClose={() => setOpen(null)} onForgot={onClose} />}
    </>
  );
}
