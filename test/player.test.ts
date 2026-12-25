/** The player behind the page, on a made-up browser: what it shows when a clip does not come, and when the page hears that one is over. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLIPS } from "../src/film/clips.ts";
import { type Clip, Film } from "../src/film/player.ts";
import { heed, waits } from "../src/film/turn.ts";

/** What was last drawn on the canvas, how much of it was the new clip, and for which window. */
let drawn = { src: "", grown: 0, cols: 0 };
/** Without it no picture comes and no clip. */
let line = true;
vi.mock("../src/film/ink.ts", () => ({
  inkOn: async () => ({ gone: false, keep: () => {}, end: () => {}, draw: (v: Video, f: { cols: number }, grown = 1) => void (drawn = { src: v.src, grown, cols: f.cols }) }),
}));

class Thing {
  hidden = false;
  className = "";
  src = "";
  style = {};
  kids: Thing[] = [];
  up: Thing | null = null;
  append(...all: Thing[]) {
    for (const t of all) this.insertBefore(t, null);
  }
  insertBefore(t: Thing, at: Thing | null) {
    t.up = this;
    this.kids.splice(at ? this.kids.indexOf(at) : this.kids.length, 0, t);
  }
  remove() {
    if (this.up) this.up.kids = this.up.kids.filter((k) => k !== this);
    this.up = null;
  }
  querySelectorAll() {
    return this.kids.filter((k) => k instanceof Video);
  }
  /** Only the canvas is told: its context is lost. */
  lost = () => {};
  addEventListener(_: string, f: () => void) {
    this.lost = f;
  }
  decode = async () => {
    if (!line) throw new DOMException("The source image cannot be decoded.", "EncodingError");
  };
}
class Video extends Thing {
  paused = true;
  /** Its first picture is here. */
  readyState = 2;
  ended = false;
  loop = false;
  currentTime = 0;
  private hears = new Map<string, () => void>();
  private next: ((now: number, m: { mediaTime: number }) => void) | null = null;
  canPlayType = () => "probably";
  addEventListener = (what: string, f: () => void) => void this.hears.set(what, f);
  requestVideoFrameCallback? = (f: typeof this.next) => void (this.next = f);
  play = async () => {
    if (this.ended) this.currentTime = 0;
    this.paused = this.ended = false;
  };
  pause = () => void (this.paused = true);
  says(what: string) {
    this.hears.get(what)?.();
  }
  /** Shows the picture at this second. */
  at(second: number) {
    this.currentTime = second;
    const f = this.next;
    this.next = null;
    f?.(performance.now(), { mediaTime: second });
  }
  /** Plays to its end. A browser says nothing then when the clip goes on by itself. */
  finish() {
    if (this.paused || this.loop) return;
    this.paused = this.ended = true;
    this.says("ended");
  }
}

const cut = (name: string) => ({ mp4: `${name}.mp4`, webm: `${name}.webm`, first: `${name}, first picture`, still: `${name}, still` });
const clip = (name: string, until?: number): Clip => ({ wide: cut(name), phone: cut(`${name} on a phone`), see: { from: 80, to: 400, y: 0.6 }, until });
const clips = { usual: clip("usual"), covered: clip("covered"), later: clip("later"), days: clip("days", 2.9), idle: clip("idle") };

