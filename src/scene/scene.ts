/**
 * The forest: a clearing that everyone watches, with your small wallet on a
 * perch; an old tree with your big wallet walled up in it; and between them the
 * pool, a misty roost full of other birds. One canvas on a coarse grid, scaled by
 * a whole number of device pixels. It draws what it is told and nothing else.
 */
import { BIRD, FAR_BIRD, FEET, FIG, FISH, FLYING, GHOST, HOLLOW, HOURS, type Ctx, type Hour, LIGHT, P, PEOPLE, PERCHED, type Pal, R, SEEN, SPECK, SQUAWK, UNSURE, WALLED, WATCHER, WING_MID, WING_UP, canopy, dz, foliage, frond, hash, hollow, hourNow, layer, lit, oldTree, perch, platform, sprite } from "./art.ts";

export interface SceneState {
  /** Wallets that have put money into the pool, or null while that is being read. The mist holds one bird for every few of them. */
  flock: number | null;
  /** Other people who came in after you: one bird each, easy to see. */
  after: number;
  /** Your money is in the pool. Only your own screen marks it. */
  mine: boolean;
  /** Your small wallet sits in the clearing. */
  home: boolean;
  /** What it was fed: figs on its perch. */
  figs: number;
  /** Where one step back from it leads. */
  trail: "nest" | "pool" | null;
  /** How well the mist hides you, 1 (thin) to 3 (thick). */
  mist: 1 | 2 | 3;
  /** Long from now the mist has lifted, and so many of the others lie open to everybody. Left out as long as it holds. */
  later?: number;
}
/**
 * straight: the big wallet feeds the small one. in: it feeds the pool. refill:
 * the pool feeds the small wallet. home: it pays the big one. arrive: a small
 * wallet lands. The scene keeps back what comes of a flight until it is over.
 */
export type Flight = "straight" | "in" | "refill" | "home" | "arrive";
/** leave: whoever fed the small wallet goes back to where it came from. */
type Way = Flight | "leave";

interface Pt { x: number; y: number }
interface Trip { kind: Way; t0: number; from: Pt; to: Pt; lift: number; ms: number }
interface Bit { x: number; y: number; vx: number; vy: number; fall: number; born: number; life: number; col: string; w: number }

const LAND_ROWS = 135;
const PORT_COLS = 128;
const FPS = 24;
/** Wallets that one bird in the mist stands for. */
const PER_BIRD = 4;
/** How far the leaves in front may move to each side. */
const SWAY = 6;
const FOUND = "#ff6a4d";
const rnd = (n: number) => (Math.random() - 0.5) * 2 * n;
/** Marks something that somebody is looking at. */
function corners(c: Ctx, { x, y }: Pt, r: number, col: string, arm = 5) {
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    R(c, col, x + sx * r - (sx > 0 ? arm - 1 : 0), y + sy * r, arm, 2);
    R(c, col, x + sx * r, y + sy * r - (sy > 0 ? arm - 2 : 0), 2, arm);
  }
}

export class Scene {
  private el: HTMLCanvasElement;
  private c: Ctx;
  private W = 0;
  private H = 0;
  private back!: HTMLCanvasElement;
  /** Everything between the sky and the pool. It shifts a little against the sky. */
  private woods!: HTMLCanvasElement;
  /** The same without any mist between the trees. */
  private bare!: HTMLCanvasElement;
  private front!: HTMLCanvasElement;
  private edge!: HTMLCanvasElement;
  private fog: HTMLCanvasElement[] = [];
  private seats: Pt[] = [];
  private people: Pal[] = PEOPLE;
  private g = 0;
  private hz = 0;
  private pond = { x: 0, w: 0 };
  private post: Pt = { x: 0, y: 0 };
  private deck: Pt = { x: 0, y: 0 };
  private hole: Pt = { x: 0, y: 0 };
  private trip: Trip | null = null;
  private hour: Hour = hourNow();
  private tint = LIGHT[this.hour].tint;
  private sun: Pt = { x: 0, y: 0 };
  /** Feathers and puffs of mist. */
  private bits: Bit[] = [];
  private hid = false;
  /** Where the pointer is, -1 to 1 from the middle, and the same a little behind. */
  private look = { x: 0, y: 0, at: -1e9 };
  private lean = 0;
  private squawkAt = -1e9;
  /** The picture before the light changed, while it fades. */
  private old: { el: HTMLCanvasElement; t0: number } | null = null;
  private was = 0;
  private seenAt = -1e9;
  private raf = 0;
  private last = 0;
  private still = matchMedia("(prefers-reduced-motion: reduce)");
  private state: SceneState = { flock: null, after: 0, mine: false, home: true, figs: 0, trail: null, mist: 3 };
  private shown = 0;
  private came = 0;
  /** How far the mist has lifted, 0 to 1, and how many of the others have been found since. */
  private lifted = 0;
  private open = 0;
  private ro: ResizeObserver;

