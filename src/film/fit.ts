/** How a moving picture lies in its window. Every point of it takes the same whole number of screen points, or the pattern of the inks would show stripes. */
export interface Frame {
  w: number;
  h: number;
}
/** What must stay in sight when the window is smaller than the picture: these columns, and how far down to look, from 0 to 1. */
export interface See {
  from: number;
  to: number;
  y: number;
}
export interface Fit {
  frame: Frame;
  /** Screen points for one point of the picture. */
  k: number;
  /** The part that can be seen. It can go a little over the right edge, where the picture is mirrored. */
  x: number;
  y: number;
  cols: number;
  rows: number;
}
export const WIDE: Frame = { w: 720, h: 408 };
/** The left part of the wide one, in a file of its own. */
export const PHONE: Frame = { w: 432, h: 408 };

/** side: how much of the window something covers at the right. */
export function fit(win: { w: number; h: number; dpr: number; side: number }, see: See): Fit {
  const [W, H] = [Math.round(win.w * win.dpr), Math.round(win.h * win.dpr)];
  const scale = (frame: Frame) => {
    const across = Math.floor(W / frame.w);
    return Math.max(1, across * frame.w >= W * 0.96 ? across : across + 1, Math.ceil(H / frame.h));
  };
  const frame = scale(PHONE) <= scale(WIDE) ? PHONE : WIDE;
  const k = scale(frame);
  const [cols, rows] = [Math.ceil(W / k), Math.min(frame.h, Math.ceil(H / k))];
  const clear = cols - (win.side * win.dpr) / k;
  const x = Math.round(Math.max(0, Math.min(see.to - clear, see.from, frame.w - cols)));
  return { frame, k, x, y: Math.round((frame.h - rows) * see.y), cols, rows };
}
