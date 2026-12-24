import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { BIRD, type Ctx, FAR_BIRD, FEET, FIG, FLYING, GHOST, P, PEOPLE, PERCHED, R, SEEN, WATCHER, WING_MID, WING_UP, dz, hash, hollow, oldTree, platform, sprite } from "../scene/art.ts";
import { Sheet } from "./bits.tsx";

const W = 104;
const H = 72;
const GROUND = 60;

function ground(c: Ctx) {
  for (let x = 4; x < W - 4; x++) for (let y = GROUND; y < GROUND + 5; y++) if (dz(x, y, 16 - (y - GROUND) * 4)) R(c, y === GROUND ? P.grassL : P.grass, x, y);
}
function mist(c: Ctx, x0: number, x1: number, y0: number, y1: number, level: number, t: number) {
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const edge = Math.min(1, Math.min(x - x0, x1 - x, y - y0, y1 - y) / 7);
      const wave = Math.sin(x * 0.13 + t * 0.8 + y * 0.35) * 3;
      if (dz(x, y, Math.round(edge * (level + wave)))) R(c, P.mistS, x, y);
    }
}
function flying(c: Ctx, x: number, y: number, t: number) {
  const beat = Math.floor(t * 7) % 4;
  sprite(c, FLYING, BIRD, x, y);
  if (beat % 2) sprite(c, WING_MID, BIRD, x + 5, y + 3);
  else sprite(c, WING_UP, BIRD, x + 5, beat ? y + 5 : y - 7, false, beat === 2);
}
const shapes = GHOST(P.near, P.mid);

/** A branch with the small wallet's bird on it. */
function perched(c: Ctx, x: number, t: number, nod = Math.sin(t * 2.5) > 0.4 ? 1 : 0) {
  R(c, P.bark, x - 4, GROUND - 5, 26, 3);
  R(c, P.barkL, x - 4, GROUND - 5, 26, 1);
  sprite(c, PERCHED.slice(0, 14), BIRD, x, GROUND - 5 - FEET + nod);
  sprite(c, PERCHED.slice(14), BIRD, x, GROUND - 5 - FEET + 14);
}
function crowd(c: Ctx, seats: readonly (readonly [number, number])[], t: number) {
  for (const [i, [x, y]] of seats.entries()) sprite(c, FAR_BIRD, shapes, x, y + (Math.sin(t * 2 + i * 2) > 0.8 ? -1 : 0), i % 2 === 1);
}

/** One plate per leaf, drawn with the forest's own sprites. */
const PLATES: ((c: Ctx, t: number) => void)[] = [
  (c, t) => {
    ground(c);
    oldTree(c, 90, 0, GROUND, 11);
    // Above, a straight flight leaves a trail anyone can follow. Below, the trail ends in the mist.
    const at = 78 - ((t * 13) % 84);
    for (let x = 76; x > Math.max(at, 6); x -= 5) {
      R(c, P.red, x, 19, 3, 1);
      if (x < 34) R(c, P.billD, x, 47, 3, 1);
    }
    if (at > 2) for (const y of [16, 44]) sprite(c, FIG, BIRD, at, y);
    mist(c, 28, 76, 32, 60, 15, t);
    crowd(c, [[40, 42], [52, 42], [64, 42]], t);
  },
  (c, t) => {
    ground(c);
    platform(c, 5, 36, GROUND, 24);
    sprite(c, WATCHER, PEOPLE[0]!, 11, 20);
    if (Math.sin(t * 4) > -0.4) sprite(c, SEEN, { y: P.billD }, 15, 12);
    mist(c, 62, 102, 14, 60, 12, t);
    const y = 24 + Math.round(Math.sin(t * 2) * 2);
    flying(c, 34, y, t);
    sprite(c, FIG, BIRD, 64, y + 6);
  },
  (c, t) => {
    ground(c);
    mist(c, 46, 102, 14, 60, 12, t);
    crowd(c, [[58, 30], [72, 40], [86, 28], [90, 46]], t);
    for (let i = 0; i < 5; i++) if (Math.floor(t * 4) % 5 >= i) R(c, P.billD, 56 - i * 4, 26 - Math.round(Math.sin(((i + 1) / 6) * Math.PI) * 5), 2, 1);
    perched(c, 10, t);
    sprite(c, FIG, BIRD, 24, GROUND - 1);
  },
  (c, t) => {
    ground(c);
    // One looks at the nest, the other at the pocket, and neither at both.
    oldTree(c, 12, 0, GROUND, 9);
    hollow(c, 12, 30);
    platform(c, 24, 40, GROUND, 18);
    sprite(c, WATCHER, PEOPLE[0]!, 28, 24, true);
    mist(c, 40, 62, 8, 60, 13, t);
    platform(c, 60, 40, GROUND, 16);
    sprite(c, WATCHER, PEOPLE[1]!, 62, 24);
    perched(c, 78, t);
  },
  (c, t) => {
    ground(c);
    platform(c, 5, 36, GROUND, 28);
    sprite(c, WATCHER, PEOPLE[0]!, 8, 20);
    sprite(c, WATCHER, PEOPLE[1]!, 20, 20);
    if (Math.sin(t * 4) > -0.4) sprite(c, SEEN, { y: P.billD }, 24, 12);
    mist(c, 44, 102, 24, 60, 5, t);
    sprite(c, FAR_BIRD, GHOST(P.dark, P.billD), 62, 38);
    sprite(c, FAR_BIRD, shapes, 84, 44, true);
  },
  (c, t) => {
    // A storm over the old tree.
    const flash = hash(7, Math.floor(t * 6)) < 0.05;
    for (let y = 0; y < 18; y++) for (let x = 0; x < W; x++) if (dz(x, y, 15 - y + Math.round(Math.sin(x * 0.2 + t) * 3))) R(c, flash ? P.cream : P.near, x, y);
    ground(c);
    oldTree(c, 78, 0, GROUND, 15);
    hollow(c, 78, 32);
    if (Math.sin(t * 0.7) < 0.6) R(c, P.billL, 77, 28, 2, 9);
    perched(c, 16, t, 0);
    for (let i = 0; i < 60; i++) {
      const k = (hash(i, 3) + t * 1.6) % 1;
      R(c, P.waterD, (hash(i, 1) * (W + 20) - k * 14) | 0, 14 + k * 46, 1, 3);
    }
  },
];