  constructor(el: HTMLCanvasElement) {
    this.el = el;
    this.c = el.getContext("2d")!;
    this.ro = new ResizeObserver(() => this.build());
    this.ro.observe(el.parentElement!);
    this.build();
    addEventListener("pointermove", this.pointed, { passive: true });
    this.raf = requestAnimationFrame(this.tick);
    if (!this.still.matches) this.start("arrive");
  }
  private pointed = (e: PointerEvent) => {
    const r = this.el.getBoundingClientRect();
    this.look = { x: ((e.clientX - r.left) / r.width) * 2 - 1, y: ((e.clientY - r.top) / r.height) * 2 - 1, at: performance.now() };
  };
  destroy() {
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    removeEventListener("pointermove", this.pointed);
  }
  set(s: SceneState) {
    this.state = s;
  }
  /** Resolves when the bird has landed. */
  fly(kind: Flight): Promise<void> {
    if (this.still.matches) return Promise.resolve();
    return new Promise((r) => setTimeout(r, this.start(kind)));
  }
  /** The bird on the perch has something to say, and everyone in the clearing hears it. False when nobody sits there. */
  squawk(): boolean {
    if (!this.state.home) return false;
    this.squawkAt = this.seenAt = performance.now();
    if (!this.still.matches) this.feathers(this.post.x, this.post.y - 14, 3);
    return true;
  }
  /** Moves the light on to the next part of the day. */
  turn() {
    const [el, c] = layer(this.W, this.H);
    c.drawImage(this.el, 0, 0);
    this.old = this.still.matches ? null : { el, t0: performance.now() };
    this.hour = HOURS[(HOURS.indexOf(this.hour) + 1) % HOURS.length]!;
    this.tint = LIGHT[this.hour].tint;
    this.W = 0;
    this.build();
  }

  private way(kind: Way): { from: Pt; to: Pt; lift: number } {
    const s = this.seats[0] ?? { x: this.W / 2, y: this.hz };
    const pool = { x: s.x, y: s.y - 4 };
    const { hole } = this;
    const home = { x: this.post.x, y: this.post.y - 14 };
    // Right over the head of the bird on the perch.
    const over = { x: this.post.x + 13, y: this.post.y - 33 };
    const ways: Record<Way, [Pt, Pt, number]> = { straight: [hole, over, 7], in: [hole, pool, 12], refill: [pool, over, 9], home: [pool, hole, 12], arrive: [{ x: -34, y: this.H * 0.16 }, home, -6], leave: [over, this.fed, 9] };
    const [from, to, lift] = ways[kind];
    return { from, to, lift };
  }
  /** Where the one who feeds the small wallet came from. */
  private fed: Pt = { x: 0, y: 0 };
  private start(kind: Way) {
    const w = this.way(kind);
    const ms = 1100 + Math.hypot(w.to.x - w.from.x, w.to.y - w.from.y) * 13;
    this.trip = { kind, ...w, ms, t0: performance.now() };
    if (kind === "straight" || kind === "refill") this.fed = w.from;
    if (kind === "straight" || kind === "in") this.feathers(w.from.x, w.from.y, 5);
    if (kind === "refill" || kind === "home") this.puff(w.from);
    return ms;
  }
  private land({ kind, to }: Trip) {
    this.trip = null;
    if (kind === "arrive" || kind === "straight" || kind === "refill") this.feathers(this.post.x, this.post.y - 14, 4);
    if (kind === "in") this.puff(to);
    if (kind === "straight" || kind === "refill") this.start("leave");
  }
  private bit(b: Omit<Bit, "born">) {
    if (this.bits.length < 120) this.bits.push({ ...b, born: performance.now() });
  }
  private feathers(x: number, y: number, n: number) {
    for (let i = 0; i < n; i++) this.bit({ x: x + rnd(8), y: y + rnd(6), vx: rnd(14), vy: -10 - Math.random() * 14, fall: 16, life: 1500 + Math.random() * 1200, col: Math.random() < 0.5 ? P.cream : P.blackL, w: 2 });
  }
  private puff(at: Pt) {
    for (let i = 0; i < 16; i++) this.bit({ x: at.x + rnd(7), y: at.y + rnd(5), vx: rnd(26), vy: rnd(12), fall: -3, life: 500 + Math.random() * 700, col: this.lit(Math.random() < 0.5 ? P.mist : P.mistS), w: 2 + Math.floor(Math.random() * 3) });
  }
  private lit(hex: string) {
    return lit(hex, this.tint);
  }

