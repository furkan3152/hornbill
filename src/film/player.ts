/**
 * Plays the scenes behind the page. They are ready-made clips, a few hundred
 * kilobytes each, so nothing in them is computed here. A computer that cannot
 * keep up with that sees every second picture, and after that one that stands
 * still. A browser that cannot draw the pattern of the inks shows the clip as it is.
 */
import { type Fit, PHONE, type See, fit } from "./fit.ts";
import { type Ink, inkOn } from "./ink.ts";
import { Pace } from "./pace.ts";

interface Cut {
  mp4: string;
  webm: string;
  /** Its first picture, there before the clip is. */
  first: string;
  /** The picture that tells the most, for whoever sees no moving ones. */
  still: string;
}
export interface Clip {
  wide: Cut;
  phone: Cut;
  see: See;
  /** Ends here instead, in seconds. */
  until?: number;
}
type Way = "ink" | "half" | "plain" | "still";
/** What the page asked for last. */
interface Wish {
  name: string;
  loop: boolean;
  rounds: number;
}

const RATE = 15;
const DISSOLVE = 480;
/** How long a clip is, in seconds. */
const LENGTH = 8;
/** After so many milliseconds a computer that was too slow gets another chance, and so does a server that had no clip. One that takes longer to load is given up. */
const REST = 30_000;
const LESS = "(prefers-reduced-motion: reduce)";
const calm = () => matchMedia(LESS).matches || !!(navigator as { connection?: { saveData?: boolean } }).connection?.saveData;

export class Film {
  private way: Way = calm() ? "still" : "ink";
  private held = false;
  private box = document.createElement("div");
  private img = new Image();
  /** The same picture in a mirror, for a window that is a little wider. */
  private edge = new Image();
  private canvas = document.createElement("canvas");
  private ink: Promise<Ink | null>;
  private want: Wish | null = null;
  /** What plays. It can still be the clip before the one that the page wants. */
  private on: HTMLVideoElement | null = null;
  /** What the canvas shows. It stays there without playing when nothing can take its place. */
  private last: HTMLVideoElement | null = null;
  private files = new Map<string, Promise<string>>();
  /** The one clip that is on its way. Two side by side both come late on a slow line, or never. */
  private going: { url: string; stop: AbortController } | null = null;
  /** The clip that will be needed after the one that is wanted now. */
  private soon: string | null = null;
  /** Ends the loading of clips while the person waits for something else. */
  private calls = new AbortController();
  /** Settled while clips may be loaded. */
  private free = Promise.resolve();
  private goOn: (() => void) | null = null;
  private place: Fit | null = null;
  private side = 0;
  private pace = new Pace();
  /** When it got too slow for moving pictures. */
  private fell = 0;
  /** When a clip did not load. */
  private missed = -REST;
  /** Runs while a picture stands in place of a clip. */
  private clock: ReturnType<typeof setTimeout> | null = null;
  private stands = false;
  private turn = 0;
  private over = new AbortController();
  private host: HTMLElement;
  private clips: Record<string, Clip>;
  private ended: (name: string) => void;
  private moving: (yes: boolean) => void;
  /** The ink, once it is here. */
  private pen: Ink | null = null;