const LEAVES: { tab: string; title: string; points?: ReactNode[]; text?: string; see?: string; not?: string }[] = [
  {
    tab: "Why",
    title: "Why not just send it?",
    points: [
      "A payment from your big wallet to your small one stays on the chain for good, for everybody you pay later.",
      "Refilling from an exchange hides it from them too, and is faster. Then a company knows every refill.",
      "You can also fill a second account by hand and connect it to 0xbow’s own app. Hornbill adds what is missing there: it stops at a small wallet that is already tied to you, and it counts how many people hide you.",
    ],
  },
  { tab: "In", title: "Into the pool", text: "Your big wallet makes two ordinary payments to a refill wallet of your own. That one puts the USDT into Privacy Pools, where 0xbow checks it.", see: "That your big wallet paid the refill wallet, and what the refill wallet put into the pool", not: "What becomes of it inside" },
  { tab: "Out", title: "To your small wallet", text: "The pool’s relayer pays your small wallet, so the refill wallet does not appear. That costs about 0.05 USDT.", see: "That the pool paid your small wallet, how much and when", not: "Whose money it was. When few people use the pool, time and amount give hints" },
  {
    tab: "Who hears",
    title: "Who hears what",
    points: [
      "Hornbill’s server hears of your small wallet and never of the refill wallet. Free public nodes hear the other half.",
      "0xbow checks the deposit and also runs the relayer. It sees each address that the pool pays for you, the amount and your IP address.",
      "Your wallet app knows every wallet you keep in it.",
    ],
  },
  {
    tab: "Limits",
    title: "When it hides you badly",
    points: [
      "The pool is small: about one new person a day. So before each refill the page plays the watcher. It puts everyone who could have sent it on a list of suspects, by time and by amount, and says where you stand.",
      "Whoever knows this page also knows what it allows and what it waits for. Today that leaves about five others, and a refill wallet that is new and does nothing else stands out. So this hides you from people who look one step back, not from somebody who studies the whole pool.",
      "All refills of one small wallet belong together for everybody. After two or three, take a new one.",
      "One payment between the small wallet and any other wallet of yours ends it, for good.",
    ],
  },
  {
    tab: "Risks",
    title: "Before you put money in",
    points: [
      "This is new software that nobody has audited. You can lose everything you put in, so it takes 1,000 USDT at most. Put in less if that would hurt.",
      <>The pool’s proofs use a curve that the Ethereum Foundation <a href="https://blog.ethereum.org/2026/12/06/bn254-security-warning" target="_blank" rel="noreferrer">called insecure</a> on 6 December 2026. A break could let somebody take pooled money.</>,
      "0xbow can change the pool’s contracts. Aave, where the USDT lies, can fail. And whoever has your 12 words has your money.",
    ],
  },
];

function Plate({ n }: { n: number }) {
  const el = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = el.current!.getContext("2d")!;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const draw = () => {
      c.clearRect(0, 0, W, H);
      PLATES[n]!(c, still ? 0 : performance.now() / 1000);
    };
    draw();
    if (still) return;
    const id = setInterval(draw, 90);
    return () => clearInterval(id);
  }, [n]);
  return <canvas ref={el} width={W} height={H} aria-hidden="true" />;
}

/** The birdwatchers' notebook: how it works, and its limits, one leaf at a time. */
export function Guide({ onClose }: { onClose: () => void }) {
  const [n, setN] = useState(0);
  const [back, setBack] = useState(false);
  const go = (to: number) => {
    if (to < 0 || to >= LEAVES.length) return;
    setBack(to < n);
    setN(to);
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === "ArrowRight") go(n + 1);
    if (e.key === "ArrowLeft") go(n - 1);
  };
  const leaf = LEAVES[n]!;
  return (
    <Sheet title="Details and risks" className="book" onClose={onClose}>
      <div className="book-in" onKeyDown={keys}>
        <nav className="tabs" aria-label="Leaves">
          {LEAVES.map((l, i) => <button key={l.tab} aria-current={i === n ? "page" : undefined} onClick={() => go(i)}>{l.tab}</button>)}
        </nav>
        <div className={`leaf ${back ? "back" : ""}`} key={n}>
          <Plate n={n} />
          <div className="words" aria-live="polite">
            <h3>{leaf.title}</h3>
            {leaf.points ? (
              <ul>{leaf.points.map((p, i) => <li key={i}>{p}</li>)}</ul>
            ) : (
              <>
                <p>{leaf.text}</p>
                <dl>
                  <div className="see"><dt>Anyone can see</dt><dd>{leaf.see}</dd></div>
                  <div className="not"><dt>The chain does not show</dt><dd>{leaf.not}</dd></div>
                </dl>
              </>
            )}
          </div>
        </div>
        <div className="row">
          {n === 0 ? <button className="plain" onClick={onClose}>Close</button> : <button className="plain" onClick={() => go(n - 1)}>Back</button>}
          {n < LEAVES.length - 1 ? <button className="go" onClick={() => go(n + 1)}>Next</button> : <button className="go" onClick={onClose}>Close</button>}
        </div>
      </div>
    </Sheet>
  );
}
