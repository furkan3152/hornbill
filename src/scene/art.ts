/** The forest's pixel art: palette, dither, sprites and still objects. Every shape is code; there are no image files. */
export const P = {
  far: "#5da07a",
  mid: "#2f6f5b",
  near: "#1a4c43",
  dark: "#0f302e",
  ink: "#07181a",
  mist: "#e6f1cf",
  mistS: "#b4d6b0",
  leaf: "#3f8f4a",
  leafL: "#83bf4e",
  grass: "#4f9247",
  grassL: "#9ccb5a",
  grassD: "#2b6140",
  path: "#c69a5b",
  pathD: "#946a3e",
  bark: "#4a3028",
  barkL: "#7b5139",
  barkD: "#2a1a18",
  mud: "#a86c3d",
  mudL: "#cf9558",
  water: "#4c9c8c",
  waterL: "#a9d9b4",
  waterD: "#2a6b66",
  bam: "#d9b95c",
  bamD: "#98752f",
  black: "#15181f",
  blackL: "#38424f",
  cream: "#fbf2d3",
  bill: "#ffc62e",
  billL: "#ffe889",
  billD: "#ee7f1f",
  red: "#cf3b26",
  skin: "#d99a6c",
  khaki: "#b9a368",
  khakiD: "#7d6c42",
} as const;

export type Ctx = CanvasRenderingContext2D;
export type Pal = Readonly<Record<string, string>>;

const B4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
/** Ordered 4x4 dither: whether pixel (x, y) is on at level 0..16. */
export const dz = (x: number, y: number, level: number) => B4[((y & 3) << 2) | (x & 3)]! < level;

export function R(c: Ctx, col: string, x: number, y: number, w = 1, h = 1) {
  c.fillStyle = col;
  c.fillRect(Math.round(x), Math.round(y), w, h);
}

