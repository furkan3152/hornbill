import { type ReactNode, useEffect, useRef, useState } from "react";
import { CLIPS, type SceneName } from "../film/clips.ts";
import { Film } from "../film/player.ts";
import { heed } from "../film/turn.ts";
import { measure } from "./look.ts";

export interface Shown {
  name: SceneName;
  /** Again and again. Otherwise the page hears when it is over. */
  loop: boolean;
  /** So many times before it is over, when it does not loop. Once if this is left out. */
  rounds?: number;
}

/** The street behind everything. What it shows that matters is also written in the page. */
export function Stage({ scene, next, onEnded, children }: { scene: Shown; /** Will be needed soon. */ next?: SceneName; onEnded: (name: SceneName) => void; children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  const film = useRef<Film | null>(null);
  const heard = useRef(onEnded);
  heard.current = onEnded;
  const [held, setHeld] = useState(false);
  /** Something moves that could be held. */
  const [moves, setMoves] = useState(false);
  useEffect(() => {
    // Without a film the page is as useful as with it.
    try {
      film.current = new Film(host.current!, CLIPS, (name) => heard.current(name as SceneName), setMoves);
    } catch (e) {
      console.error(e);
    }
    const f = film.current;
    const size = () => {
      const side = measure();
      f?.aside(side);
    };
    size();
    addEventListener("resize", size);
    const free = f && heed((back) => f.back(back));
    return () => {
      removeEventListener("resize", size);
      free?.();
      f?.end();
      film.current = null;
    };
  }, []);
  useEffect(() => film.current?.show(scene.name, scene.loop, scene.rounds), [scene.name, scene.loop, scene.rounds]);
  useEffect(() => {
    if (next) film.current?.ready(next);
  }, [next]);
  return (
    <div className="stage">
      <div className="film" ref={host} data-scene={scene.name} aria-hidden="true" />
      {children}
      {moves && <button className={`hold ${held ? "on" : ""}`} aria-label={held ? "Play the film" : "Pause the film"} onClick={() => { film.current?.hold(!held); setHeld(!held); }} />}
    </div>
  );
}
