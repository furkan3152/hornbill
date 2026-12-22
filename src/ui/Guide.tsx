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
    oldTree(c, 90, 0, GROUND, 11);
    // Above, a straight flight leaves a trail anyone can follow. Below, the trail ends in the mist.
    const at = 6 + ((t * 13) % 84);
    for (let x = 6; x < Math.min(at, 78); x += 5) {
      R(c, P.red, x, 19, 3, 1);
      if (x < 34) R(c, P.billD, x, 47, 3, 1);
    }
    if (at < 78) for (const y of [16, 44]) coin(c, at, y);
    mist(c, 28, 76, 32, 60, 15, t);
    for (const [i, x] of [40, 52, 64].entries()) sprite(c, FAR_BIRD, shapes, x, 42 + (Math.sin(t * 2 + i * 2) > 0.5 ? -1 : 0), i === 1);
  },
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
  {
    tab: "Why",
    title: "Why not just use a new wallet?",
    points: [
      "A new wallet has to be filled from somewhere, and that payment points back to you.",
      "A mixer hides you among stolen money. An exchange knows your name and every amount.",
      "Privacy Pools screens what comes in, breaks the open link, and leaves the keys with you.",
    ],
  },
  { tab: "Put in", title: "Put in", text: "USDT goes from your wallet into Privacy Pools and earns interest on Aave while it is screened. The pool keeps 20% of that. Amounts come in four sizes, so that yours can match someone else’s.", see: "Your wallet, the amount, the time", not: "What you do with it next" },
  { tab: "Vault", title: "Vault", text: "One transaction buys the asset you chose and delivers it to a new address: your vault. The pool’s relayer sends it for you, so your wallet does not appear.", see: "That someone in the pool bought, how much, and what the vault holds", not: "Who it was. They can guess when few use the pool" },
  { tab: "Take out", title: "Take out", text: "Sell for USDT or send the token itself, to any address. You sign, our server sends it and pays the network fee, and if too little would arrive, nothing moves.", see: "The vault’s address, how much leaves it, and where it goes", not: "Your first wallet, unless you send it there" },
  {
    tab: "Limits",
    title: "When privacy is weak",
    points: [
      "The pool is young and small. Timing and amounts can give you away, so the app checks both before you buy.",
      "Everything in one vault belongs to one person, and anyone can see that.",
      "Our server sees requests about both your wallet and your vault. 0xbow screens the deposit and sends the purchase. Each could link the two by IP address.",
    ],
  },
  {
    tab: "Risks",
    title: "Before you build a vault",
    points: [
      "The vault contract is new and unaudited. It opens with a file and a passphrase only you have. Lose either and the money is gone.",
      "In the pool you also trust Aave and BN254, the maths behind its proofs, which experts now call insecure: a break could let someone take pooled money. A vault does not use it.",
      "The T-bill token, SGOVon, follows a fund. It is a claim on Ondo, not on the bills, and many countries are shut out. Gold and Bitcoin can fall hard.",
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
    <Sheet title="How it works" className="book" onClose={onClose}>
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
                  <div className="see"><dt>Anyone can see</dt><dd>{leaf.see}</dd></div>
                  <div className="not"><dt>The chain does not show</dt><dd>{leaf.not}</dd></div>
                </dl>
              </>
            )}
          </div>
        </div>
        <div className="story-nav">
          {n === 0 ? <button className="plain" onClick={onClose}>Close</button> : <button className="plain" onClick={() => go(n - 1)}>Back</button>}
          {n < LEAVES.length - 1 ? <button className="go" onClick={() => go(n + 1)}>Next</button> : <button className="go" onClick={onClose}>Close</button>}
        </div>
      </div>
    </Sheet>
  );
}
