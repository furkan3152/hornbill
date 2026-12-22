import { type RefObject, useEffect, useRef, useState } from "react";
import { isOpen } from "../core/config.ts";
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
  ["Your wallet is open to everyone", "Say you paid someone once. They now know your address, so they can look up what you own today and every time you add to it. The two people watching from the tower are anyone with a browser."],
  ["Your USDT joins a shared pool", `The pool is Privacy Pools. ${others} Everyone sees that you put money in, how much and when. From here on the chain does not show which money in the pool is yours.`],
  ["It waits, and earns", "0xbow, the company behind the pool, checks every deposit against sanctions and blocklists. That can take up to 7 days, and you earn interest meanwhile. The more people join, the harder you are to pick out. A refused deposit can always be taken back, in public."],
  ["Someone in the pool buys", "One transaction takes USDT from the pool, buys the asset you chose and sends it to a new address. Everyone sees the purchase. The chain does not say who made it. With few people in the pool, amount and time can still give you away."],
  ["Your savings sit in a separate vault", "It holds a token that follows US Treasury bills, gold, Bitcoin or BNB. It opens with its own key, which has nothing to do with your wallet. Someone who knows your wallet no longer finds your savings there."],
] as const;

export function Story({ flock, scene, onPage, onStart, onClose }: { flock: number | null; scene: RefObject<Scene | null>; onPage: (n: number) => void; onStart: () => void; onClose: () => void }) {
  const [page, setPage] = useState(0);
  const [flying, setFlying] = useState(false);
  const all = pages(flock === null ? "Other people already use it." : `${flock} wallets have put in USDT before.`);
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
    <section className="story" aria-label="How it works" ref={panel} tabIndex={-1} onKeyDown={(e) => e.key === "Escape" && onClose()}>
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
        {page < all.length - 1 ? <button className="go" onClick={() => void go(page + 1)} aria-disabled={flying}>Next</button> : isOpen() ? <button className="go" onClick={onStart}>Start saving</button> : <a className="go" href="/demo.mp4" target="_blank" rel="noreferrer">Watch the app</a>}
      </div>
      <button className="close" aria-label="Close" onClick={onClose}>×</button>
    </section>
  );
}
