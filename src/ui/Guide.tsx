import { type KeyboardEvent, type ReactNode, useEffect, useState } from "react";
import type { SceneName } from "../film/clips.ts";
import { NAME, doc } from "../name.ts";
import { Panel, Tabs } from "./bits.tsx";

type Leaf = { tab: string; title: string; scene: SceneName } & ({ points: ReactNode[] } | { text: string; see: string; not: string });

const LEAVES: Leaf[] = [
  {
    tab: "Why",
    title: "Why not just send it?",
    scene: "usual",
    points: [
      "A payment from your savings to your small wallet stays on the chain for good, for everybody you pay later.",
      "An exchange refills you in minutes and hides your savings too, but it knows you and every refill. This is for savings in your own wallet.",
      `0xbow’s own app can do a refill as well. ${NAME} adds what you would have to watch yourself: old ties to your small wallet, how easily you could be picked out, and the sealed link. It never connects to your savings.`,
      "A refill costs about 0.05 USDT, and so does paying in. The pool’s check often takes less than an hour, at most 7 days. Then it often takes a week or two until enough others look like you.",
    ],
  },
  { tab: "The way", title: "In through one door, out through another", scene: "covered", text: "Your savings make two ordinary payments to a refill wallet of your own. That one puts the USDT into Privacy Pools, a pool that many people share, and the company 0xbow checks every deposit. Later the pool pays your small wallet through a relayer, so the refill wallet does not appear.", see: "That your savings paid the refill wallet, what that put into the pool, and that the pool paid your small wallet: how much and when", not: "Whose money it was. While few people use the pool, time and amount give hints" },
  {
    tab: "Who hears",
    title: "Who hears what",
    scene: "idle",
    points: [
      `${NAME}’s server hears of your small wallet, each refill and your IP address, and never of the refill wallet. Free public nodes hear the other half.`,
      `0xbow checks the deposit and also runs the relayer. It sees each address that the pool pays for you and the amount, and which refills come from here. While few people use this, it can guess well. ${NAME}’s server asks it for you, so 0xbow sees your IP address only when money goes home in private.`,
      "Your wallet app knows every wallet you keep in it.",
    ],
  },
  {
    tab: "Limits",
    title: "When it hides you badly",
    scene: "covered",
    points: [
      "The pool is small: about one new person a day. So before each refill the page lists everyone who could have sent it, by time and amount, and says how many look more suspicious than you.",
      "Whoever knows this page knows what it waits for. That leaves about five others today, and a new wallet that does nothing else stands out. So it hides you from people who look one step back, not from somebody who studies the whole pool.",
      "All refills of one small wallet belong together for everybody. So most are good for one refill, and then you take a new one.",
      "One payment between the small wallet and any other wallet of yours ends it, for good.",
    ],
  },
  {
    tab: "Later",
    title: "When quantum computers come",
    scene: "later",
    points: [
      "The chain keeps everything, also the sealed notes that say whose money it was. The usual way, their key could be worked out one day from what stands on the chain.",
      `${NAME} makes the refill wallet’s keys from its 12 words by hashes alone, and shows the chain a second key instead of the one that locks your notes. The pool’s own tools allow it.`,
      "The limit: whoever could open everybody else’s notes could cross those people out, and only those who sealed theirs are left. While few do this it hides little, and alone nothing.",
      <>It hides who refilled whom and does not protect the money. It is our own idea. 0xbow has not reviewed it. <a href={doc("seal")} target="_blank" rel="noreferrer">How it works</a></>,
    ],
  },
  {
    tab: "Risks",
    title: "Before you put money in",
    scene: "idle",
    points: [
      "This is new software that nobody has audited. You can lose everything you put in, so it takes 1,000 USDT at most. Put in less if that would hurt.",
      <>The pool’s proofs use a curve that the Ethereum Foundation <a href="https://blog.ethereum.org/2026/12/06/bn254-security-warning" target="_blank" rel="noreferrer">called insecure</a> on 6 December 2026. A break could let somebody take pooled money.</>,
      "0xbow can change the pool’s contracts. Aave, where the USDT lies, can fail. And whoever has your 12 words has your money.",
    ],
  },
];

/** How it works, and its limits, one leaf at a time. The street shows what the leaf is about. */
export function Guide({ onScene, onClose }: { onScene: (s: SceneName) => void; onClose: () => void }) {
  const [n, setN] = useState(0);
  const leaf = LEAVES[n]!;
  useEffect(() => onScene(leaf.scene), [leaf, onScene]);
  const go = (to: number) => LEAVES[to] && setN(to);
  const keys = (e: KeyboardEvent) => {
    if (e.key === "ArrowRight") go(n + 1);
    if (e.key === "ArrowLeft") go(n - 1);
  };
  return (
    <Panel title={leaf.title} step={n} onClose={onClose}>
      <div className="stack" onKeyDown={keys}>
        <Tabs options={LEAVES.map((l, i) => [String(i), l.tab] as const)} value={String(n)} onChange={(v) => go(Number(v))} />
        {"points" in leaf ? (
          <ul className="points">{leaf.points.map((p, i) => <li key={i}>{p}</li>)}</ul>
        ) : (
          <>
            <p>{leaf.text}</p>
            <dl className="sees">
              <dt>Anyone can see</dt><dd>{leaf.see}</dd>
              <dt>The chain does not show</dt><dd>{leaf.not}</dd>
            </dl>
          </>
        )}
        <div className="row">
          {n === 0 ? <button className="plain" onClick={onClose}>Close</button> : <button className="plain" onClick={() => go(n - 1)}>Back</button>}
          {n < LEAVES.length - 1 ? <button className="go" onClick={() => go(n + 1)}>Next</button> : <button className="go" onClick={onClose}>Close</button>}
        </div>
      </div>
    </Panel>
  );
}
