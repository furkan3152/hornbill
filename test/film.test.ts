/** The moving pictures behind the page: how they lie on a screen, which one comes next, and how the page gives way on a slow computer. */
import { describe, expect, it } from "vitest";
import { PHONE, WIDE, fit } from "../src/film/fit.ts";
import { cell } from "../src/film/ink.ts";
import { Pace } from "../src/film/pace.ts";

describe("fit", () => {
  const see = { from: 80, to: 400, y: 0.6 };
  const on = (w: number, h: number, dpr = 1, side = 0) => fit({ w, h, dpr, side }, see);
  it("gives every point of the picture the same whole number of screen points", () => {
    for (const [w, h, dpr, k] of [[1920, 950, 1, 3], [1440, 790, 1, 2], [1440, 790, 2, 4], [1366, 650, 1, 2], [1536, 730, 1.25, 3], [2560, 1310, 1, 4], [3840, 2000, 1, 6]] as const)
      expect([w, dpr, on(w, h, dpr, 430)]).toMatchObject([w, dpr, { k, frame: WIDE }]);
  });

  it("covers the window, and never asks for more than there is of the picture", () => {
    for (let w = 320; w < 4000; w += 37)
      for (const [h, dpr] of [[300, 3], [500, 1], [900, 1], [700, 1.5], [1100, 2], [600, 2.625]] as const)
        for (const side of [0, Math.min(430, w / 2)]) {
          const f = on(w, h, dpr, side);
          // Up to a twenty-fifth more is drawn at the right, where the picture is mirrored at its edge.
          const more = Math.max(0, f.cols - f.frame.w);
          expect(more).toBeLessThanOrEqual(Math.ceil(f.frame.w / 24));
          expect(f.x >= 0 && f.x + f.cols - more <= f.frame.w && f.y >= 0 && f.y + f.rows <= f.frame.h).toBe(true);
          expect(f.cols * f.k).toBeGreaterThanOrEqual(Math.round(w * dpr));
          expect(f.rows * f.k).toBeGreaterThanOrEqual(Math.round(h * dpr));
        }
  });

  it("takes the small file where it shows as much as the large one", () => {
    expect(on(390, 300, 3)).toMatchObject({ frame: PHONE, k: 3, cols: 390, rows: 300 });
    expect(on(360, 330, 3)).toMatchObject({ frame: PHONE, k: 3 });
    expect(on(768, 560, 2)).toMatchObject({ frame: WIDE, k: 3 });
  });

  it("moves aside for the tag, so that the house at the end of the street stays in sight", () => {
    expect(on(1440, 790, 1, 430).x).toBe(0);
    const f = on(1024, 700, 1, 430);
    expect(f.x + (1024 - 430) / f.k).toBeGreaterThan(370);
    expect(f.x).toBeLessThanOrEqual(80);
  });
});

it("mixes two inks in the pattern that the pictures were drawn with", () => {
  // The first row and column of the usual eight by eight pattern, in 64ths.
  expect([0, 1, 2, 3, 4, 5, 6, 7].map((x) => cell(x, 0) * 64 - 0.5)).toEqual([0, 32, 8, 40, 2, 34, 10, 42]);
  expect([0, 1, 2, 3, 4, 5, 6, 7].map((y) => cell(0, y) * 64 - 0.5)).toEqual([0, 48, 12, 60, 3, 51, 15, 63]);
  expect(new Set(Array.from({ length: 64 }, (_, i) => cell(i % 8, i >> 3))).size).toBe(64);
  expect(cell(9, 17)).toBe(cell(1, 1));
});

describe("pace", () => {
  /** Shows n pictures, m on from one another, and tells the first verdict. */
  const play = (p: Pace, n: number, m: number) => {
    for (let i = 0; i < n; i++) {
      const v = p.saw(m);
      if (v) return `${v} after ${i + 1}`;
    }
    return null;
  };
  it("says so when pictures keep getting lost", () => expect(play(new Pace(), 120, 3)).toBe("slow after 30"));
  it("forgives one poor stretch", () => {
    const p = new Pace();
    expect([play(p, 15, 3), play(p, 45, 1), play(p, 15, 3), play(p, 45, 1)]).toEqual([null, null, null, null]);
  });
  it("does not take a pause for a slow computer", () => expect(play(new Pace(), 40, 60)).toBeNull());
  it("says so after half a minute without trouble, and later for a computer that was slow before", () => {
    expect(play(new Pace(), 1000, 1)).toBe("fine after 450");
    expect(play(new Pace(20), 1000, 1)).toBe("fine after 900");
  });
});
