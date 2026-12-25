/** The back button of a phone closes what is open and does not leave the page. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type Level, levels } from "../src/ui/back.ts";

/** A browser's history with one page before ours. It moves a moment after it was asked, as the real one does. */
let entries: unknown[];
let at: number;
let pop: () => void;
let enter: ReturnType<typeof levels>;
/** Long enough for everything that is under way, however busy this machine is. */
const tick = () => vi.advanceTimersByTimeAsync(50);
const go = (n: number) => setTimeout(() => ((at += n), pop()), 1);
afterEach(() => void vi.useRealTimers());
beforeEach(() => {
  vi.useFakeTimers();
  [entries, at] = [["elsewhere", null], 1];
  const history = {
    get state() {
      return entries[at];
    },
    pushState: (state: unknown) => (entries = [...entries.slice(0, ++at), state]),
    go,
  };
  enter = levels({ history, hear: (f) => (pop = f), later: (f) => void setTimeout(f) });
});
/** Something that is open until somebody closes it. */
function sheet(): Level & { leave: () => void } {
  const l = { close: vi.fn(() => l.leave()), leave: () => {} };
  l.leave = enter(l);
  return l;
}

it("closes the last thing first and stays on the page", async () => {
  const [below, above] = [sheet(), sheet()];
  await tick();
  go(-1);
  await tick();
  expect(above.close).toHaveBeenCalledOnce();
  expect(below.close).not.toHaveBeenCalled();
  go(-1);
  await tick();
  expect(below.close).toHaveBeenCalledOnce();
  expect(at).toBe(1);
  go(-1);
  await tick();
  expect(entries[at]).toBe("elsewhere");
});

it("needs no second press after something was closed by hand", async () => {
  const l = sheet();
  await tick();
  l.leave();
  await tick();
  expect(l.close).not.toHaveBeenCalled();
  expect(at).toBe(1);
});

it("does not count one step that takes the place of another", async () => {
  const first = sheet();
  await tick();
  first.leave();
  sheet();
  await tick();
  expect(at).toBe(2);
  expect(entries).toHaveLength(3);
});

it("leaves open what must not be closed now, and closes it afterwards", async () => {
  const l: Level = {};
  const leave = enter(l);
  await tick();
  go(-1);
  await tick();
  expect(at).toBe(2);
  const close = vi.fn(leave);
  l.close = close;
  go(-1);
  await tick();
  expect(close).toHaveBeenCalledOnce();
  expect(at).toBe(1);
});

it("comes back to the front after a reload in the middle", async () => {
  [entries, at] = [["elsewhere", null, { level: 1 }, { level: 2 }], 3];
  sheet().leave();
  await tick();
  expect(at).toBe(1);
});
