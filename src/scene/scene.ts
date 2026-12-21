/**
 * The forest: a clearing that everyone watches, a misty pool full of other
 * birds, and an old tree with a hollow. One canvas on a coarse grid, scaled by
 * a whole number of device pixels. It draws what it is told and nothing else:
 * one bird in the mist for every few wallets that have deposited.
 */
import { BIRD, FAR_BIRD, FEET, FLYING, GHOST, HOLLOW, type Ctx, type Nest, P, PEOPLE, PERCHED, R, SEEN, WATCHER, WING_MID, WING_UP, canopy, dz, foliage, frond, hash, hollow, layer, oldTree, perch, platform, sprite } from "./art.ts";

export interface SceneState {
  /** Wallets that have deposited into the pool, or null while that is being read. */
  flock: number | null;
  /** Your deposits in the pool. Only your own screen marks them. */
  mine: number;
  /** Your bird sits in the clearing: money in a public wallet. */
  home: boolean;
  nest: Nest;
  /** How well the mist hides you, 1 (thin) to 3 (thick). The app sets it from its privacy checks. */
  mist: 1 | 2 | 3;
}
/** in: clearing to mist. nest: mist to hollow. out: hollow to far away. back: mist to clearing, in plain view. */
export type Flight = "in" | "nest" | "out" | "back";

interface Pt { x: number; y: number }
interface Trip { kind: Flight; t0: number; from: Pt; to: Pt; lift: number; ms: number }

const LAND_ROWS = 135;
const PORT_COLS = 128;
const FPS = 24;
/** Wallets that one bird in the mist stands for. */
const PER_BIRD = 4;

export class Scene {
  private c: Ctx;
  private W = 0;
  private H = 0;
  private back!: HTMLCanvasElement;
  private front!: HTMLCanvasElement;
  private edge!: HTMLCanvasElement;
  private fog: HTMLCanvasElement[] = [];
  private seats: Pt[] = [];
  private g = 0;
  private hz = 0;
  private pond = { x: 0, w: 0 };
  private post: Pt = { x: 0, y: 0 };
  private deck: Pt = { x: 0, y: 0 };
  private hole: Pt = { x: 0, y: 0 };
  private trip: Trip | null = null;
  /** The flight that just ended. Its outcome stays in the picture until the app sends the new state. */
  private landed: Flight | null = null;
  private seenAt = -1e9;
  private raf = 0;
  private last = 0;
  private still = matchMedia("(prefers-reduced-motion: reduce)");
  private state: SceneState = { flock: null, mine: 0, home: true, nest: "bare", mist: 3 };
  private shown = 0;
  private ro: ResizeObserver;

  constructor(private el: HTMLCanvasElement) {
    this.c = el.getContext("2d")!;
    this.ro = new ResizeObserver(() => this.build());
    this.ro.observe(el.parentElement!);
    this.build();
    this.raf = requestAnimationFrame(this.tick);
  }
  destroy() {
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
  }
  set(s: SceneState) {
    this.state = s;
    this.landed = null;
  }
  /** Resolves when the bird has landed. */
  fly(kind: Flight): Promise<void> {
    if (this.still.matches) return Promise.resolve();
    const pool = this.seats[Math.floor(this.seats.length / 2)] ?? { x: this.W / 2, y: this.hz };
    const home = { x: this.post.x, y: this.post.y - 14 };
    const away = { x: this.W + 30, y: this.H * 0.2 };
    const [from, to, lift] = { in: [home, pool, 22], nest: [pool, this.hole, 16], out: [this.hole, away, 6], back: [pool, home, 18] }[kind] as [Pt, Pt, number];
    const ms = 1100 + Math.hypot(to.x - from.x, to.y - from.y) * 13;
    this.trip = { kind, from, to, lift, ms, t0: performance.now() };
    return new Promise((r) => setTimeout(r, ms));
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

    const [back, b] = layer(W, H);
    this.sky(b, W, H, hz);
    canopy(b, W, hz - 14, tall ? 20 : 17, P.far, 3, P.sky4);
    this.haze(b, W, hz - 24, 26, P.mistS, 7);
    canopy(b, W, hz - 3, tall ? 14 : 12, P.mid, 11, P.far);
    this.haze(b, W, hz - 9, 16, P.mistS, 9);
    this.seats = this.roost(b, tall ? 30 : this.pond.x - 4, tall ? W - 26 : this.pond.x + this.pond.w + 6, hz, tall ? 78 : 50);

    const crown = Math.round(tall ? H * 0.36 : H * 0.12);
    const [front, f] = layer(W, H);
    this.ground(f, W, H, g);
    platform(f, this.deck.x, this.deck.y, g, tall ? 26 : 34);
    perch(f, this.post.x, this.post.y, g + 3);
    oldTree(f, trunk, tall ? crown - 16 : 0, g + 4, half);
    foliage(f, trunk + 6, crown - (tall ? 14 : 8), tall ? 38 : 44, tall ? 26 : 24, 21, [P.dark, P.near, P.leaf]);
    for (const [dx, len] of [[-24, 26], [-16, 15], [12, 22], [-31, 12]] as const)
      for (let y = 0; y < len; y++) {
        R(f, P.near, trunk + dx + Math.round(Math.sin(y * 0.3 + dx)), crown + 6 + y);
        if (y % 5 === 3) R(f, P.leaf, trunk + dx + (y % 2 ? 1 : -1), crown + 6 + y, 2, 1);
      }

    const [edge, e] = layer(W, H);
    const s = tall ? 30 : 40;
    for (const [x, y, l, a] of [[-3, H - 2, s, -0.95], [-6, H - 5, s * 0.85, -0.42], [4, H + 4, s * 0.8, -1.35], [W + 3, H - 2, s, Math.PI + 0.95], [W + 6, H - 5, s * 0.85, Math.PI + 0.42], [W - 4, H + 4, s * 0.8, Math.PI + 1.35], [-4, -2, s * 0.95, 0.75], [-6, 4, s * 0.8, 0.3], [6, -5, s * 0.7, 1.2]] as const) frond(e, x, y, Math.round(l), a, P.ink, P.sky1);

    Object.assign(this, { back, front, edge });
    this.fog = [this.bank(W, tall ? 40 : 28, 31, 2), this.bank(W, tall ? 34 : 24, 57, 3), this.bank(W, 11, 83, 1)];
    this.draw(performance.now());
  }

