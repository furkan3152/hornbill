/** Small pictures, drawn point by point: # is the ink, o a second tone. */
const ICONS = {
  prints: ["................", "..##............", ".####...........", ".####.....##....", ".####....####...", "..##.....####...", ".........####...", "..##......##....", "..##............", "..........##....", "..........##....", "................"],
  hat: ["................", "....########....", "....########....", "....########....", "....########....", "....oooooooo....", "....oooooooo....", ".##############.", "################", "..############..", "................", "................"],
  pocket: ["################", "#..............#", "#.############.#", "#.############.#", "#..............#", "#..............#", "#......##......#", "#......##......#", "#..............#", ".#............#.", "..############..", "................"],
  coat: ["....##..##......", "...########.....", "..##########....", ".###.####.###...", ".###.####.###...", ".##..#..#..##...", ".##..####..##...", ".##..#..#..##...", ".....####.......", "....#.##.#......", "....######......", "................"],
  house: ["......####......", "....########....", "..############..", "################", "..############..", "..##oo##oo####..", "..##oo##oo####..", "..############..", "..##oo##..####..", "..##oo##..####..", "..######..####..", "................"],
  days: [".....######.....", "...##......##...", "..#....##....#..", ".#.....##.....#.", ".#.....##.....#.", ".#.....####...#.", ".#.....####...#.", ".#............#.", "..#..........#..", "...##......##...", ".....######.....", "................"],
  book: ["................", ".######..######.", ".#....#..#....#.", ".#.oo.####.oo.#.", ".#....#..#....#.", ".#.oo.#..#.oo.#.", ".#....#..#....#.", ".#.oo.#..#.oo.#.", ".#....#..#....#.", ".######..######.", "......####......", "................"],
} as const;
export type IconName = keyof typeof ICONS;

/** Points in a row become one bar. */
const bars = (rows: readonly string[], ch: string) =>
  rows.flatMap((r, y) => [...r.matchAll(new RegExp(`${ch}+`, "g"))].map((m) => `M${m.index} ${y}h${m[0].length}v1h-${m[0].length}z`)).join("");

export const Icon = ({ name }: { name: IconName }) => (
  <svg className="icon" viewBox="0 0 16 12" aria-hidden="true"><path d={bars(ICONS[name], "#")} /><path d={bars(ICONS[name], "o")} opacity="0.5" /></svg>
);

/** A round thing made of points. ink says what stands at a distance from the middle. */
function round(size: number, ink: (r: number, x: number, y: number) => string | null) {
  const of = new Map<string, string>();
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const c = ink(Math.hypot(x - (size - 1) / 2, y - (size - 1) / 2), x, y);
      if (c) of.set(c, `${of.get(c) ?? ""}M${x} ${y}h1v1h-1z`);
    }
  return [...of].map(([c, d]) => <path key={c} fill={c} d={d} />);
}
const RIM = round(14, (r, x, y) => (r < 3.1 ? "#0b1020" : r < 4.2 ? "#5d2a1c" : r < 7 ? ((x + y) % 3 ? "#a5553a" : "#bf6e4c") : null));
/** The metal ring where the string goes through. */
export const Eyelet = () => <svg className="eyelet" viewBox="0 0 14 14" aria-hidden="true">{RIM}</svg>;

const button = (rim: string, top: string, face: string) => round(11, (r, x, y) => (r > 5.4 ? null : (x === 4 || x === 6) && (y === 4 || y === 6) ? "#0b0f18" : r > 4.4 ? rim : r > 3.4 ? top : face));
const HORN = button("#5b6577", "#a9b4bd", "#8a94a5");
const RED = button("#6d181a", "#cc5540", "#b13a2c");
/** A coat button. The one in use is red. */
export const Button = ({ on = false }: { on?: boolean }) => <svg className="button" viewBox="0 0 11 11" aria-hidden="true">{on ? RED : HORN}</svg>;
