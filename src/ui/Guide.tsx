import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useState } from "react";
import type { SceneName } from "../film/clips.ts";
import { NAME, doc } from "../name.ts";
import { Panel, Tabs } from "./bits.tsx";

type Leaf = { tab: string; title: string; scene: SceneName } & ({ points: ReactNode[] } | { text: string; see: string; not: string });

const leaves = (onBreak: () => void): Leaf[] => [
  {
    tab: "Why",
    title: "Why not an exchange?",
    scene: "usual",
    points: [
      `An exchange refills you in minutes, but it knows your name and every refill. If that is fine with you, use it.`,
      `The pool pays out even when anybody can tell that it was you. ${NAME} waits until they cannot tell at a glance, and stops when your small wallet is already tied to you.`,
      "Paying people straight from the pool works too, in 0xbow’s own app. But most apps want a wallet to pay with, and this fills the one you have.",
      "A refill costs about 0.05 USDT, and so does paying in. The first one often takes a week or two. After that the next pocket gets ready while you pay from this one.",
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
      "The pool is small: about one new person a day. So before each refill the page counts who looks more suspicious than you, by time and amount, and picks the day at random.",
      "Whoever knows this page knows what it waits for. That leaves about five others today, and a new wallet that does nothing else stands out. So it hides you from people who look one step back, not from somebody who studies the whole pool.",
      "All refills of one small wallet belong together for everybody. So most are good for one refill, and then you take a new one.",
      "One payment between the small wallet and any other wallet of yours ends it, for good.",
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
  {
    tab: "Later",
    title: "When quantum computers come",
    scene: "later",
    points: [
      "The chain keeps everything, also locked notes that say whose money it was. The key to the usual ones could be worked out one day.",
      `${NAME} never shows the chain the key that locks yours.`,
      "That hides you only among others who do the same, so today hardly at all, and it does not protect the money. It is our own idea, and 0xbow has not reviewed it.",
      <><button className="link" onClick={onBreak}>Try to break it</button> or read <a href={doc("seal")} target="_blank" rel="noreferrer">how it works</a>.</>,
    ],
  },
];

/** The leaves that the front page leads to. */
export type LeafName = "Why" | "Limits";
/** How it works, and its limits, one leaf at a time. The street shows what the leaf is about. */
export function Guide({ first, onScene, onBreak, onClose }: { first: LeafName; onScene: (s: SceneName) => void; onBreak: () => void; onClose: () => void }) {
  const LEAVES = useMemo(() => leaves(onBreak), [onBreak]);
  const [n, setN] = useState(() => LEAVES.findIndex((l) => l.tab === first));
  const leaf = LEAVES[n]!;
  useEffect(() => onScene(leaf.scene), [leaf.scene, onScene]);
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
          <ul className="points">{leaf.points.map((p, i) => <li key={i}>{p}</li>)}</ul>        ) : (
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
