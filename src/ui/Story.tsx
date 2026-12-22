import { type RefObject, useEffect, useRef, useState } from "react";
import type { Scene, SceneState } from "../scene/scene.ts";

/** The product told as five pictures. It moves the scene only; nothing here touches a wallet. */
export const storyScene = (page: number, flock: number | null): SceneState => ({
  flock: page >= 2 || flock === null ? flock : Math.max(0, flock - 12),
  mine: page === 1 || page === 2 ? 1 : 0,
  home: page === 0,
  nest: page >= 3 ? "full" : "bare",
  mist: page === 0 ? 1 : page === 1 ? 2 : 3,
});

const pages = (others: string) => [
  ["The clearing", "This is your wallet. Birdwatchers stand here all day, and anyone can be one. They see what you have and where it goes."],
  ["The mist", `Privacy Pools is a pool that many people share. You put in USDT and fly into the mist. ${others} The watchers saw you go in. From here on the chain shows them only shapes.`],
  ["The wait", "0xbow, who run the pool, screen every deposit against sanctions and blocklists. It can take up to 7 days, and you earn interest meanwhile. Each new bird makes the mist thicker. A bird that is turned away can always fly home, in the open."],
  ["The hollow tree", "One bird leaves the mist and settles in a hollow tree. Watchers see that it happened. The chain does not say whose bird it was. With few birds about, someone could still guess."],
  ["The nest", "Hornbills wall up their nest and leave only a slit. Yours holds what you save: a token that follows US Treasury bills, gold or Bitcoin. Nothing opens it but its own key, which your wallet has never met."],
] as const;

export function Story({ flock, scene, onPage, onStart, onClose }: { flock: number | null; scene: RefObject<Scene | null>; onPage: (n: number) => void; onStart: () => void; onClose: () => void }) {
  const [page, setPage] = useState(0);
  const [flying, setFlying] = useState(false);
  const all = pages(flock === null ? "Other birds are already there." : `${flock} other wallets have been here already.`);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => panel.current?.focus(), []);
  const go = async (n: number) => {
    if (flying) return;
    setPage(n);
    const flight = n > page ? (n === 1 ? "in" : n === 3 ? "nest" : null) : null;
    if (flight) {
      setFlying(true);
      if (n === 3) onPage(2.5);
      await scene.current?.fly(flight);
      setFlying(false);
    }
    onPage(n);
  };
  return (
    <section className="story" aria-label="The story" ref={panel} tabIndex={-1} onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <div className="pages" aria-live="polite">
        {all.map(([title, text], i) => (
          <div key={i} className={i === page ? "on" : ""}>
            <h2>{title}</h2>
            <p>{text}</p>
          </div>
        ))}
      </div>
      <div className="story-nav">
        <button className="plain" onClick={() => (page === 0 ? onClose() : void go(page - 1))} aria-disabled={flying}>{page === 0 ? "Close" : "Back"}</button>
        <span className="dots" role="img" aria-label={`${page + 1} of ${all.length}`}>{all.map((_, i) => <i key={i} className={i === page ? "on" : ""} />)}</span>
        {page < all.length - 1 ? <button className="go" onClick={() => void go(page + 1)} aria-disabled={flying}>Next</button> : <button className="go" onClick={onStart}>Start saving</button>}
      </div>
    </section>
  );
}