  /** ended hears when a clip that was to play once is over, or would have been if it had come. Where nothing is to move it hears nothing. moving hears whether there is anything that could be held. */
  constructor(host: HTMLElement, clips: Record<string, Clip>, ended: (name: string) => void, moving: (yes: boolean) => void = () => {}) {
    [this.host, this.clips, this.ended, this.moving] = [host, clips, ended, moving];
    this.box.className = "reel";
    this.img.alt = this.edge.alt = "";
    this.edge.className = "edge";
    this.canvas.hidden = true;
    this.box.append(this.img, this.edge, this.canvas);
    host.append(this.box);
    this.ink = this.way === "ink" ? inkOn(this.canvas).catch(() => null) : Promise.resolve(null);
    const { signal } = this.over;
    // Somebody may ask for less motion while the film runs. Older browsers cannot tell.
    matchMedia(LESS).addEventListener?.("change", ({ matches }) => {
      if (!matches || this.way === "still") return;
      this.turnTo("still");
      if (this.want && this.place) this.stand();
    }, { signal });
    const sizes = new ResizeObserver(() => this.lay());
    sizes.observe(host);
    signal.addEventListener("abort", () => sizes.disconnect());
    document.addEventListener("visibilitychange", () => this.wake(), { signal });
    // The scene that the page wants comes as soon as the line is back.
    addEventListener("online", () => {
      this.missed = -REST;
      if (this.want && this.place && !this.on) void this.start();
    }, { signal });
    // A canvas without its context can turn white, and one that is held draws no more.
    this.canvas.addEventListener("webglcontextlost", () => {
      this.canvas.hidden = true;
      if (this.way !== "still") this.turnTo("plain");
    }, { signal });
    // A phone that saves its battery plays nothing before the first touch.
    for (const e of ["pointerdown", "keydown"]) addEventListener(e, () => this.wake(), { signal, passive: true });
  }

  /** Whether anything moves at all on this device. */
  get still() {
    return this.way === "still";
  }

  /** How much of the window something covers at the right. */
  aside(px: number) {
    if (px === this.side) return;
    this.side = px;
    this.lay();
  }

  /** Lets one clip grow out of the one before. loop: again and again; otherwise it plays so many rounds, and the page hears when it is over. */
  show(name: string, loop: boolean, rounds = 1) {
    const same = this.want?.name === name;
    this.want = { name, loop, rounds };
    if (same) {
      if (this.on) this.on.loop = loop;
      return this.wait();
    }
    if (this.fell && !calm() && performance.now() - this.fell > REST) {
      this.fell = 0;
      this.way = "half";
    }
    if (this.place) void this.start();
    else this.lay();
  }

  /** Fetches a clip that will be needed soon, once the one that is wanted now is here. */
  ready(name: string) {
    this.soon = name;
    this.next();
  }

  private next() {
    if (this.soon && !this.going && this.way !== "still" && this.place) void this.file(this.soon).then(() => (this.soon = null), () => {});
  }

  /** Loads nothing for a while. A clip that was on its way is asked for again afterwards. */
  back(on: boolean) {
    if (on === !!this.goOn) return;
    if (on) {
      this.free = new Promise((r) => (this.goOn = r));
      this.calls.abort();
    } else {
      this.calls = new AbortController();
      this.goOn!();
      this.goOn = null;
    }
  }

  hold(on: boolean) {
    this.held = on;
    this.wake();
  }

  end() {
    this.over.abort();
    this.turn += 1;
    this.soon = null;
    clearTimeout(this.clock!);
    this.on?.pause();
    void this.ink.then((i) => i?.end());
    for (const f of this.files.values()) void f.then((u) => URL.revokeObjectURL(u), () => {});
    this.box.remove();
  }

  private cut(name: string): Cut {
    return this.clips[name]![this.place!.frame === PHONE ? "phone" : "wide"];
  }

  /** The whole file at once: a clip that has begun never waits for the network. Whatever else is on its way makes room. */
  private file(name: string): Promise<string> {
    const cut = this.cut(name);
    const url = document.createElement("video").canPlayType('video/mp4; codecs="avc1.4D401E"') ? cut.mp4 : cut.webm;
    let f = this.files.get(url);
    if (!f) {
      if (performance.now() - this.missed < REST) return Promise.reject(new Error("A clip did not load a moment ago."));
      if (this.going) {
        this.files.delete(this.going.url);
        this.going.stop.abort();
      }
      const mine = (this.going = { url, stop: new AbortController() });
      f = this.load(url, mine.stop.signal);
      const over = (here: boolean) => {
        if (this.going !== mine) return;
        this.going = null;
        if (!here) {
          this.files.delete(url);
          this.missed = performance.now();
        }
        this.next();
      };
      f.then(() => over(true), () => over(false));
      this.files.set(url, f);
    }
    return f;
  }

