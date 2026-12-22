import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { BIRD, type Ctx, FAR_BIRD, FEET, FLYING, GHOST, P, PEOPLE, PERCHED, R, SEEN, WATCHER, WING_MID, WING_UP, dz, hash, hollow, oldTree, platform, sprite } from "../scene/art.ts";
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
function coin(c: Ctx, x: number, y: number) {
  sprite(c, [".yyy.", "yYyyo", "yyyyo", "yyyyo", ".ooo."], { y: P.bill, Y: P.billL, o: P.billD }, x, y);
}
const shapes = GHOST(P.near, P.mid);

/** One plate per leaf, drawn with the forest's own sprites. */
const PLATES: ((c: Ctx, t: number) => void)[] = [
  (c, t) => {
    ground(c);
    platform(c, 5, 36, GROUND, 24);
    sprite(c, WATCHER, PEOPLE[0]!, 11, 20);
    mist(c, 62, 102, 14, 60, 12, t);
    const y = 24 + Math.round(Math.sin(t * 2) * 2);
    flying(c, 34, y, t);
    coin(c, 50, y + 11);
  },
  (c, t) => {
    ground(c);
    mist(c, 2, 58, 22, 60, 11, t);
    for (const [i, x, y] of [[0, 10, 32], [1, 24, 42], [2, 38, 30]] as const) sprite(c, FAR_BIRD, shapes, x, y + (Math.sin(t * 2 + i * 2) > 0.8 ? -1 : 0), i === 1);
    oldTree(c, 82, 0, GROUND, 14);
    hollow(c, 82, 32, "full");
    // Somebody is home.
    if (hash(1, Math.floor(t * 3)) > 0.1) R(c, P.billL, 82, 30);
    for (let i = 0; i < 6; i++) if (Math.floor(t * 4) % 6 >= i) R(c, P.billD, 52 + i * 3, 30 - Math.round(Math.sin((i / 6) * Math.PI) * 5), 2, 1);
  },
  (c, t) => {
    ground(c);
    oldTree(c, 18, 0, GROUND, 13);
    hollow(c, 18, 32, "full");
    const y = 26 + Math.round(Math.sin(t * 2) * 2);
    flying(c, 48, y, t);
    sprite(c, ["wwwwwwwww", "wkwwwwwkw", "wwkwwwkww", "wwwkrkwww", "wwwwwwwww"], { w: P.cream, k: P.khakiD, r: P.red }, 66, y + 11);
    for (let x = 65; x < 76; x++) for (const yy of [y + 10, y + 16]) R(c, P.khakiD, x, yy);
    for (let yy = y + 10; yy < y + 17; yy++) for (const x of [65, 75]) R(c, P.khakiD, x, yy);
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
    ground(c);
    oldTree(c, 80, 0, GROUND, 15);
    hollow(c, 80, 32, "bare");
    c.save();
    c.beginPath();
    c.rect(68, 32, 26, 14);
    c.clip();
    hollow(c, 80, 32, "open");
    c.restore();
    R(c, P.bark, 14, GROUND - 5, 26, 3);
    R(c, P.barkL, 14, GROUND - 5, 26, 1);
    const nod = Math.sin(t * 2.5) > 0.4 ? 1 : 0;
    sprite(c, PERCHED.slice(0, 14), BIRD, 18, GROUND - 5 - FEET + nod);
    sprite(c, PERCHED.slice(14), BIRD, 18, GROUND - 5 - FEET + 14);
    sprite(c, [".mm", "mMm", ".mm"], { m: P.mud, M: P.mudL }, 43, GROUND - 5 - FEET + 9 + nod);
  },
];

const LEAVES = [
  { tab: "Put in", title: "Put in", text: "USDT goes from your wallet into Privacy Pools, a pool shared with other people. It earns interest on Aave while it is there.", see: "Your wallet, the amount, the time", not: "What you do with it next" },
  { tab: "Nest", title: "Nest", text: "When the pool has checked your deposit, one private transaction buys Treasury bills and delivers them to a new address: your nest.", see: "That someone in the pool bought T-bills, how many, and what the nest holds", not: "That it was you" },
  { tab: "Take out", title: "Take out", text: "Sell for USDT or send the T-bills themselves, to any address. You sign, a courier delivers, and it cannot change what you signed.", see: "The nest’s address, how much leaves it, and where it goes", not: "Your first wallet, unless you send it there" },
  {
    tab: "Thin mist",
    title: "Where the mist is thin",
    points: [
      "The pool is young and small. Timing and amounts can give you away, so the app checks both before you nest.",
      "Taking back what is left in the pool after buying T-bills links your wallet to your nest. The app warns you first.",
      "Our server and the BNB Chain node behind it answer for both your wallet and your nest, so they could link the two.",
    ],
  },
  {
    tab: "Risks",
    title: "Before you build a nest",
    points: [
      "The nest contract is new and has not been audited. Start small. Hornbill is not a bank or investment advice.",
      "Only the nest has the quantum-resistant lock. A future quantum computer might uncover old links in the pool.",
      "The T-bill token is SGOVon, by Ondo. It is not for US persons, trades around US market hours, and can lose value.",
    ],
  },
] as const;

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
    <Sheet title="Field guide" className="book" onClose={onClose}>
      <div className="book-in" onKeyDown={keys}>
        <nav className="tabs" aria-label="Leaves">
          {LEAVES.map((l, i) => <button key={l.tab} aria-current={i === n ? "page" : undefined} onClick={() => go(i)}>{l.tab}</button>)}
        </nav>
        <div className={`leaf ${back ? "back" : ""}`} key={n}>
          <Plate n={n} />
          <div className="words" aria-live="polite">
            <h3>{leaf.title}</h3>
            {"points" in leaf ? (
              <ul>{leaf.points.map((p) => <li key={p}>{p}</li>)}</ul>
            ) : (
              <>
                <p>{leaf.text}</p>
                <dl>
                  <div className="see"><dt>Birdwatchers see</dt><dd>{leaf.see}</dd></div>
                  <div className="not"><dt>They don’t see</dt><dd>{leaf.not}</dd></div>
                </dl>
              </>
            )}
          </div>
        </div>
        <div className="story-nav">
          {n === 0 ? <button className="plain" onClick={onClose}>Close</button> : <button className="plain" onClick={() => go(n - 1)}>Back</button>}
          {n < LEAVES.length - 1 ? <button className="go" onClick={() => go(n + 1)}>Turn the page</button> : <button className="go" onClick={onClose}>Close</button>}
        </div>
      </div>
    </Sheet>
  );
}
