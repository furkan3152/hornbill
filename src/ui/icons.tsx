/** Small pictures, drawn point by point: # is the ink, o a second tone. */
const ICONS = {
  prints: ["................", "..##............", ".####...........", ".####.....##....", ".####....####...", "..##.....####...", ".........####...", "..##......##....", "..##............", "..........##....", "..........##....", "................"],
  hat: ["................", "....########....", "....########....", "....########....", "....########....", "....oooooooo....", "....oooooooo....", ".##############.", "################", "..############..", "................", "................"],
  pocket: ["################", "#..............#", "#.############.#", "#.############.#", "#..............#", "#..............#", "#......##......#", "#......##......#", "#..............#", ".#............#.", "..############..", "................"],
  coat: ["....##..##......", "...########.....", "..##########....", ".###.####.###...", ".###.####.###...", ".##..#..#..##...", ".##..####..##...", ".##..#..#..##...", ".....####.......", "....#.##.#......", "....######......", "................"],
  crowd: ["..##........##..", ".####......####.", ".####.####.####.", "..##.######.##..", "####.######.####", "####..####..####", "###.########.###", "###.########.###", "###.########.###", "###.########.###", "###.########.###", "................"],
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

const ONE = ["..###..", "..###..", "#######", "..###..", ".#####.", "#######", "#######", "#######", ".##.##."];
/** One of the crowd, in a hat and a coat like everybody else. */
export const Coat = () => <svg viewBox="0 0 7 9" aria-hidden="true"><path d={bars(ONE, "#")} /></svg>;
const EYES = {
  open: ["..............", "....######....", "..##......##..", ".#...####...#.", "#...##..##...#", "#...##..##...#", ".#...####...#.", "..##......##..", "....######....", ".............."],
  shut: ["..........##..", "....####.##...", "..##....##....", ".#.....##...#.", "#.....##.....#", "#....##......#", ".#..##......#.", "...##.....##..", "..##..####....", ".##..........."],
};
/** Whether others can see what stands beside it. */
export const Eye = ({ open }: { open: boolean }) => <svg className="eye" viewBox="0 0 14 10" role="img" aria-label={open ? "They can see this" : "They cannot tell whose this is"}><path d={bars(EYES[open ? "open" : "shut"], "#")} /></svg>;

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
const COIN = round(12, (r, x, y) => (r > 6 ? null : (y === 3 && x > 2 && x < 9) || ((x === 5 || x === 6) && y > 2 && y < 9) ? "#eef2e8" : "#1c7a5a"));
/** A dollar coin: everything here is in USDT. */
export const Coin = () => <svg className="coin" viewBox="0 0 12 12" role="img" aria-label="USDT">{COIN}</svg>;
