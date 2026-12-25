import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type Refill, firstRefill } from "../core/config.ts";
import type { View } from "../core/keeper.ts";
import type { Practice } from "../core/practice.ts";
import { waits } from "../film/turn.ts";
import { NAME } from "../name.ts";
import type { FarKeeper } from "../threads/wire.ts";
import { IDLE } from "./App.tsx";
import { Home } from "./Home.tsx";
import { type Exit, Out } from "./Out.tsx";
import { SeeMine } from "./See.tsx";
import type { Shown } from "./Stage.tsx";
import { Panel, current, inside, same } from "./bits.tsx";
import { Fill, Small, Words, Working } from "./steps.tsx";

export interface Trip {
  keeper: FarKeeper;
  /** The same keeper when it plays with play money. */
  play?: FarKeeper<Practice>;
  /** Twelve new words, in case there is no refill wallet yet. */
  fresh: string;
}
export interface Place extends Trip {
  v: View;
}

/** Everything that happens with one refill wallet: the steps to fill it, then the refills. */
export function Journey({ keeper, play, fresh, onScene, onClose }: Trip & { onScene: (s: Shown) => void; onClose: () => void }) {
  const v = useSyncExternalStore(keeper.watch, keeper.view);
  const [chosen, setSize] = useState<Refill | null>(null);
  const [open, setOpen] = useState<{ sheet: "see" } | { sheet: "out"; way?: Exit } | null>(null);
  const out = (way?: Exit) => setOpen({ sheet: "out", way });
  /** A step somebody went back to. */
  const [again, setAgain] = useState<"small" | "fill" | null>(null);
  /** The wallet that a small one turned out to be tied to. */
  const [tied, setTied] = useState(false);
  const size = chosen ?? (v.pool ? firstRefill([...v.pool.ready, ...v.pool.waiting], v.rate ?? 10n ** 18n) : 20);
  const at = current(v);
  const mine = inside(v).length > 0;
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

  const place = { keeper, v, play, fresh };
  const back = again && (() => setAgain(null));
  const step = () => {
    if (!v.address) return <Words {...place} onClose={onClose} />;
    if (!at || again === "small") return <Small {...place} onTied={setTied} onDone={() => setAgain(null)} onOut={() => out()} onWords={() => out("words")} onClose={back ?? onClose} />;
    if (v.job?.what === "start") return <Working {...place} />;
    if (!v.loose || !v.pool) {
      return (
        <Panel title="Your refill wallet" onClose={onClose}>
          {v.trouble ? <p className="error" role="alert">{v.trouble}</p> : <p className="busy" role="status">Reading what is in it</p>}
          {v.trouble && v.loose && (
            <>
              <p>{NAME} looks again by itself. If it stays like this, your money can still come home.</p>
              <div className="row"><button className="plain" onClick={() => out()}>Take money out</button></div>
            </>
          )}
        </Panel>
      );
    }
    if (v.sealed !== false && (again === "fill" || (!mine && !v.sent && v.payments?.length === 0))) return <Fill {...place} onDone={() => setAgain(null)} onOut={() => out()} onWords={() => out("words")} onClose={back ?? onClose} />;
    return <Home {...place} size={size} setSize={setSize} onDays={() => onScene({ name: "days", loop: false })} onSee={() => setOpen({ sheet: "see" })} onOut={out} onAgain={setAgain} onClose={onClose} />;
  };
  return (
    <>
      {step()}
      {play && <p className="ribbon">Practice with play money</p>}
      {open?.sheet === "see" && <SeeMine {...place} onFinish={onClose} onClose={() => setOpen(null)} />}
      {open?.sheet === "out" && v.loose && <Out {...place} first={open.way} onClose={() => setOpen(null)} onForgot={onClose} />}
    </>
  );
}
