import { type RefObject, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Refill } from "../core/config.ts";
import type { Keeper, View } from "../core/keeper.ts";
import type { Practice } from "../core/practice.ts";
import type { Flight, Scene, SceneState } from "../scene/scene.ts";
import { Home } from "./Home.tsx";
import { Out } from "./Out.tsx";
import { SeeMine } from "./See.tsx";
import { Panel, same } from "./bits.tsx";
import { Fill, Small, Words, Working } from "./steps.tsx";

export interface Place {
  keeper: Keeper;
  v: View;
  /** The same keeper when it plays with play money. */
  play?: Practice;
}
export const inside = (v: View) => (v.pool ? [...v.pool.ready, ...v.pool.waiting, ...v.pool.refused] : []);
/** The small wallet in use. */
export const current = (v: View) => v.small.at(-1)?.at;

/** Everything that happens with one refill wallet: the steps to fill it, then the refills. */
export function Journey({ keeper, play, flock, scene, onScene, onClose }: { keeper: Keeper; play?: Practice; flock: number | null; scene: RefObject<Scene | null>; onScene: (s: SceneState) => void; onClose: () => void }) {
  const v = useSyncExternalStore(keeper.watch, keeper.view);
  const [size, setSize] = useState<Refill>(20);
  const [open, setOpen] = useState<"see" | "out" | null>(null);
  /** A step somebody went back to. */
  const [again, setAgain] = useState<"small" | "fill" | null>(null);
  /** The wallet that a small one turned out to be tied to. */
  const [tied, setTied] = useState(false);
  const at = current(v);
  const fed = (v.payments ?? []).filter((p) => at && p.to && same(p.to, at)).length;
  const after = v.counts?.[size].after ?? 0;
  const mine = inside(v).length > 0;
  useEffect(() => onScene({ flock, after, mine, home: !!at || tied, figs: fed, trail: tied ? "nest" : fed ? "pool" : null, mist: 3 }), [onScene, flock, after, mine, at, fed, tied]);

  /** A bird is on its way, and the words over the pool step aside for it. */
  const [aloft, setAloft] = useState(false);
  const flights = useRef(0);
  const fly = async (kind: Flight) => {
    const n = ++flights.current;
    setAloft(true);
    await scene.current?.fly(kind);
    if (n === flights.current) setAloft(false);
  };
  // The birds fly once the money has moved, never before.
  const was = useRef(v);
  useEffect(() => {
    const old = was.current;
    was.current = v;
    if (old.address !== v.address) return;
    const last = v.payments?.at(-1);
    if (at && at !== current(old)) void fly("arrive");
    else if (last && old.payments && v.payments!.length > old.payments.length) void fly(v.small.some((s) => last.to && same(s.at, last.to)) ? "refill" : "home");
    else if (old.pool && mine && inside(old).length === 0) void fly("in");
  }, [v, at, mine, scene]);

  const place = { keeper, v, play };
  const back = again && (() => setAgain(null));
  const step = () => {
    if (!v.address) return <Words {...place} onClose={onClose} />;
    if (!at || again === "small") return <Small {...place} onTied={setTied} onDone={() => setAgain(null)} onOut={() => setOpen("out")} onClose={back ?? onClose} />;
    if (v.job?.what === "start") return <Working {...place} />;
    if (!v.loose || !v.pool) {
      return (
        <Panel title="Your refill wallet" onClose={onClose}>
          {v.trouble ? <p className="error" role="alert">{v.trouble}</p> : <p className="busy" role="status">Reading what is in it</p>}
          {v.trouble && v.loose && (
            <>
              <p>Hornbill looks again by itself. If it stays like this, your money can still come home.</p>
              <div className="row"><button className="plain" onClick={() => setOpen("out")}>Take it home</button></div>
            </>
          )}
        </Panel>
      );
    }
    if (again === "fill" || (!mine && !v.sent && v.payments?.length === 0)) return <Fill {...place} onDone={() => setAgain(null)} onOut={() => setOpen("out")} onClose={back ?? onClose} />;
    return <Home {...place} size={size} setSize={setSize} scene={scene} aloft={aloft} onSee={() => setOpen("see")} onOut={() => setOpen("out")} onAgain={setAgain} />;
  };
  return (
    <>
      {step()}
      {play && <p className="ribbon">Practice. Nothing here is real.</p>}
      {open === "see" && <SeeMine {...place} onClose={() => setOpen(null)} />}
      {open === "out" && <Out {...place} onClose={() => setOpen(null)} onForgot={onClose} />}
    </>
  );
}