  private build() {
    const box = this.el.parentElement!.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const tall = box.height > box.width * 1.1;
    const px = Math.max(1, Math.round(tall ? (box.width * dpr) / PORT_COLS : (box.height * dpr) / LAND_ROWS));
    const W = Math.ceil((box.width * dpr) / px);
    const H = Math.ceil((box.height * dpr) / px);
    const u = px / dpr;
    const root = document.documentElement.style;
    root.setProperty("--u", `${u}px`);
    root.setProperty("--ground", `${Math.round(H * (tall ? 0.735 : 0.77)) * u}px`);
    root.setProperty("--t", `${u / Math.max(1, Math.round(u / 1.5))}px`);
    this.el.style.width = `${W * u}px`;
    this.el.style.height = `${H * u}px`;
    if (W === this.W && H === this.H) return;
    this.W = this.el.width = W;
    this.H = this.el.height = H;

    const g = (this.g = Math.round(H * (tall ? 0.735 : 0.77)));
    const hz = (this.hz = g - 9);
    this.pond = tall ? { x: 40, w: W - 74 } : { x: Math.round(W * 0.33), w: Math.round(W * 0.4) };
    this.deck = tall ? { x: 2, y: g - 46 } : { x: Math.round(W * 0.05), y: g - 34 };
    this.post = tall ? { x: 23, y: g - 6 } : { x: Math.round(W * 0.275), y: g - 11 };
    const trunk = tall ? W - 15 : Math.round(W * 0.86);
    const half = tall ? 13 : 15;
    this.hole = { x: trunk - 1, y: g - (tall ? 42 : 36) };

    const [back, sky] = layer(W, H);
    this.sky(sky, W, H, hz);
    const trees = [true, false].map((misty) => {
      const [el, c] = layer(W, H);
      canopy(c, W, hz - 14, tall ? 20 : 17, P.far, 3, "#83bb86");
      if (misty) this.haze(c, W, hz - 24, 26, P.mistS, 7);
      canopy(c, W, hz - 3, tall ? 14 : 12, P.mid, 11, P.far);
      if (misty) this.haze(c, W, hz - 9, 16, P.mistS, 9);
      this.seats = this.roost(c, tall ? 30 : this.pond.x - 4, tall ? W - 26 : this.pond.x + this.pond.w + 6, hz, tall ? 78 : 50);
      return el;
    });
    [this.woods, this.bare] = trees as [HTMLCanvasElement, HTMLCanvasElement];

    const crown = Math.round(tall ? H * 0.36 : H * 0.12);
    const [front, f] = layer(W, H);
    this.ground(f, W, H, g);
    platform(f, this.deck.x, this.deck.y, g, tall ? 26 : 34);
    perch(f, this.post.x, this.post.y, g + 3);
    oldTree(f, trunk, tall ? crown - 16 : 0, g + 4, half);
    hollow(f, this.hole.x, this.hole.y);
    foliage(f, trunk + 6, crown - (tall ? 14 : 8), tall ? 38 : 44, tall ? 26 : 24, 21, [P.dark, P.near, P.leaf]);
    for (const [dx, len] of [[-24, 26], [-16, 15], [12, 22], [-31, 12]] as const)
      for (let y = 0; y < len; y++) {
        R(f, P.near, trunk + dx + Math.round(Math.sin(y * 0.3 + dx)), crown + 6 + y);
        if (y % 5 === 3) R(f, P.leaf, trunk + dx + (y % 2 ? 1 : -1), crown + 6 + y, 2, 1);
      }

    // Wider than the picture, because it sways.
    const [edge, e] = layer(W + SWAY * 2, H);
    e.translate(SWAY, 0);
    const s = tall ? 30 : 40;
    for (const [x, y, l, a] of [[-3, H - 2, s, -0.95], [-6, H - 5, s * 0.85, -0.42], [4, H + 4, s * 0.8, -1.35], [W + 3, H - 2, s, Math.PI + 0.95], [W + 6, H - 5, s * 0.85, Math.PI + 0.42], [W - 4, H + 4, s * 0.8, Math.PI + 1.35], [-4, -2, s * 0.95, 0.75], [-6, 4, s * 0.8, 0.3], [6, -5, s * 0.7, 1.2]] as const) frond(e, x, y, Math.round(l), a, P.ink, "#11383a");

    Object.assign(this, { back, front, edge });
    this.people = PEOPLE.map((p) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, this.lit(v)])));
    this.fog = [this.bank(W, tall ? 40 : 28, 31, 2), this.bank(W, tall ? 34 : 24, 57, 3), this.bank(W, 11, 83, 1)];
    for (const c of [f, ...[...trees, ...this.fog].map((l) => l.getContext("2d")!)]) {
      const [r, gr, bl] = this.tint.map((v) => Math.round(v * 255));
      c.setTransform(1, 0, 0, 1, 0, 0);
      const { width, height } = c.canvas;
      const [keep, k] = layer(width, height);
      k.drawImage(c.canvas, 0, 0);
      c.globalCompositeOperation = "multiply";
      c.fillStyle = `rgb(${r} ${gr} ${bl})`;
      c.fillRect(0, 0, width, height);
      c.globalCompositeOperation = "destination-in";
      c.drawImage(keep, 0, 0);
      c.globalCompositeOperation = "source-over";
    }
    for (const [name, at] of [["bird", { x: this.post.x, y: this.post.y - 14 }], ["deck", { x: this.deck.x + (tall ? 13 : 17), y: this.deck.y - 8 }], ["hole", this.hole], ["sun", this.sun]] as const) {
      root.setProperty(`--${name}-x`, `${at.x * u}px`);
      root.setProperty(`--${name}-y`, `${at.y * u}px`);
    }
    document.documentElement.dataset.hour = this.hour;
    this.draw(performance.now());
  }

  private sky(c: Ctx, W: number, H: number, hz: number) {
    const { sky: tones, sun } = LIGHT[this.hour];
    for (let y = 0; y < H; y++) {
      const v = Math.min(0.999, Math.max(0, y / hz) ** 1.25) * (tones.length - 1);
      const i = Math.floor(v);
      const f = (v - i) * 16;
      for (let x = 0; x < W; x++) R(c, dz(x, y, f) ? tones[i + 1]! : tones[i]!, x, y);
    }
    // The moon stands clear of the hills and of the words; the sun sets into them.
    const up = this.hour === "night";
    const sx = Math.round(W * (up ? 0.17 : 0.6));
    const sy = Math.round(up ? hz - (W < 160 ? 62 : 58) : hz - 34);
    this.sun = { x: sx, y: sy };
    const night = this.hour === "night";
    for (let dy = -22; dy <= 22; dy++)
      for (let dx = -22; dx <= 22; dx++) {
        const d = Math.hypot(dx, dy);
        const dark = night && Math.hypot(dx - 4, dy + 3) < 8;
        if (d < 9.5 && !dark) R(c, sun, sx + dx, sy + dy);
        else if (d < 22 && dz(sx + dx, sy + dy, Math.round((22 - d) * (night ? 0.4 : 0.75)))) R(c, tones[night ? 4 : 5]!, sx + dx, sy + dy);
      }
  }
  /** How misty column x is: nothing over the clearing, everything over the pool. */
  private misty(x: number) {
    const { x: p, w } = this.pond;
    return Math.min(1, Math.max(0, (x - p + 14) / 22)) * Math.min(1, Math.max(0.25, (p + w + 34 - x) / 26));
  }
  /** Still mist lying between two rows of trees: a wavy bank with a soft upper edge. */
  private haze(c: Ctx, W: number, y0: number, h: number, col: string, seed: number) {
    for (let x = 0; x < W; x++) {
      const crest = 3 + Math.sin(x * 0.06 + seed) * 2.5 + Math.sin(x * 0.17 + seed * 2) * 1.5;
      const m = this.misty(x);
      for (let y = 0; y < h; y++) if (dz(x, y0 + y, Math.min(16, (y - crest) * 4) * m)) R(c, col, x, y0 + y);
    }
  }
  /** Bare trees in the mist and the seats on their branches, nearest the middle first. */
  private roost(c: Ctx, x0: number, x1: number, base: number, height: number): Pt[] {
    const seats: Pt[] = [];
    const n = Math.max(2, Math.round((x1 - x0) / 34));
    for (let i = 0; i < n; i++) {
      const x = Math.round(x0 + ((i + 0.5) * (x1 - x0)) / n);
      const top = base - height + Math.round(hash(i, 5) * 12);
      R(c, P.near, x, top, 2, base - top + 4);
      R(c, P.near, x - 1, base - 14, 4, 18);
      for (let y = top + 3, k = 0; y < base - 6; y += 12, k++) {
        const len = 9 + Math.round(hash(i, k) * 6 + k * 0.8);
        for (const side of [-1, 1]) {
          for (let j = 0; j < len; j++) R(c, P.near, x + side * j, y - Math.round(j * 0.16) + (side > 0 ? 3 : 0));
          for (let j = 5; j < len; j += 8) seats.push({ x: x + side * j, y: y - Math.round(j * 0.16) + (side > 0 ? 3 : 0) });
        }
      }
    }
    const mid = { x: (x0 + x1) / 2, y: base - height * 0.45 };
    return seats.sort((a, b) => Math.hypot(a.x - mid.x, a.y - mid.y) - Math.hypot(b.x - mid.x, b.y - mid.y));
  }
  private ground(c: Ctx, W: number, H: number, g: number) {
    const { x: px, w: pw } = this.pond;
    for (let x = 0; x < W; x++) {
      const top = g - Math.round(Math.sin(x * 0.07) * 1.3 + hash(x, 1) * 1.5);
      R(c, P.grass, x, top, 1, H - top);
      R(c, P.grassL, x, top, 1, 1);
      if (hash(x, 2) < 0.4) R(c, P.grassL, x, top - 1);
    }
    for (let y = g + 3; y < H; y++)
      for (let x = 0; x < W; x++) {
        if (dz(x, y, ((y - g) / (H - g)) * 15)) R(c, P.grassD, x, y);
        else if (hash(x, y) < 0.025) R(c, P.grassL, x, y, 1, 2);
      }
    // The path from your perch to the water.
    for (let x = 0; x < px + 10; x++) for (let y = 0; y < 6; y++) if (hash(x, y + 40) < (y === 0 || y === 5 ? 0.5 : 0.96)) R(c, y > 3 || hash(x, y) < 0.15 ? P.pathD : P.path, x, g + 6 + y);
    const cx = px + pw / 2;
    for (let dy = -7; dy <= 7; dy++) {
      const half = Math.round(Math.sqrt(1 - (dy / 7.6) ** 2) * (pw / 2));
      const y = g + 6 + dy;
      R(c, P.grassD, cx - half - 2, y, half * 2 + 4, 1);
      R(c, dy < -3 ? P.waterL : P.water, cx - half, y, half * 2, 1);
      for (let x = cx - half; x < cx + half; x++) {
        if (dy >= -3 && dy < 1 && dz(Math.round(x), y, 8 - (dy + 3) * 2)) R(c, P.waterL, x, y);
        if (dy > 2 && dz(Math.round(x), y, (dy - 2) * 3)) R(c, P.waterD, x, y);
      }
    }
    for (let i = 0; i < pw; i += 3) {
      if (hash(i, 61) < 0.55) continue;
      const h = 5 + Math.round(hash(i, 62) * 7);
      const side = i < pw * 0.2 || i > pw * 0.8;
      if (side) for (let k = 0; k < 2; k++) R(c, k ? P.leafL : P.grassD, px + i + k * 2, g + 5 - h + k * 2, 1, h);
    }
  }
  /** A drifting bank of mist, as wide as the pool's own mist, wrapping round. */
  private bank(W: number, h: number, seed: number, rows: number) {
    const [el, c] = layer(W, h);
    for (let i = 0; i < rows * Math.max(3, Math.round(W / 40)); i++) {
      const cx = hash(i, seed) * W;
      const rx = 13 + hash(i, seed + 1) * 20;
      const ry = 2 + hash(i, seed + 2) * 2.6;
      const cy = ry + 1 + hash(i, seed + 3) * (h - ry * 2 - 2);
      for (let dy = -Math.ceil(ry); dy <= ry; dy++)
        for (let dx = -Math.ceil(rx); dx <= rx; dx++) {
          const d = 1 - Math.hypot(dx / rx, dy / ry);
          if (d <= 0) continue;
          const x = (Math.round(cx + dx) + W) % W;
          const y = Math.round(cy + dy);
          if (dz(x, y, d * 38)) R(c, dy > ry * 0.35 ? P.mistS : P.mist, x, y);
        }
    }
    return el;
  }
  /** Draws a bank over the pool only, with ragged ends. Thin mist leaves out rows. */
  private drift(c: Ctx, i: number, low: number, shift: number, full: 1 | 2 | 3) {
    // When it lifts, it rises and gets thinner.
    const thick = Math.ceil(full * (1 - this.lifted));
    if (!thick) return;
    const y = Math.round(low - this.lifted * 24);
    const el = this.fog[i]!;
    const s = ((Math.floor(shift) % this.W) + this.W) % this.W;
    const { x: p, w } = this.pond;
    const x0 = Math.max(0, p - 6);
    const x1 = Math.min(this.W, p + w + 20);
    c.save();
    c.beginPath();
    for (let row = 0; row < el.height; row += 2) if (thick === 3 || hash(row >> 2, i + 20) < thick * 0.36) c.rect(x0 + Math.round(hash(row, i) * 14), y + row, x1 - x0 - Math.round((hash(row, i) + hash(row, i + 9)) * 14), 2);
    c.clip();
    c.drawImage(el, s - this.W, y);
    c.drawImage(el, s, y);
    c.restore();
  }

  private tick = (now: number) => {
    this.raf = requestAnimationFrame(this.tick);
    if (now - this.last < 1000 / FPS - 2) return;
    this.last = now;
    this.draw(now);
  };

  private draw(now: number) {
    if (!this.back) return;
    const { c, W, state } = this;
    const calm = this.still.matches;
    const t = calm ? 0 : now / 1000;
    const dt = Math.min(0.1, (now - this.was) / 1000);
    this.was = now;
    const night = this.hour === "night";
    this.lean += ((calm ? 0 : this.look.x) - this.lean) * Math.min(1, dt * 4);
    const slide = Math.round(-this.lean * 2);

    c.drawImage(this.back, 0, 0);
    if (night) this.stars(c, t);
    this.passing(c, t);
    const later = state.later !== undefined;
    this.lifted = calm ? +later : Math.min(1, Math.max(0, this.lifted + (later ? dt : -dt) / 1.4));
    for (const [trees, a] of [[this.woods, this.lifted < 1 ? 1 : 0], [this.bare, Math.ceil(this.lifted * 6) / 6]] as const) {
      if (!a) continue;
      c.globalAlpha = a;
      c.drawImage(trees, 0, 0);
      if (slide) c.drawImage(trees, slide, 0);
    }
    c.globalAlpha = 1;
    this.drift(c, 0, this.hz - (W < 160 ? 66 : 46), t * 2, state.mist);

    const room = this.seats.length - 1;
    const after = Math.min(state.after, room);
    const came = this.came;
    this.came = calm || came > after ? after : Math.min(after, came + 0.12);
    if (Math.floor(this.came) > Math.floor(came)) this.feathers(this.seats[Math.floor(this.came)]!.x, this.seats[Math.floor(this.came)]!.y - 4, 5);
    const crowd = Math.min(Math.ceil((state.flock ?? 0) / PER_BIRD), room - after);
    this.shown = calm ? crowd : this.shown > crowd ? crowd : Math.min(crowd, this.shown + 0.3);
    const ghost = GHOST(this.lit(P.dark), this.lit(P.near));
    const mine = state.mine && this.trip?.kind !== "in";
    const seat = (p: Pt, i: number, pal: typeof ghost) => {
      const hop = hash(i, Math.floor(t * 1.5)) < 0.04 ? 1 : 0;
      sprite(c, FAR_BIRD, pal, p.x - 3 + slide, p.y - 6 - hop, hash(i, Math.floor(t / 7 + hash(i) * 7)) < 0.5);
      // At night only the eyes give a bird away.
      if (night && hash(i, Math.floor(t * 0.7)) > 0.15) R(c, P.billL, p.x + slide, p.y - 5 - hop);
    };
    for (let i = 0; i < Math.floor(this.shown); i++) seat(this.seats[1 + after + i]!, i, ghost);
    this.drift(c, 1, this.hz - (W < 160 ? 34 : 24), t * 3.5 + 40, state.mist);
    if (state.mist === 3) this.drift(c, 0, this.hz - (W < 160 ? 50 : 38), t * 2.7 + 77, 3);
    const near = GHOST(this.lit(P.ink), P.billD);
    for (let i = 1; i <= Math.floor(this.came); i++) seat(this.seats[i]!, i + 50, near);
    // One after the other, from left to right, until only yours is left.
    const others = [...Array(Math.floor(this.came)).keys()].map((i) => i + 1).concat([...Array(Math.floor(this.shown)).keys()].map((i) => i + 1 + after)).sort((a, b) => this.seats[a]!.x - this.seats[b]!.x);
    const all = Math.min(state.later ?? 0, others.length);
    const open = this.open;
    this.open = this.lifted < 1 ? 0 : calm ? all : Math.min(all, open + dt * 5);
    if (Math.floor(this.open) > Math.floor(open)) this.feathers(this.seats[others[Math.floor(open)]!]!.x, this.seats[others[Math.floor(open)]!]!.y - 4, 2);
    for (const i of others.slice(0, Math.floor(this.open))) seat(this.seats[i]!, i <= after ? i + 50 : i - 1 - after, GHOST(FOUND, P.billL));
    const own = this.seats[0]!;
    if (mine) {
      sprite(c, WALLED, { d: this.lit(P.barkD), m: this.lit(P.mud), M: this.lit(P.mudL), k: P.ink, y: P.bill }, own.x - 5 + slide, own.y - 10);
      sprite(c, ["yyyyy", ".yyy.", "..y.."], { y: P.bill }, own.x - 2 + slide, own.y - 17 + (Math.sin(t * 3) > 0 ? 1 : 0));
    }
    const looking = later && this.lifted === 1 ? (this.open < all ? "nest" : "pool") : null;
    const target = looking === "nest" ? this.seats[others[Math.floor(this.open)]!]! : looking && mine ? own : null;
    if (target) corners(c, { x: target.x + slide, y: target.y - (target === own ? 4 : 3) }, (target === own ? 10 : 7) + (Math.sin(t * 5) > 0 ? 1 : 0), target === own ? P.cream : FOUND, 4);

    c.drawImage(this.front, 0, 0);
    this.ripples(c, t);
    if (!calm) this.fish(c, t);
    this.tenant(c, t);
    this.drift(c, 2, this.g - 6, t * 5 + 90, 3);
    if (!calm) this.leaves(c, t);

    if (this.trip && now - this.trip.t0 >= this.trip.ms) this.land(this.trip);
    const trip = this.trip;
    const feeding = trip?.kind === "straight" || trip?.kind === "refill";
    if (state.trail && !feeding) this.trail(c, state.trail, t);
    if (state.home) this.figs(c, Math.min(3, state.figs) - (feeding ? 1 : 0));
    if (state.home && trip?.kind !== "arrive") this.sitting(c, t, now);
    const bird = trip ? this.flight(c, trip, (now - trip.t0) / trip.ms, now) : null;
    this.watchers(c, t, bird ?? target, now, feeding ? null : (looking ?? state.trail));
    this.flying(c, now, dt);
    for (let i = 0; i < (night ? 22 : 7); i++) {
      const x = (hash(i, 71) * W + Math.sin(t * 0.4 + i * 2) * 9 + W) % W;
      const y = this.g - 6 - hash(i, 72) * 40 + Math.sin(t * 0.7 + i) * 5;
      const glow = Math.sin(t * 1.7 + i * 1.9);
      if (glow > -0.2) R(c, P.billL, x, y);
      if (night && glow > 0.6) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) R(c, "#7f8a4a", x + dx, y + dy);
    }
    c.drawImage(this.edge, -SWAY + Math.round(Math.max(-1, Math.min(1, this.lean)) * 3 + (calm ? 0 : Math.sin(t * 0.5) * 1.4)), 0);

    if (this.old) {
      const k = (now - this.old.t0) / 900;
      if (k >= 1) this.old = null;
      else {
        c.globalAlpha = Math.ceil((1 - k) * 6) / 6;
        c.drawImage(this.old.el, 0, 0);
        c.globalAlpha = 1;
      }
    }
  }

  private stars(c: Ctx, t: number) {
    for (let i = 0; i < 70; i++) {
      const x = hash(i, 201) * this.W;
      const y = hash(i, 202) ** 1.4 * (this.hz - 30);
      if (Math.hypot(x - this.sun.x, y - this.sun.y) < 12) continue;
      // Behind the words a star looks like a full stop.
      if (Math.abs(x - this.W / 2) < 80 && y < (this.W < 160 ? 80 : 42)) continue;
      if (hash(i, Math.floor(t * 1.3 + hash(i, 203) * 9)) > 0.12) R(c, i % 7 ? "#8fb0c4" : P.cream, x, y);
    }
    const k = (t % 13) / 0.7;
    if (t > 0 && k < 1) {
      const n = Math.floor(t / 13);
      const x = this.W * (0.1 + hash(n, 204) * 0.5) + k * 46;
      const y = 4 + hash(n, 205) * 20 + k * 16;
      for (let i = 0; i < 9; i++) if (i < 4 || i & 1) R(c, i < 2 ? P.cream : "#8fb0c4", x - i * 2, y - i * 0.7);
    }
  }
  /** Now and then a flock crosses the sky, on its way somewhere else. */
  private passing(c: Ctx, t: number) {
    const k = (t % 34) / 15;
    if (t === 0 || k > 1) return;
    const n = Math.floor(t / 34);
    const x = (hash(n, 9) < 0.5 ? k : 1 - k) * (this.W + 60) - 30;
    const back = hash(n, 9) >= 0.5 ? 1 : -1;
    for (let i = 0; i < 7; i++) {
      const arm = Math.ceil(i / 2);
      sprite(c, SPECK[Math.floor(t * 4 + i * 0.6) & 1]!, { k: this.lit(P.near) }, x + back * arm * 8, this.hz * 0.46 + (i & 1 ? arm : -arm) * 4 + Math.sin(t + i) * 1.5);
    }
  }
  private fish(c: Ctx, t: number) {
    const k = (t % 8.5) / 1.1;
    const n = Math.floor(t / 8.5);
    const { x, w } = this.pond;
    const x0 = x + w * (0.25 + hash(n, 31) * 0.35);
    const y0 = this.g + 6;
    if (k < 1) sprite(c, FISH, { s: this.lit("#e08a3c"), S: this.lit(P.billL), k: P.ink }, x0 + k * 18 - 3, y0 - Math.sin(k * Math.PI) * 17 - 3, true, k > 0.5);
    for (const [at, px] of [[0, x0], [1, x0 + 18]] as const) {
      const r = (k - at) * 1.6;
      if (r > 0 && r < 1.6) for (const side of [-1, 1]) R(c, this.lit(P.waterL), px + side * (1 + r * 7) - 1, y0, 3, 1);
      if (r > 0 && r < 0.35) for (const dx of [-2, 0, 2]) R(c, this.lit(P.cream), px + dx, y0 - 2 - (dx ? 0 : 2));
    }
  }
  private leaves(c: Ctx, t: number) {
    for (let i = 0; i < 5; i++) {
      const long = 9 + hash(i, 41) * 6;
      const k = (t / long + hash(i, 42)) % 1;
      const n = Math.floor(t / long + hash(i, 42));
      const top = this.hole.y - 40;
      const x = this.hole.x - 46 + hash(i, n + 43) * 70 - k * 22 + Math.sin(t * 1.6 + i * 2) * 5;
      const wide = Math.sin(t * 3 + i) > 0;
      R(c, this.lit(i & 1 ? P.leafL : P.leaf), x, top + k * (this.g + 4 - top), wide ? 3 : 2, wide ? 1 : 2);
    }
  }
  /** What the small wallet was fed hangs under its perch. */
  private figs(c: Ctx, n: number) {
    for (const dx of [5, 11, -13].slice(0, Math.max(0, n))) {
      R(c, this.lit(P.leafL), this.post.x + dx + 2, this.post.y + 3);
      sprite(c, FIG, BIRD, this.post.x + dx, this.post.y + 4);
    }
  }
  /** Dots from the small wallet back to whoever fed it last. In the mist they end. */
  private trail(c: Ctx, to: "nest" | "pool", t: number) {
    const w = this.way(to === "nest" ? "straight" : "refill");
    const n = Math.max(6, Math.round(Math.hypot(w.to.x - w.from.x, w.to.y - w.from.y) / 7));
    for (let i = 0; i <= n; i++) {
      const e = 1 - (i + ((t * 1.6) % 1)) / (n + 1);
      if (to === "pool" && e < 0.3) continue;
      const at = along(w, e);
      R(c, P.ink, at.x - 1, at.y, 3, 3);
      R(c, to === "nest" ? FOUND : P.bill, at.x - 1, at.y - 1, 2, 2);
    }
    if (to === "nest") corners(c, w.from, 14 + (Math.sin(t * 5) > 0 ? 1 : 0), FOUND);
  }
  private flying(c: Ctx, now: number, dt: number) {
    this.bits = this.bits.filter((b) => now - b.born < b.life);
    for (const b of this.bits) {
      b.vy += b.fall * dt;
      b.vx *= 1 - dt * 1.2;
      b.x += (b.vx + (b.w === 2 && b.fall > 0 ? Math.sin((now - b.born) / 160) * 9 : 0)) * dt;
      b.y += Math.min(b.vy, b.fall === 16 ? 9 : 90) * dt;
      R(c, b.col, b.x, b.y, b.w, 1);
    }
  }

  private ripples(c: Ctx, t: number) {
    const { x, w } = this.pond;
    for (let i = 0; i < 5; i++) {
      const k = (t * 0.25 + hash(i, 5)) % 1;
      R(c, this.lit(P.cream), x + w * (0.2 + hash(i, 6 + Math.floor(t * 0.25 + hash(i, 5))) * 0.6) - k * 4, this.g + 5 + i, Math.round(2 + k * 7), 1);
    }
    // The sun, or the moon, broken up on the water.
    for (let i = 0; i < 8; i++) {
      const wide = 2 + Math.round((Math.sin(t * 2 + i * 1.7) + 1) * 3);
      if (this.sun.x > x && this.sun.x < x + w) R(c, LIGHT[this.hour].sun, this.sun.x - wide / 2 + Math.sin(t + i * 2.1) * 2, this.g + 1 + i, i & 1 ? wide : Math.max(1, wide - 3), 1);
    }
  }
  /** Somebody is home: a bill tip in the slit, and light behind it. */
  private tenant(c: Ctx, t: number) {
    const { x, y } = this.hole;
    R(c, P.bill, x - 1, y - 5, 3, 10);
    R(c, P.billL, x, y - 6, 1, 11);
    const out = Math.sin(t * 0.9) > 0.2 ? 1 : 0;
    sprite(c, [".oyYYk", "oyyyyk", "oo.oyk", "o...ok"], BIRD, x - 6 - out, y - 2);
    for (let i = 0; i < 4; i++) {
      const k = (t * 0.4 + i / 4) % 1;
      if (k < 0.7) R(c, P.billL, x + Math.round(Math.sin(i * 2.4) * (HOLLOW.w / 2 + 1)), y - 6 - k * 12);
    }
  }
  private sitting(c: Ctx, t: number, now: number) {
    const cry = now - this.squawkAt;
    const loud = cry < 900;
    const hop = loud && !this.still.matches ? Math.round(Math.abs(Math.sin((cry / 900) * Math.PI * 3)) * 3) : 0;
    const bob = !loud && Math.sin(t * 1.6) > 0.55 ? 1 : 0;
    // It watches the pointer while that moves, and looks around by itself otherwise.
    const back = now - this.look.at < 4000 ? (this.look.x + 1) / 2 < this.post.x / this.W : hash(3, Math.floor(t / 4)) < 0.3;
    const x = this.post.x - (back ? 17 : 10);
    const y = this.post.y - FEET - hop;
    if (loud) {
      sprite(c, SQUAWK, BIRD, x, y, back);
      sprite(c, PERCHED.slice(12, 14), BIRD, x, y + 12, back);
      const ring = Math.floor(cry / 110) % 4;
      for (let i = 0; i <= ring; i++) for (let a = -2; a <= 2; a++) R(c, P.cream, x + (back ? -4 - i * 4 + Math.abs(a) : 30 + i * 4 - Math.abs(a)), y + 6 + a * (2 + i), 1, 2);
    } else sprite(c, PERCHED.slice(0, 14), BIRD, x, y + bob, back);
    sprite(c, PERCHED.slice(14), BIRD, x, y + 14, back);
    if (!loud && hash(4, Math.floor(t * 5)) < 0.04) R(c, P.black, x + (back ? 17 : 9), y + 5 + bob, 2, 1);
  }
  private flight(c: Ctx, trip: Trip, k: number, now: number): Pt {
    const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
    const at = along(trip, e);
    const left = trip.to.x < trip.from.x;
    // In the mist a bird is only a shape: colours go when it enters and come back when it leaves.
    const { x: px, w: pw } = this.pond;
    const roost = (p: Pt) => p.x > px && p.x < px + pw + 6 && p !== this.hole;
    const misty = roost(trip.to) ? e > 0.72 : roost(trip.from) ? e < 0.28 : false;
    if (misty !== this.hid) {
      this.hid = misty;
      this.puff(at);
    }
    const pal = misty ? GHOST(this.lit(P.near), this.lit(P.mid)) : BIRD;
    const x = Math.round(at.x - 16);
    const y = Math.round(at.y - 4);
    sprite(c, FLYING, pal, x, y, left);
    const beat = Math.floor(now / 110) % 4;
    const wx = left ? x + 14 : x + 6;
    if (beat === 0) sprite(c, WING_UP, pal, wx, y - 6, left);
    else if (beat === 2) sprite(c, WING_UP, pal, wx, y + 5, left, true);
    else sprite(c, WING_MID, pal, wx, y + 2, left);
    if (trip.kind !== "arrive" && trip.kind !== "leave") sprite(c, FIG, pal, left ? x - 2 : x + 30, y + 5);
    return at;
  }
  private watchers(c: Ctx, t: number, bird: Pt | null, now: number, trail: SceneState["trail"]) {
    const lamp = this.hour === "night";
    const seen = now - this.look.at < 2500;
    const inMist = bird && bird.x > this.pond.x + 8 && bird.x < this.hole.x - 34;
    if (bird && !inMist) this.seenAt = now;
    const spots = this.W < 160 ? [2, 13] : [3, 18];
    spots.forEach((dx, i) => {
      const x = this.deck.x + dx;
      const y = this.deck.y - WATCHER.length;
      const flip = bird ? bird.x < x : seen ? (this.look.x + 1) * (this.W / 2) < x + 5 : hash(i, Math.floor(t / 5 + i * 0.5)) < 0.22;
      sprite(c, WATCHER, this.people[i]!, x, y, flip);
      // Glass catches the light now and then.
      if (hash(i, Math.floor(t * 2)) < 0.12) R(c, P.cream, x + (flip ? 1 : 9), y + 4);
      const mark = trail === "pool" ? UNSURE : trail || now - this.seenAt < 500 ? SEEN : null;
      if (mark) sprite(c, mark, { y: P.bill }, x + 3, y - 7 - (Math.floor(t * (trail ? 2 : 6)) & 1));
    });
    if (!lamp) return;
    const lx = this.deck.x + (this.W < 160 ? 24 : 31);
    const ly = this.deck.y + 6;
    const wide = 9 + (hash(1, Math.floor(t * 6)) < 0.3 ? 1 : 0);
    for (let dy = -wide; dy <= wide; dy++) for (let dx = -wide; dx <= wide; dx++) if (dz(lx + dx, ly + dy, Math.round((wide - Math.hypot(dx, dy)) * 1.1))) R(c, "#c98a35", lx + dx, ly + dy);
    R(c, P.ink, lx - 1, ly - 3, 4, 7);
    R(c, P.billL, lx, ly - 2, 2, 5);
  }
}

/** A point on the arc of a flight. */
function along(w: { from: Pt; to: Pt; lift: number }, e: number): Pt {
  return { x: w.from.x + (w.to.x - w.from.x) * e, y: w.from.y + (w.to.y - w.from.y) * e - Math.sin(e * Math.PI) * w.lift };
}
