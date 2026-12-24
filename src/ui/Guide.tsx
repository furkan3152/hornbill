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
      "Refilling from an exchange takes minutes and hides your savings too. But then the exchange knows both wallets and every refill. This is for people who keep their savings in a wallet of their own.",
      `0xbow’s own app can do a refill as well. ${NAME} adds what you would have to watch yourself: it stops at a small wallet that is already tied to you, shows how easily you could be picked out, keeps your savings away from every page, and seals the link.`,
      "A refill costs about 4 US cents, and paying in about the same. The pool’s check often takes less than an hour, and at most 7 days. Some days of waiting after that hide you better.",
    ],
  },
  { tab: "In", title: "Into the crowd", scene: "covered", text: "Your savings make two ordinary payments to a refill wallet of your own. That one puts the USDT into Privacy Pools, a pool that many people share. The company 0xbow checks every deposit.", see: "That your savings paid the refill wallet, and what the refill wallet put into the pool", not: "What becomes of it inside" },
  { tab: "Out", title: "Out to your pocket", scene: "covered", text: "The pool pays your small wallet through a relayer, so the refill wallet does not appear. That costs about 0.05 USDT.", see: "That the pool paid your small wallet, how much and when", not: "Whose money it was. While few people use the pool, time and amount give hints" },
  {
    tab: "Who hears",
    title: "Who hears what",
    scene: "idle",
    points: [
      `${NAME}’s server hears of your small wallet, each refill and your IP address, and never of the refill wallet. Free public nodes hear the other half.`,
      `0xbow checks the deposit and also runs the relayer. It sees each address that the pool pays for you and the amount. ${NAME}’s server asks it for you, so 0xbow sees your IP address only when money goes home in private.`,
      "Your wallet app knows every wallet you keep in it.",
    ],
  },
  {
    tab: "Limits",
    title: "When it hides you badly",
    scene: "covered",
    points: [
      "The pool is small: about one new person a day. So before each refill the page plays the one with the torch. It puts everyone who could have sent it on a list of suspects, by time and by amount, and says where you stand.",
      "Whoever knows this page also knows what it allows and what it waits for. Today that leaves about five others, and a refill wallet that is new and does nothing else stands out. So this hides you from people who look one step back, not from somebody who studies the whole pool.",
      "All refills of one small wallet belong together for everybody. After two or three, take a new one.",
      "One payment between the small wallet and any other wallet of yours ends it, for good.",
    ],
  },
  {
    tab: "Later",
    title: "When quantum computers come",
    scene: "later",
    points: [
      "The chain keeps everything, also the sealed notes that say whose money it was. The usual way, the key to them can be worked out one day from what stands on the chain.",
      `${NAME} makes the refill wallet’s keys from its 12 words by hashes alone, and shows the pool a second key instead of the one your notes are locked with. The pool’s own tools allow it, and no contract is changed.`,
      "The limit: whoever could open everybody else’s notes could cross those people out. The few who sealed theirs are what is left. So while few people do this, it hides little.",
      <>It hides who refilled whom. It does not protect the money. It is our own idea, and 0xbow has not reviewed it. <a href={doc("seal")} target="_blank" rel="noreferrer">How it works</a></>,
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
