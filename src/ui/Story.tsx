import { type RefObject, useState } from "react";
import type { Scene, SceneState } from "../scene/scene.ts";
import { Panel } from "./bits.tsx";

/** The product told as six pictures. It moves the scene only; nothing here touches a wallet. */
export const storyScene = (page: number, flock: number | null): SceneState => ({
  flock,
  after: page >= 3 ? 6 : 0,
  mine: page >= 2,
  home: true,
  figs: page === 1 ? 1 : page >= 4 ? 2 : 0,
  trail: page === 1 ? "nest" : page >= 4 ? "pool" : null,
  mist: page < 2 ? 2 : 3,
  later: page === 5 ? 99 : undefined,
});
const FLIGHTS = { 1: "straight", 2: "in", 4: "refill" } as const;

const PAGES = [
  ["You pay from a small wallet", "Your savings stay in a big one, walled up in the old tree. Whoever you pay sees the small one only. That is a good habit, and many people have it."],
  ["Then it runs empty", "You refill it from the big one, and that payment stays on the chain for good. The two on the tower are anyone you ever paid: they look one step back and stand in front of your savings."],
  ["Hornbill takes the way through a pool", "It is Privacy Pools: one pool for many people, where the company 0xbow checks what goes in. Everyone sees your money go in. Inside, it sits among the money of the others."],
  ["Now you wait a few days", "Whoever pays out right after putting money in is easy to guess. So you wait until other people have come in after you. The page counts the ones who could have sent your refill, and warns you while there are too few."],
  ["The pool refills your small wallet", "Whoever looks one step back now finds the pool, and the chain does not say whose money it was. Time and amount can still give hints. That is why the page counts, and why you wait."],
  ["One day the mist may lift", "The chain keeps everything, also the sealed notes that say whose money it was. A big enough quantum computer could read the usual ones. So Hornbill makes your keys from your 12 words by hashes alone and shows the chain no key that opens your notes. Money can still move to a safer place on that day. A secret that lies open cannot be taken back."],
] as const;

export function Story({ scene, onPage, onBreak, onClose }: { scene: RefObject<Scene | null>; onPage: (n: number) => void; onBreak: () => void; onClose: () => void }) {
  const [page, setPage] = useState(0);
  const [flying, setFlying] = useState(false);
  const go = async (n: number) => {
    if (flying) return;
    setPage(n);
    onPage(n);
    const flight = n > page && FLIGHTS[n as keyof typeof FLIGHTS];
    if ((n === 3 || n === 5) && n > page) scene.current?.turn();
    if (!flight) return;
    setFlying(true);
    await scene.current?.fly(flight);
    setFlying(false);
  };
  return (
    <Panel title={PAGES[page]![0]} step="story" onClose={onClose}>
      {/* All pages share one cell, so the panel keeps its height. */}
      <div className="pages" aria-live="polite">{PAGES.map(([title, text], i) => <p key={title} className={i === page ? "on" : ""}>{text}</p>)}</div>
      <div className="row">
        <button className="plain" onClick={() => (page === 0 ? onClose() : void go(page - 1))} aria-disabled={flying}>{page === 0 ? "Close" : "Back"}</button>
        <span className="dots" role="img" aria-label={`${page + 1} of ${PAGES.length}`}>{PAGES.map((p, i) => <i key={p[0]} className={i === page ? "on" : ""} />)}</span>
        {page < PAGES.length - 1 ? <button className="go" onClick={() => void go(page + 1)} aria-disabled={flying}>Next</button> : <button className="go" onClick={onBreak}>Try to break it</button>}
      </div>
    </Panel>
  );
}
