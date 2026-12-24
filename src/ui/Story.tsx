import type { SceneName } from "../film/clips.ts";
import { NAME } from "../name.ts";
import { Panel } from "./bits.tsx";

/** The product told as five pictures. Nothing here touches a wallet. */
export const PAGES: { title: string; text: string; scene: SceneName }[] = [
  { scene: "idle", title: "You are nobody. Almost.", text: "On BNB Chain nobody knows your name. They see a coat with nobody in it. But everything you do leaves footprints, and this snow never melts. So many people keep their savings in one wallet and pay from a small one." },
  { scene: "usual", title: "Then the pocket is empty", text: "You refill it from your savings, and that payment stays on the chain for good. Whoever you pay later follows your footprints one step back and stands in front of your house. We looked behind 9,500 payments: 4 in 10 of the wallets had been filled from another personal one." },
  { scene: "covered", title: "Walk through the crowd", text: `${NAME} takes the way through Privacy Pools: a shared pool, where the company 0xbow checks what goes in. Your money goes in from one side, waits among the money of others and comes out at your pocket. One step back they find the crowd.` },
  { scene: "covered", title: "Do not come out too early", text: `Come out right after you went in, or with a sum that nobody else has, and you are easy to pick out. So before every refill ${NAME} plays the one with the torch: it lists everybody it could have been and counts how many look more suspicious than you. While those are too few, it tells you to wait. Then it picks a day at random, so that nobody can wait for you there.` },
  { scene: "idle", title: "The next one gets ready", text: "The first refill is the slow one: it often takes a week or two. Then you pay from one pocket while the pool gets the next one ready. A new pocket a month, and whoever you pay in February finds the crowd one step back, not what you paid in January." },
];

export function Story({ page, onPage, onTry, onClose }: { page: number; onPage: (n: number) => void; onTry: () => void; onClose: () => void }) {
  const { title, text } = PAGES[page]!;
  return (
    <Panel title={title} step={page} onClose={onClose}>
      <p>{text}</p>
      <div className="row">
        <button className="plain" onClick={() => (page === 0 ? onClose() : onPage(page - 1))}>{page === 0 ? "Close" : "Back"}</button>
        <span className="dots" role="img" aria-label={`${page + 1} of ${PAGES.length}`}>{PAGES.map((p, i) => <i key={p.title} className={i === page ? "on" : ""} />)}</span>
        {page < PAGES.length - 1 ? <button className="go" onClick={() => onPage(page + 1)}>Next</button> : <button className="go" onClick={onTry}>Try it</button>}
      </div>
    </Panel>
  );
}