  private sky(c: Ctx, W: number, H: number, hz: number) {
    const tones = [P.sky0, P.sky1, P.sky2, P.sky3, P.sky4, P.sky5];
    for (let y = 0; y < H; y++) {
      const v = Math.min(0.999, Math.max(0, y / hz) ** 1.25) * (tones.length - 1);
      const i = Math.floor(v);
      const f = (v - i) * 16;
      for (let x = 0; x < W; x++) R(c, dz(x, y, f) ? tones[i + 1]! : tones[i]!, x, y);
    }
    const sx = Math.round(W * 0.6);
    const sy = Math.round(hz - 34);
    for (let dy = -22; dy <= 22; dy++)
      for (let dx = -22; dx <= 22; dx++) {
        const d = Math.hypot(dx, dy);
        if (d < 9.5) R(c, P.sun, sx + dx, sy + dy);
        else if (d < 22 && dz(sx + dx, sy + dy, Math.round((22 - d) * 0.75))) R(c, P.sky5, sx + dx, sy + dy);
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
  private drift(c: Ctx, i: number, y: number, shift: number, thick: 1 | 2 | 3) {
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
    const { c, W, landed } = this;
    const state: SceneState = landed === "in" ? { ...this.state, home: false, mine: Math.max(1, this.state.mine) } : landed === "nest" ? { ...this.state, nest: "full" } : landed === "back" ? { ...this.state, home: true } : this.state;
    const t = this.still.matches ? 0 : now / 1000;
    c.drawImage(this.back, 0, 0);
    this.drift(c, 0, this.hz - (W < 160 ? 66 : 46), t * 2, state.mist);

    const others = Math.min(Math.ceil((state.flock ?? 0) / PER_BIRD), this.seats.length - 3);
    this.shown = this.still.matches ? others : Math.min(others, this.shown + 0.6);
    const ghost = GHOST(P.dark, P.near);
    const mine = GHOST(P.dark, P.bill);
    const seat = (p: Pt, i: number, pal: typeof ghost) => {
      const hop = hash(i, Math.floor(t * 1.5)) < 0.04 ? 1 : 0;
      sprite(c, FAR_BIRD, pal, p.x - 3, p.y - 6 - hop, hash(i, Math.floor(t / 7 + hash(i) * 7)) < 0.5);
    };
    for (let i = 0; i < Math.floor(this.shown); i++) seat(this.seats[i + 3]!, i, ghost);
    for (let i = 0; i < Math.min(3, state.mine); i++) seat(this.seats[i]!, i + 90, mine);
    this.drift(c, 1, this.hz - (W < 160 ? 34 : 24), t * 3.5 + 40, state.mist);
    if (state.mist === 3) this.drift(c, 0, this.hz - (W < 160 ? 50 : 38), t * 2.7 + 77, 3);
    if (state.mine > 0 && this.trip?.kind !== "in") {
      const p = this.seats[0]!;
      sprite(c, ["yyyyy", ".yyy.", "..y.."], { y: P.bill }, p.x - 2, p.y - 13 + (Math.sin(t * 3) > 0 ? 1 : 0));
    }

    c.drawImage(this.front, 0, 0);
    this.ripples(c, t);
    hollow(c, this.hole.x, this.hole.y, state.nest);
    if (state.nest === "full") this.tenant(c, t);
    this.drift(c, 2, this.g - 6, t * 5 + 90, 3);

    const trip = this.trip;
    let bird: Pt | null = null;
    if (trip) {
      const k = (now - trip.t0) / trip.ms;
      if (k >= 1) {
        this.trip = null;
        this.landed = trip.kind;
      }
      else bird = this.flight(c, trip, k, now);
    }
    if (state.home && trip?.kind !== "in" && trip?.kind !== "back") this.sitting(c, t);
    this.watchers(c, t, bird, now);
    for (let i = 0; i < 7; i++) {
      const x = (hash(i, 71) * W + Math.sin(t * 0.4 + i * 2) * 9 + W) % W;
      const y = this.g - 6 - hash(i, 72) * 40 + Math.sin(t * 0.7 + i) * 5;
      if (Math.sin(t * 1.7 + i * 1.9) > -0.2) R(c, P.billL, x, y);
    }
    c.drawImage(this.edge, 0, 0);
  }

  private ripples(c: Ctx, t: number) {
    const { x, w } = this.pond;
    for (let i = 0; i < 5; i++) {
      const k = (t * 0.25 + hash(i, 5)) % 1;
      R(c, P.cream, x + w * (0.2 + hash(i, 6 + Math.floor(t * 0.25 + hash(i, 5))) * 0.6) - k * 4, this.g + 5 + i, Math.round(2 + k * 7), 1);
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
  private sitting(c: Ctx, t: number) {
    const bob = Math.sin(t * 1.6) > 0.55 ? 1 : 0;
    const back = hash(3, Math.floor(t / 4)) < 0.3;
    const x = this.post.x - (back ? 17 : 10);
    const y = this.post.y - FEET;
    sprite(c, PERCHED.slice(0, 14), BIRD, x, y + bob, back);
    sprite(c, PERCHED.slice(14), BIRD, back ? x : x, y + 14, back);
    if (hash(4, Math.floor(t * 5)) < 0.04) R(c, P.black, x + (back ? 17 : 9), y + 5 + bob, 2, 1);
  }
  private flight(c: Ctx, trip: Trip, k: number, now: number): Pt {
    const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
    const at = { x: trip.from.x + (trip.to.x - trip.from.x) * e, y: trip.from.y + (trip.to.y - trip.from.y) * e - Math.sin(e * Math.PI) * trip.lift };
    const left = trip.to.x < trip.from.x;
    // In the mist a bird is only a shape: colours go when it enters and come back when it leaves.
    const misty = trip.kind === "in" ? e > 0.72 : trip.kind === "nest" || trip.kind === "back" ? e < 0.28 : false;
    const pal = misty ? GHOST(P.near, P.mid) : BIRD;
    const x = Math.round(at.x - 16);
    const y = Math.round(at.y - 4);
    sprite(c, FLYING, pal, x, y, left);
    const beat = Math.floor(now / 110) % 4;
    const wx = left ? x + 14 : x + 6;
    if (beat === 0) sprite(c, WING_UP, pal, wx, y - 6, left);
    else if (beat === 2) sprite(c, WING_UP, pal, wx, y + 5, left, true);
    else sprite(c, WING_MID, pal, wx, y + 2, left);
    return at;
  }
  private watchers(c: Ctx, t: number, bird: Pt | null, now: number) {
    const inMist = bird && bird.x > this.pond.x + 8 && bird.x < this.hole.x - 34;
    if (bird && !inMist) this.seenAt = now;
    const spots = this.W < 160 ? [2, 13] : [3, 18];
    spots.forEach((dx, i) => {
      const x = this.deck.x + dx;
      const y = this.deck.y - WATCHER.length;
      const flip = bird ? bird.x < x : hash(i, Math.floor(t / 5 + i * 0.5)) < 0.22;
      sprite(c, WATCHER, PEOPLE[i]!, x, y, flip);
      if (now - this.seenAt < 500) sprite(c, SEEN, { y: P.bill }, x + 3, y - 7 - (Math.floor(t * 6) & 1));
    });
  }
}