/** A stable hash of two integers to [0, 1). */
export function hash(a: number, b = 0) {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((b + 0x7f4a7c15) | 0, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

export function layer(w: number, h: number): [HTMLCanvasElement, Ctx] {
  const c = document.createElement("canvas");
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  return [c, c.getContext("2d")!];
}

/** Draws rows of characters; `.` is clear. */
export function sprite(c: Ctx, rows: readonly string[], pal: Pal, x: number, y: number, flip = false, flipY = false) {
  const w = Math.max(...rows.map((r) => r.length));
  rows.forEach((row, j) => {
    for (let i = 0; i < row.length; i++) {
      const col = pal[row[i]!];
      if (col) R(c, col, x + (flip ? w - 1 - i : i), y + (flipY ? rows.length - 1 - j : j));
    }
  });
}

// ---------- the hornbill ----------

export const BIRD: Pal = { k: P.black, K: P.blackL, w: P.cream, y: P.bill, Y: P.billL, o: P.billD, r: P.red, g: "#6b6a5a" };
/** The same bird as anyone sees it in the mist: a shape. */
export const GHOST = (body: string, bill: string): Pal => ({ k: body, K: body, w: body, y: bill, Y: bill, o: bill, r: body, g: body });

/** Sitting, facing right. The feet are at row 27. */
export const PERCHED = [
  "...........oyyyyy..........",
  "..........oyYYYYYyy........",
  ".........kkyyyyyyyyyo......",
  "........kkkkyyyyyyyyyyo....",
  ".......kkkkkkyYYYYYYYyyy...",
  ".......kkwrkkyyyyyyYYYYyy..",
  ".......kkkkkkoyyyyyyyyYYyy.",
  ".......wkkkkkkkkkoooyyyyyy.",
  ".......wwkkkkoyyyyyyooyyyyo",
  ".......wwwwk...ooooyyyoyyyo",
  "......wwwww........ooyo.yo.",
  "......wwwww..........oo.o..",
  ".....wwwwww................",
  ".....wwwwwk................",
  "....kkwwwkkk...............",
  "...kkkkkkkkkk..............",
  "..kkKkkkkkkkk..............",
  "..kkKKkkkkkkkk.............",
  "..kkkKKkkkkkkk.............",
  "..kwwwkKKkkkkk.............",
  "..kwwwwwkKkkkk.............",
  "..kkwwwwwkkkkk.............",
  "..kkkkkwwkkkk..............",
  "...kkKkkkkkkk..............",
  "...kkkKkkkww...............",
  "....kkkkkwwww..............",
  "....wwkkkww.g.g............",
  "....www....gg.gg...........",
  "...wwww....................",
  "...wwww....................",
  "...kkkk....................",
  "...kkkk....................",
  "...wwww....................",
  "....ww.....................",
];
export const FEET = 28;

/** Flying to the right, without the near wing. */
export const FLYING = [
  "......................oyyyy......",
  ".....................kyYYYYyyo...",
  "....................kkkyyyyyyyyo.",
  "..............wwwwwkkrkkyYYYYYyyo",
  "wwwkk....kkkkkkwwwwwkkkkoyyyyyyyy",
  "wwwkkwwkkkkkkkkkwwwwkkk...ooooyyo",
  ".wwkkwwkkkkkkkkkkkk...........oo.",
  "...kkwwwkkkkkkkkk................",
  "........wwwwkkk..................",
];
/** The near wing: raised, level; lowered is the raised one upside down. */
export const WING_UP = [
  "..kk.k.......",
  ".kwkkwk.k....",
  ".kwwkwwkk....",
  "..kkkkkkkk...",
  "..kkKkkkkk...",
  "...kwwwwkkk..",
  "...kkwwwwkk..",
  "....kkkkkkkk.",
  "....kkKKkkkk.",
  ".....kkkkkkk.",
];
export const WING_MID = ["wwkkkkkkkk...", "wwwkkwwwkkkk.", ".wwkkkwwwkkkk", "...kkkkkkkkk."];

/** The bill wide open, over the head of the perched bird. */
export const SQUAWK = [
  "...........oyyyyyyy........",
  "..........oyYYYYYYyyy......",
  ".........kkyyyyyyyyyyyo....",
  "........kkkkyyyyyyoooyyo...",
  ".......kkkkkkyyyoo...ooyo..",
  ".......kkwrkkorr.......oo..",
  ".......kkkkkkorr...........",
  ".......wkkkkkoyyo..........",
  ".......wwkkkkoyyyyo........",
  ".......wwwwk..ooyyyyo......",
  "......wwwww.....ooyyyo.....",
  "......wwwww.......oooo.....",
];
/** A fish, halfway through its jump. */
export const FISH = ["..ss..s", ".sSSsss", "sksSSs.", ".sSSsss", "..ss..s"];
/** Birds too far off to be anyone, wings up and wings down. */
export const SPECK = [["k...k", ".k.k.", "..k.."], [".....", "kk.kk", "..k.."]] as const;

/** The light over the forest. It follows the visitor's own clock; pressing the sun moves it on. */
export type Hour = "dawn" | "day" | "dusk" | "night";
export const HOURS: readonly Hour[] = ["dawn", "day", "dusk", "night"];
/** Sky from top to horizon, and what the light does to everything under it. The top stays dark enough to read on. */
export const LIGHT: Record<Hour, { sky: readonly string[]; tint: readonly [number, number, number]; sun: string }> = {
  dawn: { sky: ["#1c2040", "#36305a", "#6f4a70", "#bd6f78", "#eca587", "#fbe0b0"], tint: [1, 0.87, 0.9], sun: "#fff0c9" },
  day: { sky: ["#0c3a45", "#155662", "#267a78", "#53a489", "#9bcf98", "#e6f1b8"], tint: [1, 1, 1], sun: "#fff6cf" },
  dusk: { sky: ["#1b1836", "#3d2350", "#77325a", "#bd4f50", "#ea8a4c", "#ffd37f"], tint: [1, 0.8, 0.74], sun: "#ffe08a" },
  night: { sky: ["#050c1e", "#0a1833", "#12294a", "#1c3f60", "#31607a", "#5f8f98"], tint: [0.46, 0.6, 0.84], sun: "#eef3dc" },
};
export const hourNow = (h = new Date().getHours()): Hour => (h < 5 ? "night" : h < 8 ? "dawn" : h < 17 ? "day" : h < 20 ? "dusk" : "night");
export const lit = (hex: string, [r, g, b]: readonly [number, number, number]) => {
  const n = parseInt(hex.slice(1), 16);
  return `#${(((Math.round((n >> 16) * r) << 16) | (Math.round(((n >> 8) & 255) * g) << 8) | Math.round((n & 255) * b)) + 0x1000000).toString(16).slice(1)}`;
};

/** One bird resting far off, five pixels of body and a bill. */
export const FAR_BIRD = [
  "...yy...",
  "..kkyyy.",
  "..kk..y.",
  ".kkk....",
  ".kkkk...",
  ".kkk....",
  ".kk.....",
  ".k......",
  ".k......",
];

// ---------- the birdwatchers ----------

const PERSON: Pal = { h: P.khaki, H: P.khakiD, s: P.skin, b: P.black, B: P.blackL, l: P.waterL, c: "#c8553d", C: "#8f3527", p: "#3b4a5c", n: P.barkD };
/** Binoculars up, facing right. */
export const WATCHER = [
  "...hhhh....",
  "..hhhhhh...",
  ".HHHHHHHHH.",
  "...ssss....",
  "...sssbBBl.",
  "...sssbBBl.",
  "...ss.ss...",
  "..ccccs....",
  ".cccccc....",
  ".cCcccc....",
  ".cCccc.....",
  "..cccc.....",
  "..pppp.....",
  "..pp.pp....",
  "..pp.pp....",
  "..nn.nnn...",
];
export const PEOPLE: Pal[] = [PERSON, { ...PERSON, c: "#5a7fa8", C: "#3d5877", h: "#e2d6a8", H: "#a8986a" }];

/** A small notebook-tick that floats over a watcher who has seen something. */
export const SEEN = [".yy.", ".yy.", ".yy.", "....", ".yy."];
/** And one who has lost the trail. */
export const UNSURE = ["yyy.", "..yy", ".yy.", "....", ".yy."];
/** What a hornbill brings home. */
export const FIG = [".oo..", "oyyo.", "oyyo.", ".oo.."];

// ---------- still objects ----------

/** Rounded tree crowns along a line, one tone. */
export function canopy(c: Ctx, w: number, base: number, size: number, col: string, seed: number, hi?: string) {
  for (let x = -size; x < w + size; x += Math.round(size * (0.55 + hash(x, seed) * 0.5))) {
    const r = Math.round(size * (0.55 + hash(x, seed + 1) * 0.45));
    const top = base - Math.round(size * (0.3 + hash(x, seed + 2) * 1.1));
    for (let dy = -r; dy <= r; dy++) {
      const half = Math.round(Math.sqrt(r * r - dy * dy) * 1.15);
      R(c, col, x - half, top + dy, half * 2, 1);
      if (hi && dy < 0) for (let i = -half; i < half; i++) if (dz(x + i, top + dy, Math.round((-dy / r) * 9 - 3 - (i / half) * 4))) R(c, hi, x + i, top + dy);
    }
    R(c, col, x - Math.round(r * 0.9), top, Math.round(r * 1.8), base - top + 2);
  }
  R(c, col, 0, base, w, 40);
}

/** A mass of leaves: overlapping clumps, lit from the upper left. */
export function foliage(c: Ctx, cx: number, cy: number, rx: number, ry: number, seed: number, tones: readonly [string, string, string]) {
  const n = Math.round((rx * ry) / 9);
  for (let pass = 0; pass < 3; pass++)
    for (let i = 0; i < n; i++) {
      const a = hash(i, seed + pass) * Math.PI * 2;
      const d = Math.sqrt(hash(i, seed + 7 + pass)) * (pass === 0 ? 1 : pass === 1 ? 0.9 : 0.75);
      const x = Math.round(cx + Math.cos(a) * rx * d - pass);
      const y = Math.round(cy + Math.sin(a) * ry * d - pass * 1.5);
      const s = pass === 0 ? 4 : pass === 1 ? 2 : 1;
      R(c, tones[pass]!, x - s, y, s * 2 + 1, s);
      R(c, tones[pass]!, x - s + 1, y - 1, Math.max(1, s * 2 - 1), s + 2);
    }
}

/** The old tree with the hollow. `x` is the middle of the trunk; `top` is where the crown hides it. */
export function oldTree(c: Ctx, x: number, top: number, ground: number, half: number) {
  for (let y = top; y <= ground + 3; y++) {
    const k = Math.max(0, 1 - (ground - y) / 26);
    const flare = Math.round(k * k * k * half * 1.5);
    const wob = Math.round(Math.sin(y * 0.11) * 1.2);
    const l = x - half - flare + wob;
    const r = x + half + flare + wob;
    R(c, P.bark, l, y, r - l, 1);
    R(c, P.barkL, l, y, 2, 1);
    for (let i = l + 2; i < l + 9; i++) if (dz(i, y, 9 - (i - l))) R(c, P.barkL, i, y);
    for (let i = r - 9; i < r; i++) if (dz(i, y, 17 - (r - i) * 2)) R(c, P.barkD, i, y);
    for (let i = l + 3; i < r - 2; i++) if (hash(i, y >> 3) < 0.13 && hash(i, y) < 0.8) R(c, P.barkD, i, y);
  }
  for (let i = 0; i < half * 2; i++) if (hash(i, 91) < 0.6) R(c, i & 1 ? P.leaf : P.grassD, x - half + i, ground - 3 - Math.round(hash(i, 92) * 8), 1, 2 + Math.round(hash(i, 93) * 3));
}

export const HOLLOW = { w: 17, h: 23 };
/** The hollow, centred on (x, y), walled up with mud but for one slit. */
export function hollow(c: Ctx, x: number, y: number) {
  const rx = HOLLOW.w / 2;
  const ry = HOLLOW.h / 2;
  for (let dy = -12; dy <= 12; dy++)
    for (let dx = -10; dx <= 10; dx++) {
      const d = (dx / rx) ** 2 + (dy / ry) ** 2;
      if (d > 1.45) continue;
      if (d > 1) R(c, dy < 0 && dx < 3 ? P.mudL : dx < 0 ? P.barkL : P.barkD, x + dx, y + dy);
      else R(c, hash(dx, dy) < 0.16 ? P.barkL : dz(x + dx, y + dy, 5 - dx - dy) ? P.mudL : P.mud, x + dx, y + dy);
    }
  R(c, P.ink, x - 1, y - 7, 3, 14);
  R(c, P.ink, x, y - 8, 1, 16);
}

/** The platform the birdwatchers stand on. `x` is its left edge, `deck` its floor. */
export function platform(c: Ctx, x: number, deck: number, ground: number, w: number) {
  for (const px of [x + 3, x + w - 5]) {
    R(c, P.bamD, px, deck, 3, ground - deck + 2);
    R(c, P.bam, px, deck, 1, ground - deck + 2);
    for (let y = deck + 6; y < ground; y += 8) R(c, P.barkD, px, y, 3, 1);
  }
  const span = w - 8;
  for (let i = 0; i < span; i++) {
    const y = deck + 4 + Math.round((i / span) * (ground - deck - 8));
    R(c, P.bamD, x + 4 + i, y, 1, 2);
    R(c, P.bamD, x + 4 + i, deck + ground - y, 1, 2);
  }
  R(c, P.barkD, x, deck + 3, w, 1);
  R(c, P.bam, x, deck, w, 2);
  R(c, P.bamD, x, deck + 2, w, 1);
  for (let i = x + 4; i < x + w; i += 6) R(c, P.bamD, i, deck, 1, 2);
}

/** The bare branch in the clearing where your bird sits. */
export function perch(c: Ctx, x: number, y: number, ground: number) {
  R(c, P.barkL, x - 1, y, 2, ground - y + 2);
  R(c, P.barkD, x + 1, y, 2, ground - y + 2);
  R(c, P.barkL, x - 11, y, 25, 1);
  R(c, P.bark, x - 12, y + 1, 26, 2);
  R(c, P.barkL, x + 13, y - 3, 2, 4);
  R(c, P.barkD, x - 3, ground + 1, 8, 2);
  sprite(c, [".LL", "LLl", "ll."], { L: P.leafL, l: P.leaf }, x + 14, y - 5);
}

const POOL_NAME = [
  "www.www.w.w.w.www.www.w.w",
  "w.w.w.w.w.w.w.w.w.w...w.w",
  "www.ww..w.w.w.www.w....w.",
  "w...w.w.w.w.w.w.w.w....w.",
  "w...w.w.w..w..w.w.www..w.",
  "",
  "",
  "...www.www.www.w...www",
  "...w.w.w.w.w.w.w...w..",
  "...www.w.w.w.w.w...www",
  "...w...w.w.w.w.w.....w",
  "...w...www.www.www.www",
];
/** The board by the water that says whose pool this is. `x` is its left edge, `y` its top. */
export function signpost(c: Ctx, x: number, y: number, ground: number) {
  const w = 31;
  const h = POOL_NAME.length + 6;
  for (const px of [x + 5, x + w - 8]) {
    R(c, P.barkL, px, y - 2, 2, ground - y + 2);
    R(c, P.barkD, px + 2, y - 2, 1, ground - y + 2);
  }
  R(c, P.barkD, x, y, w, h);
  R(c, P.bark, x + 1, y + 1, w - 2, h - 2);
  R(c, P.barkL, x, y, w, 1);
  R(c, P.barkD, x + 1, y + 9, w - 2, 1);
  sprite(c, POOL_NAME, { w: P.cream }, x + 3, y + 3);
}

/** A big dark leaf in the foreground, growing from (x, y) at an angle, with a midrib and torn edges. */
export function frond(c: Ctx, x: number, y: number, len: number, ang: number, col: string, rib: string) {
  const ca = Math.cos(ang);
  const sa = Math.sin(ang);
  for (let py = -len; py <= len; py++)
    for (let px = -len; px <= len; px++) {
      const u = (px * ca + py * sa) / len;
      const v = -px * sa + py * ca;
      if (u < 0 || u > 1) continue;
      const wide = Math.sin(Math.PI * u ** 0.75) * len * 0.21 + 0.6;
      if (Math.abs(v) > wide) continue;
      const torn = Math.abs(v) > wide * 0.35 && Math.floor(u * len + Math.abs(v) * 0.8) % 6 === 0;
      if (!torn) R(c, Math.abs(v) < 0.6 && u < 0.9 ? rib : col, x + px, y + py);
    }
}