  private async load(url: string, other: AbortSignal): Promise<string> {
    await this.free;
    if (other.aborted) throw new Error("Another clip is wanted by now.");
    const { signal } = this.calls;
    const stop = new AbortController();
    const late = setTimeout(() => stop.abort(), REST);
    for (const s of [signal, other]) s.addEventListener("abort", () => stop.abort());
    try {
      const r = await fetch(url, { signal: stop.signal, priority: "low" });
      if (!r.ok) throw new Error(`The clip did not load (${r.status}).`);
      return URL.createObjectURL(await r.blob());
    } catch (e) {
      if (signal.aborted) return this.load(url, other);
      throw e;
    } finally {
      clearTimeout(late);
    }
  }

  private async start() {
    const turn = ++this.turn;
    const { name } = this.want!;
    const before = this.on;
    this.stands = false;
    this.wait();
    if (this.way === "still") return this.stand();
    if (!before) void this.put(this.cut(name).first);
    const video = document.createElement("video");
    // In Firefox the keyboard would stop at it.
    Object.assign(video, { tabIndex: -1, muted: true, playsInline: true, preload: "auto", disableRemotePlayback: true });
    let rounds = 0;
    const over = () => {
      if (turn !== this.turn) return;
      if (!this.want!.loop && ++rounds >= this.want!.rounds) return this.ended(name);
      video.currentTime = 0;
      void video.play().catch(() => {});
    };
    try {
      const [url, ink] = await Promise.all([this.file(name), this.ink]);
      if (turn !== this.turn) return;
      this.pen = ink;
      if (!ink && this.way !== "plain") this.turnTo("plain");
      video.loop = this.want!.loop;
      video.src = url;
      video.style.width = this.img.style.width;
      this.box.insertBefore(video, this.canvas);
      video.addEventListener("ended", over);
      // The file is there and is no film.
      video.addEventListener("error", () => turn === this.turn && this.stand());
      if (!document.hidden && !this.held) await video.play().catch(() => {});
      if (turn !== this.turn) return video.remove();
      // A clip that gives way before it has grown to its full size never removes the one below it.
      for (const v of this.box.querySelectorAll("video")) if (v !== video && v !== before) v.remove();
      this.on = video;
      this.moving(true);
      this.roll(video, before, ink, this.clips[name]!.until, over);
    } catch {
      // Without the clip the page is as useful as with it.
      if (turn === this.turn) this.stand();
    }
  }

  private roll(video: HTMLVideoElement, before: HTMLVideoElement | null, ink: Ink | null, until: number | undefined, over: () => void) {
    let first = 0;
    let last = -1;
    let n = 0;
    const each = (now: number, at: number) => {
      if (this.on !== video || this.over.signal.aborted) return;
      if (at !== last) {
        if (!first) {
          first = now;
          before?.pause();
          if (before) ink?.keep();
        }
        const grown = before && !video.paused ? Math.min(1, (now - first + 1000 / RATE) / DISSOLVE) : 1;
        if (this.way !== "plain" && (!ink || ink.gone)) this.turnTo("plain");
        if (this.way === "ink" || (this.way === "half" && n++ % 2 === 0)) {
          ink!.draw((this.last = video), this.place!, grown);
          this.canvas.hidden = false;
        }
        if (grown === 1) before?.remove();
        const step = Math.round((at - last) * RATE);
        const pace = last >= 0 && step > 0 && !document.hidden ? this.pace.saw(step) : null;
        const ends = !!until && at >= until && last < until;
        last = at;
        if (pace === "slow") {
          if (this.way === "ink") this.turnTo("half");
          else return this.stop();
        } else if (pace === "fine" && this.way === "half") this.turnTo("ink", 40);
        if (ends) {
          video.pause();
          over();
          if (video.paused) return;
        }
      }
      ask();
    };
    const ask = () => {
      if ("requestVideoFrameCallback" in video) video.requestVideoFrameCallback((now, m) => each(now, m.mediaTime));
      // This one does not wait for a picture. Without one the clip before would stay.
      else requestAnimationFrame((now) => ((video as HTMLVideoElement).readyState >= 2 ? each(now, Math.floor((video as HTMLVideoElement).currentTime * RATE) / RATE) : this.on === video && ask()));
    };
    ask();
  }

