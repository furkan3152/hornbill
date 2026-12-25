/** Sizes that hold for the whole page. Letters and paper are drawn in points of their own, each a whole number of screen points. */
const HIGH = "(max-width: 540px), (max-aspect-ratio: 1/1)";

/** Writes them where the styles find them, and says how much of the picture the tag covers at the right. */
export function measure(): number {
  const [w, h, dpr] = [innerWidth, innerHeight, devicePixelRatio || 1];
  const high = matchMedia(HIGH).matches;
  const want = high ? Math.min(2, Math.max(1.3, w / 235)) : w >= 2300 && h >= 1150 ? 3 : h < 520 ? 1.5 : 2;
  const p = Math.max(1, Math.round(want * dpr)) / dpr;
  const tag = high ? w : Math.min(250 * p, Math.max(206 * p, w * 0.25));
  const root = document.documentElement.style;
  root.setProperty("--p", `${p}px`);
  root.setProperty("--w", `${Math.round(tag)}px`);
  return high ? 0 : tag + 22 * p;
}
