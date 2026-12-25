/** How much may be downloaded in a day and in a month, counted without sending anything. */
import { readFile } from "node:fs/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const DAY = 24 * 3_600_000;
const FILES = {
  page: ["/index.html", "text/html; charset=utf-8", 5e3],
  // All of it, as it is sent. And before the compressed copies are ready.
  code: ["/assets/pool.js", "text/javascript; charset=utf-8", 6e6],
  plainCode: ["/assets/pool.js", "text/javascript; charset=utf-8", 14e6],
  font: ["/assets/a.woff2", "font/woff2", 2e4],
  picture: ["/assets/a.webp", "image/webp", 5e4],
  preview: ["/og.png", "image/png", 218e3],
  film: ["/assets/a.webm", "video/webm", 5e5],
  deposit: ["/circuits/deposit/zkey", "application/octet-stream", 2e6],
  refill: ["/circuits/transact_1x2/zkey", "application/octet-stream", 16e6],
  wayOut: ["/circuits/ragequit/zkey", "application/octet-stream", 5e6],
} as const;
type Name = keyof typeof FILES;
let traffic: typeof import("../server/traffic.ts");
let total: number;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.resetModules();
  traffic = await import("../server/traffic.ts");
  total = 0;
});
afterEach(() => void vi.useRealTimers());

/** Downloads a file as the server sends it. The answer is what it says instead. */
function get(name: Name, who: string): string | null {
  const [path, type, size] = FILES[name];
  const from = traffic.shareOf(path, type);
  const no = traffic.tooOften(who) ?? traffic.usedUp(from, who, size);
  if (no) return no.error;
  for (let left = size; left > 0; left -= 65_536) if (!traffic.sent(from, who, Math.min(left, 65_536))) return "broken off";
  total += size;
  return null;
}
const often = (name: Name, who: string) => {
  for (let i = 0; ; i++) if (get(name, who)) return i;
};
const ip = (i: number) => `10.0.${i >> 8}.${i & 255}`;

