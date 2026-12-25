import type { SceneName } from "../film/clips.ts";
import { NAME } from "../name.ts";
import { Panel } from "./bits.tsx";

/** The product told in pictures. Nothing here touches a wallet. */
export const PAGES: { title: string; text: string; scene: SceneName }[] = [
  { scene: "idle", title: "You are nobody. Almost.", text: "On BNB Chain nobody knows your name. They see a coat with nobody in it. But everything you do leaves footprints, and this snow never melts. So many people keep their savings in one wallet and pay from a small one: their pocket." },
  { scene: "usual", title: "Then the pocket is empty", text: "You refill it from your savings, and that payment stays on the chain for good. Whoever you pay later follows your footprints one step back and stands in front of your house. We looked behind thousands of payments: 4 in 10 of the wallets had been filled from another personal one, about 1 in 50 from what looks like savings." },
  { scene: "covered", title: "Walk through the crowd", text: `${NAME} takes the way through Privacy Pools: a shared pool, where the company 0xbow checks what goes in. Your money goes in from one side, waits among the money of others and comes out at your pocket. One step back they find the crowd.` },
  { scene: "covered", title: "Do not come out too early", text: `Come out right after you went in, or with a sum that nobody else has, and you are easy to pick out. So before every refill ${NAME} looks at the pool the way a snoop would, and counts how many others would be suspected before you. While those are too few, it tells you to wait. Then it picks a day at random, because the first possible day is the easiest to guess.` },
  { scene: "idle", title: "The next one gets ready", text: "The first refill is the slow one: with 500 USDT or more in, it often takes two to four weeks, and longer when few people come in. After that, the next pocket mostly gets ready while you pay from this one. Whoever you pay in February finds the crowd one step back, not what you paid in January." },
  { scene: "later", title: "And years later?", text: `The snow also keeps the name tag in every collar: a locked note that says whose money it was. A big enough quantum computer could open the usual ones one day. ${NAME} never shows the chain the key to yours. That protects the link, not the money, and it needs others who do the same.` },
];

export function Story({ page, onPage, onBreak, onTry, onClose }: { page: number; onPage: (n: number) => void; onBreak: () => void; onTry: () => void; onClose: () => void }) {
  const { title, text } = PAGES[page]!;
  return (
    <Panel title={title} step={page} onClose={onClose}>
      <p>{text}{page === PAGES.length - 1 && <> <button className="link" onClick={onBreak}>Try to break it</button></>}</p>
      <div className="row">
        <button className="plain" onClick={() => (page === 0 ? onClose() : onPage(page - 1))}>{page === 0 ? "Close" : "Back"}</button>
        <span className="dots" role="img" aria-label={`${page + 1} of ${PAGES.length}`}>{PAGES.map((p, i) => <i key={p.title} className={i === page ? "on" : ""} />)}</span>
        {page < PAGES.length - 1 ? <button className="go" onClick={() => onPage(page + 1)}>Next</button> : <button className="go" onClick={onTry}>Try it</button>}
      </div>
    </Panel>
  );
}