  private turnTo(way: Way, patience?: number) {
    this.way = way;
    this.pace = new Pace(patience);
    if (way === "plain") [this.canvas.hidden, this.box.className] = [true, "reel plain"];
  }

  /** This computer is too slow. */
  private stop() {
    this.fell = performance.now();
    this.turnTo("still");
    this.stand();
  }

  /** The picture that tells the most, in place of a clip that does not come or does not run. */
  private stand() {
    this.turn += 1;
    this.on = null;
    this.box.querySelectorAll("video").forEach((v) => v.pause());
    void this.put(this.cut(this.want!.name).still);
    this.stands = !calm();
    this.moving(false);
    this.wait();
  }

  /** Shows a picture in place of whatever is there, once it has loaded. On a broken line it does not, and what was there stays. */
  private async put(url: string) {
    const { turn } = this;
    const old = this.box.querySelectorAll("video");
    const next = new Image();
    next.src = url;
    // The first of all has nothing to take the place of.
    if (!this.img.src) this.img.src = this.edge.src = url;
    if (!(await next.decode().then(() => true, () => false)) || turn !== this.turn) return;
    this.img.src = this.edge.src = url;
    old.forEach((v) => v.remove());
    if (!this.on) this.canvas.hidden = true;
  }

  /** The page hears when a clip that did not come would have been over. */
  private wait() {
    const { name, loop, rounds } = this.want!;
    if (!this.stands || loop || document.hidden || this.held) {
      clearTimeout(this.clock!);
      this.clock = null;
    } else this.clock ??= setTimeout(() => this.ended(name), (this.clips[name]!.until ?? LENGTH) * rounds * 1000);
  }

  private wake() {
    const v = this.on;
    if (!v) return this.want ? this.wait() : undefined;
    if (document.hidden || this.held) v.pause();
    else if (v.paused && !v.ended) void v.play().catch(() => {});
  }

  /** Puts the picture into the window, now and whenever the window changes. */
  private lay() {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (!w || !h || !this.want) return;
    const old = this.place?.frame;
    const dpr = devicePixelRatio || 1;
    const f = (this.place = fit({ w, h, dpr, side: this.side }, this.clips[this.want.name]!.see));
    const u = f.k / dpr;
    const px = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, `${v * u}px`]));
    Object.assign(this.box.style, px({ width: Math.max(f.frame.w, f.x + f.cols), height: f.frame.h, left: -f.x, top: -f.y }));
    for (const x of [this.img, this.edge, ...this.box.querySelectorAll("video")]) Object.assign(x.style, px({ width: f.frame.w }));
    Object.assign(this.edge.style, px({ left: f.frame.w }));
    Object.assign(this.canvas.style, px({ width: f.cols, height: f.rows, left: f.x, top: f.y }));
    if (old === f.frame) {
      // A film that is held draws nothing by itself, and what it drew last would be stretched.
      if (this.last?.paused && !this.canvas.hidden && this.pen && !this.pen.gone) this.pen.draw(this.last, f, 1);
      return;
    }
    // The other file of the same scene, or the first one of all.
    this.box.querySelectorAll("video").forEach((v) => (v.pause(), v.remove()));
    this.on = null;
    this.canvas.hidden = true;
    void this.start();
  }
}