it("has enough for the many people behind one address of a shared network", () => {
  for (let i = 0; i < 21; i++) for (const name of ["page", "code", "font", "picture"] as const) expect([i, name, get(name, "9.9.9.9")]).toEqual([i, name, null]);
  for (let i = 0; i < 9; i++) for (const name of ["deposit", "wayOut"] as const) expect([i, name, get(name, "9.9.9.9")]).toEqual([i, name, null]);
});
it("opens for new people and lets them out of the pool after ten strangers have taken all they can get", () => {
  for (let i = 0; i < 10; i++) for (const name of ["preview", "film", "refill", "code", "wayOut"] as const) often(name, ip(i));
  expect(total).toBeLessThan(1.4e9);
  for (let i = 100; i < 120; i++) for (const name of ["page", "plainCode", "font", "picture", "wayOut"] as const) expect([i, name, get(name, ip(i))]).toEqual([i, name, null]);
  // And one of them can still make a refill.
  for (const name of ["deposit", "refill"] as const) expect([name, get(name, ip(200))]).toEqual([name, null]);
});
it("opens the front page for whoever comes, and nobody who asks for it on and on takes the month from the others", () => {
  // A script gets this many in some minutes.
  for (let i = 0; i < 1e6; i++) get("page", ip(0));
  expect(total).toBeLessThan(15e6);
  expect(get("page", ip(0))).toBe("Your network has downloaded this page too often today. Try again tomorrow.");
  const all = ["page", "code", "picture", "film", "deposit", "refill", "wayOut"] as const;
  for (const name of all) expect([name, get(name, ip(1))]).toEqual([name, null]);
  // Many of them at once keep nobody out either.
  for (let i = 2; i < 100; i++) for (let k = 0; k < 5e3; k++) get("page", ip(i));
  for (const name of all) expect([name, get(name, ip(200))]).toEqual([name, null]);
});
it("counts an answer that is nothing but headers as well, and ends when somebody asks for those on and on", () => {
  let n = 0;
  while (n < 1e6 && !traffic.tooOften(ip(0))) n++;
  // Some hundred visits of many files each.
  expect([n > 10_000, n < 15_000]).toEqual([true, true]);
  expect([traffic.tooOften(ip(0))?.status, get("page", ip(0)), get("page", ip(1)), get("code", ip(1))]).toEqual([429, expect.stringMatching(/^Your network/), null, null]);
  vi.advanceTimersByTime(DAY);
  expect(traffic.tooOften(ip(0))).toBeNull();
});
it("lets nobody use up the month for the others with the answers that have limits of their own", () => {
  for (let i = 0; i < 1e5; i++) expect(traffic.sent(null, ip(0), 65_536)).toBe(true);
  for (const name of ["page", "code", "picture", "film", "deposit", "refill", "wayOut"] as const) expect([name, get(name, ip(1))]).toEqual([name, null]);
});
it("says whose downloads were too many", () => {
  while (!get("code", ip(0)));
  expect(get("code", ip(0))).toBe("Your network has downloaded this page too often today. Try again tomorrow.");
  for (let i = 1; i < 60; i++) often("code", ip(i));
  expect(get("code", ip(100))).toBe("Many people have downloaded this page today. Try again tomorrow.");
  vi.advanceTimersByTime(DAY);
  expect([get("code", ip(0)), get("code", ip(100))]).toEqual([null, null]);
});
it("gives one stranger who comes back every day no more than a part of the month", () => {
  const all = ["preview", "film", "refill", "code", "wayOut"] as const;
  for (let day = 0; day < 30; day++, vi.advanceTimersByTime(DAY)) {
    for (const name of all) while (!get(name, ip(0)));
    // Whoever comes sees still pictures at some point, and has everything else.
    for (const name of all) if (name !== "film" || day < 14) expect([day, name, get(name, `10.9.0.${day}`)]).toEqual([day, name, null]);
    if (day === 3) expect(get("refill", ip(0))).toBe("Your network has downloaded the proof files too often this month. Try again in 28 days.");
  }
  expect(total).toBeLessThan(2.5e9);
});
it("has the files for a refill all month long while some hundred new people a day look at the films", () => {
  for (let day = 0; day < 31; day++, vi.advanceTimersByTime(DAY)) {
    for (let i = 0; i < 120; i++) for (const name of ["page", "picture", "film", "film"] as const) get(name, `10.${day}.1.${i}`);
    for (const name of ["code", "deposit", "refill"] as const) expect([day, name, get(name, `10.${day}.2.1`)]).toEqual([day, name, null]);
  }
});
it("lets people out of the pool when everything else has used up its part of the month, and pages stay open all the time", () => {
  /** Ordinary new people, day after day, until nobody gets the page any more. */
  let day = 0;
  for (let opened = true; opened; vi.advanceTimersByTime(DAY), day++) for (let i = 0; i < 40; i++) opened = !get("code", `10.${day}.1.${i}`);
  expect([day < 31, get("code", ip(0))]).toEqual([true, expect.stringMatching(/^Many people have downloaded this page this month\./)]);
  // Whoever has the page already asks for the pool's lists and for answers from BNB Chain on and on.
  for (const share of [traffic.answers, null]) for (let i = 0; i < 200; i++) for (let n = 0; n < 40; n++) traffic.sent(share, ip(i), 1e6);
  let out = 0;
  while (out < 1000 && !get("wayOut", `10.99.${out >> 8}.${out & 255}`)) (out++, out % 50 || vi.advanceTimersByTime(DAY));
  expect(out).toBeGreaterThan(90);
});
it("says on the front page, which still opens then, that it can take days, and names the way to the money without the page", async () => {
  const late = /<p class="late">(.*?)<\/p>/s.exec(await readFile(new URL("../index.html", import.meta.url), "utf8"))![1]!;
  expect(late).not.toMatch(/minute/);
  expect(late).toContain("When too many people have come, it can stay shut for days.");
  expect(late).toContain("docs/recovery.md");
});
it("lets a network out of the pool that has used up its own part of the month with everything else", () => {
  for (let day = 0; day < 10; day++, vi.advanceTimersByTime(DAY)) for (const name of ["preview", "film", "refill", "code"] as const) often(name, ip(0));
  for (let n = 0; n < 1000; n++) traffic.sent(null, ip(0), 1e6);
  expect(get("code", ip(0))).toBe("Your network has downloaded this page too often this month. Try again in 21 days.");
  for (let i = 0; i < 8; i++) expect([i, get("wayOut", ip(0))]).toEqual([i, null]);
});
it("sends no more in a month than the host gives, and keeps the last part of it for what is needed most", () => {
  let day = 0;
  /** Many strangers take all they can get, day after day. */
  const drain = (names: readonly Name[]) => {
    for (let before = -1; before < total; vi.advanceTimersByTime(DAY), day++) {
      before = total;
      for (let i = 0; i < 60; i++) for (const name of names) often(name, ip(i));
    }
  };
  // The films move no money, so they are the first to stop.
  drain(["film"]);
  expect(total).toBeLessThanOrEqual(1.5e9);
  expect(get("film", ip(100))).toBe(`Many people have downloaded the films this month. Try again in ${31 - day} days.`);
  for (const name of ["deposit", "refill"] as const) expect([name, get(name, ip(100))]).toEqual([name, null]);
  drain(["preview", "film", "refill"]);
  expect(total).toBeLessThanOrEqual(3e9);
  expect(get("refill", ip(100))).toBe(`Many people have downloaded the proof files this month. Try again in ${31 - day} days.`);
  for (const name of ["page", "code", "wayOut"] as const) expect([name, get(name, ip(100))]).toEqual([name, null]);
  drain(["code", "wayOut"]);
  expect(total).toBeLessThan(5e9);
  expect([get("code", ip(100)), get("page", ip(100))]).toEqual([expect.stringMatching(/^Many people have downloaded this page this month\. Try again in \d+ days\.$/), null]);
  // The answers that whoever has the page needs are still there.
  expect(traffic.usedUp(traffic.answers, ip(100), 1000)).toBeNull();
  vi.advanceTimersByTime((31 - day) * DAY - 1000);
  expect(get("code", ip(100))).toBe("Many people have downloaded this page this month. Try again tomorrow.");
  vi.advanceTimersByTime(1000);
  expect([get("code", ip(100)), get("refill", ip(100))]).toEqual([null, null]);
});