let host: Thing & { clientWidth: number; clientHeight: number };
let film: Film;
let over: string[];
let asked: string[];
/** What the server answers for a clip instead of the clip. */
let fails: Record<string, number | "the line breaks" | "nothing">;
let calm: boolean;
/** The device asks for less motion from now on, or no longer does. */
let turned: (e: { matches: boolean }) => void;
let moves: boolean[];
let resized: () => void;
let doc: { hidden: boolean };
const listeners = new Map<string, () => void>();
const settle = () => vi.advanceTimersByTimeAsync(0);
const wait = (s: number) => vi.advanceTimersByTimeAsync(s * 1000);
const videos = () => host.kids[0]!.querySelectorAll() as Video[];
/** What somebody in front of the page sees. */
const seen = () => {
  const [canvas, img] = [host.kids[0]!.kids.at(-1)!, host.kids[0]!.kids[0]!];
  if (!canvas.hidden) return drawn.src;
  return (videos().at(-1) ?? img).src;
};
const open = () => (film = new Film(host as never, clips, (name) => over.push(name), (yes) => moves.push(yes)));
/** Asks for a clip, and lets its first picture come. */
async function show(...args: Parameters<Film["show"]>) {
  film.show(...args);
  await settle();
  videos().at(-1)?.at(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  [over, asked, fails, calm, drawn, moves, line] = [[], [], {}, false, { src: "", grown: 0, cols: 0 }, [], true];
  host = Object.assign(new Thing(), { clientWidth: 1440, clientHeight: 790 });
  doc = { hidden: false };
  listeners.clear();
  const listen = (what: string, f: () => void) => void listeners.set(what, f);
  vi.stubGlobal("document", Object.assign(doc, { createElement: (kind: string) => (kind === "video" ? new Video() : new Thing()), addEventListener: listen }));
  vi.stubGlobal("Image", Thing);
  vi.stubGlobal("matchMedia", () => ({ matches: calm, addEventListener: (_: string, f: typeof turned) => void (turned = f) }));
  vi.stubGlobal("devicePixelRatio", 1);
  vi.stubGlobal("addEventListener", listen);
  vi.stubGlobal("ResizeObserver", class { constructor(f: () => void) { resized = f; } observe() {} disconnect() {} });
  vi.stubGlobal("fetch", (url: string, { signal }: { signal?: AbortSignal } = {}) => {
    asked.push(url);
    const how = fails[url.split(/[ .]/)[0]!];
    if (how === "the line breaks" || !line) return Promise.reject(new TypeError("Failed to fetch"));
    if (how === "nothing") return new Promise((_, no) => signal?.addEventListener("abort", () => no(signal.reason)));
    return Promise.resolve({ ok: !how, status: how ?? 200, blob: async () => url });
  });
  vi.spyOn(URL, "createObjectURL").mockImplementation((b) => `${b}`);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const c = new AbortController();
    setTimeout(() => c.abort(new Error("too late")), ms);
    return c.signal;
  });
  open();
});
afterEach(() => {
  film.end();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("has a mirrored copy of the still picture beside it, for a window that is a little wider, and the clip lies on the picture", async () => {
  // This browser cannot draw the inks, so the clip shows as it is.
  Object.assign(host, { clientWidth: 1500, clientHeight: 800 });
  film.end();
  open();
  film.show("usual", true);
  resized();
  await settle();
  const [img, edge] = host.kids[0]!.kids as (Thing & { style: Record<string, string> })[];
  expect([edge!.className, edge!.src]).toEqual(["edge", img!.src]);
  expect(edge!.style.left).toBe(img!.style.width);
  expect(edge!.style.width).toBe(img!.style.width);
  expect((videos().at(-1) as unknown as typeof img)!.style.width).toBe(img!.style.width);
  expect(parseFloat((host.kids[0] as typeof img)!.style.width!)).toBeGreaterThan(parseFloat(img!.style.width!));
});

describe("a clip that does not come", () => {
  it.each([429, 503, "the line breaks"] as const)("shows its own picture and not the one of the clip before (%s)", async (how) => {
    await show("days", false);
    expect(seen()).toBe("days.mp4");
    fails.covered = how;
    await show("covered", false);
    expect(seen()).toBe("covered, still");
    expect(videos()).toEqual([]);
  });

  it("does so as the first of all, on a phone too", async () => {
    fails.usual = 503;
    await show("usual", false);
    expect(seen()).toBe("usual, still");
    film.end();
    Object.assign(host, { clientWidth: 390, clientHeight: 300, kids: [] });
    vi.stubGlobal("devicePixelRatio", 3);
    open();
    await show("usual", false);
    expect(seen()).toBe("usual on a phone, still");
  });

  it("is given up after half a minute without an answer", async () => {
    await show("days", false);
    fails.covered = "nothing";
    await show("covered", false);
    expect(seen()).toBe("days.mp4");
    await wait(30);
    expect(seen()).toBe("covered, still");
  });

  it("is a file that cannot be played as well", async () => {
    await show("days", false);
    film.show("covered", false);
    await settle();
    videos().at(-1)!.says("error");
    await settle();
    expect(seen()).toBe("covered, still");
    await wait(8);
    expect(over).toEqual(["covered"]);
  });

  it("is over for the page when it would have been over, so that the page goes on", async () => {
    fails = { usual: 429, covered: 429, days: 429 };
    await show("usual", false);
    await wait(7.9);
    expect(over).toEqual([]);
    await wait(0.1);
    expect(over).toEqual(["usual"]);
    // The next one after a failure ends too, and two rounds take twice as long.
    await show("covered", false, 2);
    expect(seen()).toBe("covered, still");
    await wait(15.9);
    expect(over).toEqual(["usual"]);
    await wait(0.1);
    expect(over).toEqual(["usual", "covered"]);
    await show("days", false);
    await wait(2.9);
    expect(over).toEqual(["usual", "covered", "days"]);
    await wait(60);
    expect(over.length).toBe(3);
  });

  it("is never over when it was to play again and again", async () => {
    fails.usual = 429;
    await show("usual", true);
    await wait(60);
    expect(over).toEqual([]);
    // Now it is to play once.
    film.show("usual", false);
    await wait(8);
    expect(over).toEqual(["usual"]);
  });

  it("is not over while the film is held or nobody looks", async () => {
    fails.usual = 429;
    await show("usual", false);
    film.hold(true);
    await wait(60);
    film.hold(false);
    doc.hidden = true;
    listeners.get("visibilitychange")!();
    await wait(60);
    expect(over).toEqual([]);
    doc.hidden = false;
    listeners.get("visibilitychange")!();
    await wait(8);
    expect(over).toEqual(["usual"]);
  });

  it("does not keep the next one from playing that is there already", async () => {
    await show("idle", true);
    fails.covered = 429;
    await show("covered", false);
    await wait(8);
    await show("idle", true);
    expect(seen()).toBe("idle.mp4");
    expect(over).toEqual(["covered"]);
    await wait(60);
    expect(over).toEqual(["covered"]);
  });

  it("is not asked for on and on, and comes when it is asked for half a minute later", async () => {
    fails = { usual: 429, covered: 429, later: 429 };
    for (const name of ["usual", "covered", "later"]) {
      await show(name, false);
      film.ready("idle");
      expect(seen()).toBe(`${name}, still`);
      await wait(8);
    }
    expect(asked).toEqual(["usual.mp4"]);
    fails = {};
    await wait(6);
    await show("usual", false);
    expect(seen()).toBe("usual.mp4");
    await wait(60);
    expect(over).toEqual(["usual", "covered", "later"]);
  });
});

describe("while the line is broken", () => {
  const back = async () => {
    line = true;
    listeners.get("online")!();
    await settle();
    videos().at(-1)?.at(0);
  };
  it("the picture that was there stays, and the scene that is wanted comes as soon as the line is back", async () => {
    await show("days", true);
    line = false;
    await show("later", true);
    expect([seen(), drawn.src]).toEqual(["days.mp4", "days.mp4"]);
    // Nothing moves then, and no button offers to stop it.
    expect([videos().every((v) => v.paused), moves.at(-1)]).toEqual([true, false]);
    await show("covered", false);
    expect(seen()).toBe("days.mp4");
    await back();
    expect([seen(), moves.at(-1)]).toEqual(["covered.mp4", true]);
    await wait(1);
    videos().at(-1)!.at(1);
    expect(videos().map((v) => v.src)).toEqual(["covered.mp4"]);
  });
  it("so does one that stands still, for whoever wants nothing to move", async () => {
    film.end();
    [calm, host.kids] = [true, []];
    open();
    await show("usual", true);
    line = false;
    await show("later", true);
    expect(seen()).toBe("usual, still");
    await back();
    expect(seen()).toBe("later, still");
  });
  it("it is drawn anew when the window changes, or it would be stretched", async () => {
    await show("days", true);
    line = false;
    await show("later", true);
    host.clientWidth = 1000;
    [drawn.src, drawn.cols] = ["", 0];
    resized();
    expect([drawn.src, drawn.cols]).toEqual(["days.mp4", 500]);
  });
  it("nothing starts anew when it comes back and the clip is here", async () => {
    await show("days", true);
    const [v] = videos();
    v!.at(3);
    await back();
    expect([videos(), asked]).toEqual([[v], ["days.mp4"]]);
  });
});

it("shows the clip as it is as soon as the graphics are lost, also while the film is held: that canvas can turn white", async () => {
  await show("usual", true);
  film.hold(true);
  const canvas = host.kids[0]!.kids.at(-1)!;
  canvas.lost();
  expect([canvas.hidden, host.kids[0]!.className]).toEqual([true, "reel plain"]);
  resized();
  await show("covered", true);
  expect([canvas.hidden, videos().at(-1)!.src]).toEqual([true, "covered.mp4"]);
  // And nothing moves for whoever wants that.
  canvas.hidden = false;
  calm = true;
  line = false;
  turned({ matches: true });
  canvas.lost();
  expect([canvas.hidden, film.still]).toEqual([true, true]);
});

it("is no stop for the keyboard: a film without buttons is one in Firefox", async () => {
  await show("usual", true);
  expect((videos()[0] as unknown as { tabIndex: number }).tabIndex).toBe(-1);
});

describe("a clip that comes", () => {
  it("plays so many rounds before the page hears that it is over", async () => {
    await show("usual", false, 2);
    const [v] = videos();
    v!.finish();
    expect([over, v!.paused]).toEqual([[], false]);
    v!.finish();
    expect(over).toEqual(["usual"]);
    await show("covered", false);
    videos().at(-1)!.finish();
    expect(over).toEqual(["usual", "covered"]);
  });

  it("does so too when it ends before its end", async () => {
    await show("days", false, 2);
    const [v] = videos();
    for (const t of [1, 2.93]) v!.at(t);
    expect([over, v!.paused, v!.currentTime]).toEqual([[], false, 0]);
    // A picture from before the jump is no second end.
    for (const t of [3, 0, 1, 2.93]) v!.at(t);
    expect([over, v!.paused]).toEqual([["days"], true]);
  });

  it("goes on for as long as the page wants it again and again", async () => {
    await show("usual", true);
    const [v] = videos();
    expect(v!.loop).toBe(true);
    film.show("usual", false, 2);
    expect(v!.loop).toBe(false);
    v!.finish();
    expect(over).toEqual([]);
    v!.finish();
    expect(over).toEqual(["usual"]);
  });

  it("is not over because the one before it is", async () => {
    await show("usual", false);
    const [v] = videos();
    fails.covered = "nothing";
    await show("covered", false);
    v!.finish();
    expect(over).toEqual([]);
  });

  it("is the one that was asked for, also when the window changes while it loads or the page changes its mind", async () => {
    await show("usual", true);
    film.show("covered", true);
    Object.assign(host, { clientWidth: 390, clientHeight: 300 });
    vi.stubGlobal("devicePixelRatio", 3);
    resized();
    await settle();
    videos().at(-1)!.at(0);
    expect(seen()).toBe("covered on a phone.mp4");
    film.show("later", true);
    await show("covered", true);
    await wait(1);
    videos().at(-1)!.at(1);
    expect(seen()).toBe("covered on a phone.mp4");
  });

  it("does not stay below the others when it gives way before it has grown to its full size", async () => {
    for (const name of ["usual", "covered", "later", "idle", "usual", "covered"]) {
      await wait(0.2);
      await show(name, true);
    }
    expect(videos().map((v) => v.src)).toEqual(["usual.mp4", "covered.mp4"]);
    await wait(1);
    videos().at(-1)!.at(1);
    expect(videos().map((v) => v.src)).toEqual(["covered.mp4"]);
  });

  it("is there at once when it is asked for while the film is held", async () => {
    await show("usual", true);
    film.hold(true);
    await show("covered", true);
    expect(drawn).toMatchObject({ src: "covered.mp4", grown: 1 });
    expect(videos().every((v) => v.paused)).toBe(true);
  });
});

describe("on a slow line", () => {
  /** What is on its way, by address. Each comes when the test says so. */
  let coming: Map<string, () => void>;
  const comes = async (url: string) => {
    coming.get(url)!();
    await settle();
    videos().at(-1)?.at(0);
  };
  beforeEach(() => {
    coming = new Map();
    vi.stubGlobal("fetch", (url: string, { signal }: { signal: AbortSignal }) => {
      asked.push(url);
      return new Promise((ok, no) => {
        coming.set(url, () => (coming.delete(url), ok({ ok: true, blob: async () => url })));
        signal.addEventListener("abort", () => (coming.delete(url), no(signal.reason)));
      });
    });
  });
  const onItsWay = () => [...coming.keys()];

  it("the clip that is wanted comes first and the next one after it", async () => {
    film.show("usual", false, 2);
    film.ready("covered");
    await settle();
    expect(onItsWay()).toEqual(["usual.mp4"]);
    await comes("usual.mp4");
    expect([seen(), onItsWay()]).toEqual(["usual.mp4", ["covered.mp4"]]);
    // It is asked for once, also when it is wanted before it is here.
    await show("covered", true);
    expect(seen()).toBe("usual.mp4");
    await comes("covered.mp4");
    expect([seen(), asked]).toEqual(["covered.mp4", ["usual.mp4", "covered.mp4"]]);
  });

  it("another scene that is wanted by now takes the place of what is on its way, and does not wait for it", async () => {
    film.show("usual", false, 2);
    film.ready("covered");
    await settle();
    await show("later", true);
    expect(onItsWay()).toEqual(["later.mp4"]);
    // Alone it has the whole half minute.
    await wait(29);
    await comes("later.mp4");
    expect([seen(), onItsWay()]).toEqual(["later.mp4", ["covered.mp4"]]);
    // The same while the next one is on its way, which comes after that.
    await show("idle", true);
    expect(onItsWay()).toEqual(["idle.mp4"]);
    await comes("idle.mp4");
    expect([seen(), onItsWay()]).toEqual(["idle.mp4", ["covered.mp4"]]);
    await wait(29);
    await comes("covered.mp4");
    expect(onItsWay()).toEqual([]);
  });

  it("one that had to make room and is wanted again comes all the same, and no still picture", async () => {
    film.show("usual", true);
    await settle();
    film.show("later", true);
    film.show("usual", true);
    await settle();
    expect([onItsWay(), seen()]).toEqual([["usual.mp4"], "usual, first picture"]);
    await comes("usual.mp4");
    expect([seen(), moves]).toEqual(["usual.mp4", [true]]);
  });

  it("one that is wanted in the other form after the window has changed takes its place too", async () => {
    film.show("usual", true);
    film.ready("covered");
    await settle();
    Object.assign(host, { clientWidth: 390, clientHeight: 300 });
    vi.stubGlobal("devicePixelRatio", 3);
    resized();
    await settle();
    expect(onItsWay()).toEqual(["usual on a phone.mp4"]);
    await comes("usual on a phone.mp4");
    expect([seen(), onItsWay()]).toEqual(["usual on a phone.mp4", ["covered on a phone.mp4"]]);
  });

  it("one that had to stop while the person waited for something else does not come back beside the one that is wanted by now", async () => {
    film.show("usual", true);
    film.ready("covered");
    await settle();
    film.back(true);
    await settle();
    film.show("later", true);
    await wait(60);
    expect(onItsWay()).toEqual([]);
    film.back(false);
    await settle();
    expect(onItsWay()).toEqual(["later.mp4"]);
    await comes("later.mp4");
    expect([seen(), onItsWay()]).toEqual(["later.mp4", ["covered.mp4"]]);
  });

  it("nothing more comes when the one that is wanted took too long, nor for whoever wants nothing to move by now, nor after the end", async () => {
    film.show("usual", false);
    film.ready("covered");
    await wait(30);
    expect([seen(), onItsWay(), asked]).toEqual(["usual, still", [], ["usual.mp4"]]);
    await wait(30);
    film.show("later", false);
    await settle();
    turned({ matches: true });
    await comes("later.mp4");
    expect([seen(), onItsWay()]).toEqual(["later, still", []]);
    film.end();
    host.kids = [];
    open();
    film.show("usual", false);
    film.ready("covered");
    await settle();
    film.end();
    coming.get("usual.mp4")!();
    await settle();
    expect(onItsWay()).toEqual([]);
  });

  it("the next one is asked for once, and not again in the other form when the window changes much later", async () => {
    film.show("usual", true);
    film.ready("covered");
    await settle();
    for (const url of ["usual.mp4", "covered.mp4"]) await comes(url);
    Object.assign(host, { clientWidth: 390, clientHeight: 300 });
    vi.stubGlobal("devicePixelRatio", 3);
    resized();
    await settle();
    await comes("usual on a phone.mp4");
    expect([seen(), onItsWay()]).toEqual(["usual on a phone.mp4", []]);
  });
});

describe("while the person waits for something else", () => {
  it("no clip is loaded, and what was on its way is asked for again afterwards", async () => {
    await show("days", false);
    fails.covered = "nothing";
    await show("covered", false);
    expect(asked).toEqual(["days.mp4", "covered.mp4"]);
    film.back(true);
    film.ready("later");
    // Far longer than a clip may take.
    await wait(100);
    expect(asked).toEqual(["days.mp4", "covered.mp4"]);
    expect(seen()).toBe("days.mp4");
    fails = {};
    film.back(false);
    await settle();
    videos().at(-1)!.at(0);
    expect(seen()).toBe("covered.mp4");
    expect(asked.slice(2).sort()).toEqual(["covered.mp4", "later.mp4"]);
  });
  it("one that is here already plays all the same", async () => {
    await show("days", false);
    film.ready("covered");
    await settle();
    film.back(true);
    await show("covered", false);
    expect(seen()).toBe("covered.mp4");
  });
  it("it is their turn again once nobody waits any more", () => {
    const told: boolean[] = [];
    const end = heed((back) => void told.push(back));
    const [a, b] = [waits(), waits()];
    a();
    a();
    expect(told.at(-1)).toBe(true);
    b();
    expect(told.at(-1)).toBe(false);
    end();
    waits()();
    expect(told).toHaveLength(5);
  });
});

it("throws nothing at the page in a browser that is too old for it", async () => {
  vi.stubGlobal("AbortSignal", {});
  film.show("usual", false);
  expect(() => film.ready("covered")).not.toThrow();
  await settle();
  videos().at(-1)?.at(0);
  expect(seen()).toBe("usual.mp4");
});

it("shows one picture that stands still when this computer is too slow, and the page goes on", async () => {
  await show("usual", false);
  // First every second picture, then none that moves.
  for (let i = 1; i < 200 && videos().length; i++) {
    videos()[0]!.at(i / 5);
    await wait(0.2);
  }
  expect(seen()).toBe("usual, still");
  await show("covered", false);
  expect(seen()).toBe("covered, still");
  await wait(8);
  expect(over).toEqual(["covered"]);
  await wait(30);
  await show("later", false);
  expect(seen()).toBe("later.mp4");
});

it("changes nothing by itself for whoever wants nothing to move", async () => {
  film.end();
  [calm, host.kids] = [true, []];
  open();
  expect(film.still).toBe(true);
  await show("usual", false);
  expect(seen()).toBe("usual, still");
  await wait(60);
  expect([over, asked]).toEqual([[], []]);
});

it("shows no name tags when days were to go by, because that part of the clip never plays then", () => {
  for (const form of ["wide", "phone"] as const) expect(CLIPS.days[form]).toEqual({ ...CLIPS.later[form], still: CLIPS.later[form].first });
});

it("draws the picture anew when the window changes while the film is held, or it would be stretched", async () => {
  await show("usual", true);
  film.hold(true);
  const before = drawn.cols;
  host.clientWidth = 1000;
  drawn.src = "";
  resized();
  expect(drawn.src).toContain("usual");
  expect(drawn.cols).toBeLessThan(before);
});

it("stands still as soon as the device asks for less motion, and stays so", async () => {
  await show("usual", true);
  calm = true;
  turned({ matches: true });
  await settle();
  expect(seen()).toBe("usual, still");
  await show("covered", false);
  expect(seen()).toBe("covered, still");
  expect(film.still).toBe(true);
  await wait(60);
  expect(over).toEqual([]);
});

it("says when something moves and when nothing can, so that no button offers to stop a still picture", async () => {
  fails = { usual: 404 };
  await show("usual", false);
  expect(moves).not.toContain(true);
  await wait(31);
  await show("covered", true);
  expect(moves.at(-1)).toBe(true);
  calm = true;
  turned({ matches: true });
  expect(moves.at(-1)).toBe(false);
});

it("waits for the first picture of a clip in a browser that does not say when it is there", async () => {
  const frames: ((now: number) => void)[] = [];
  vi.stubGlobal("requestAnimationFrame", (f: (now: number) => void) => frames.push(f));
  const next = () => frames.splice(0).forEach((f) => f(performance.now()));
  Object.assign(doc, {
    createElement: () => {
      const v = Object.assign(new Video(), { readyState: 0 });
      delete v.requestVideoFrameCallback;
      return v;
    },
  });
  film.hold(true);
  film.show("usual", true);
  await settle();
  next();
  next();
  expect(drawn.src).toBe("");
  videos()[0]!.readyState = 2;
  next();
  expect(drawn.src).toBe("usual.mp4");
});
