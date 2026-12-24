/**
 * Plays the scenes behind the page. They are ready-made clips, a few hundred
 * kilobytes each, so nothing in them is computed here. A computer that cannot
 * keep up with that sees every second picture, and after that one that stands
 * still. A browser that cannot draw the pattern of the inks shows the clip as it is.
 */
import { type Fit, type Frame, PHONE, type See, fit } from "./fit.ts";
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
interface Playing {
  name: string;
  loop: boolean;
  frame: Frame;
  video: HTMLVideoElement | null;
}

const RATE = 15;
const DISSOLVE = 480;
/** After so many milliseconds a computer that was too slow gets another chance. */
const REST = 30_000;
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches || !!(navigator as { connection?: { saveData?: boolean } }).connection?.saveData;

export class Film {
  private way: Way = calm() ? "still" : "ink";
  private held = false;
  private box = document.createElement("div");
  private img = new Image();
  private canvas = document.createElement("canvas");
  private ink: Promise<Ink | null>;
  private on: Playing | null = null;
  private files = new Map<string, Promise<string>>();
  private place: Fit | null = null;
  private side = 0;
  private pace = new Pace();
  /** When it got too slow for moving pictures. */
  private fell = 0;
  private turn = 0;
  private over = new AbortController();
  private host: HTMLElement;
  private clips: Record<string, Clip>;
  private ended: (name: string) => void;

  /** ended hears when a clip that was to play once is over. */
  constructor(host: HTMLElement, clips: Record<string, Clip>, ended: (name: string) => void) {
    [this.host, this.clips, this.ended] = [host, clips, ended];
    this.box.className = "reel";
    this.img.alt = "";
    this.canvas.hidden = true;
    this.box.append(this.img, this.canvas);
    host.append(this.box);
    this.ink = this.way === "ink" ? inkOn(this.canvas).catch(() => null) : Promise.resolve(null);
    const { signal } = this.over;
    const sizes = new ResizeObserver(() => this.lay());
    sizes.observe(host);
    signal.addEventListener("abort", () => sizes.disconnect());
    document.addEventListener("visibilitychange", () => this.wake(), { signal });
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

  /** Lets one clip grow out of the one before. loop: again and again; otherwise the page hears when it is over. */
  show(name: string, loop: boolean) {
    if (this.fell && this.on?.name !== name && performance.now() - this.fell > REST) {
      this.fell = 0;
      this.way = "half";
    }
    if (this.on?.name === name) {
      this.on.loop = loop;
      if (this.on.video) this.on.video.loop = loop;
      return;
    }
    if (!this.place && !this.lay(name)) this.on = { name, loop, frame: PHONE, video: null };
    else void this.start(name, loop);
  }

  /** Fetches a clip that will be needed soon. */
  ready(name: string) {
    if (this.way !== "still" && this.place) void this.file(name).catch(() => {});
  }

  hold(on: boolean) {
    this.held = on;
    this.wake();
  }

  end() {
    this.over.abort();
    this.turn += 1;
    this.on?.video?.pause();
    void this.ink.then((i) => i?.end());
    for (const f of this.files.values()) void f.then((u) => URL.revokeObjectURL(u), () => {});
    this.box.remove();
  }

  private cut(name: string): Cut {
    return this.clips[name]![this.place!.frame === PHONE ? "phone" : "wide"];
  }

  /** The whole file at once: a clip that has begun never waits for the network. */
  private file(name: string): Promise<string> {
    const cut = this.cut(name);
    const url = document.createElement("video").canPlayType('video/mp4; codecs="avc1.4D401E"') ? cut.mp4 : cut.webm;
    let f = this.files.get(url);
    if (!f) {
      f = fetch(url).then(async (r) => {
        if (!r.ok) throw new Error(`The clip did not load (${r.status}).`);
        return URL.createObjectURL(await r.blob());
      });
      f.catch(() => this.files.delete(url));
      this.files.set(url, f);
    }
    return f;
  }

  private async start(name: string, loop: boolean) {
    const turn = ++this.turn;
    const before = this.on;
    const { frame } = this.place!;
    if (this.way === "still" || !before?.video) this.img.src = this.cut(name)[this.way === "still" ? "still" : "first"];
    if (this.way === "still") {
      this.on = { name, loop, frame, video: null };
      return;
    }
    const video = document.createElement("video");
    Object.assign(video, { muted: true, playsInline: true, loop, preload: "auto", disableRemotePlayback: true });
    const next: Playing = { name, loop, frame, video };
    if (!before) this.on = next;
    try {
      const [url, ink] = await Promise.all([this.file(name), this.ink]);
      if (turn !== this.turn) return;
      if (!ink) this.way = "plain";
      video.src = url;
      this.box.insertBefore(video, this.canvas);
      video.addEventListener("ended", () => this.on === next && this.ended(name));
      if (!document.hidden && !this.held) await video.play().catch(() => {});
      if (turn !== this.turn) return video.remove();
      this.on = next;
      this.roll(video, before?.video ?? null, ink);
    } catch {
      // Without the clip the page is as useful as with it.
      if (turn === this.turn) this.stop();
    }
  }

  private roll(video: HTMLVideoElement, before: HTMLVideoElement | null, ink: Ink | null) {
    let first = 0;
    let last = -1;
    let n = 0;
    const each = (now: number, at: number) => {
      if (this.on?.video !== video || this.over.signal.aborted) return;
      if (at !== last) {
        if (!first) {
          first = now;
          before?.pause();
          if (before) ink?.keep();
        }
        const grown = before ? Math.min(1, (now - first + 1000 / RATE) / DISSOLVE) : 1;
        if (this.way !== "plain" && (!ink || ink.gone)) this.turnTo("plain");
        if (this.way === "ink" || (this.way === "half" && n++ % 2 === 0)) {
          ink!.draw(video, this.place!, grown);
          this.canvas.hidden = false;
        }
        if (grown === 1) before?.remove();
        const step = Math.round((at - last) * RATE);
        const pace = last >= 0 && step > 0 && !document.hidden ? this.pace.saw(step) : null;
        last = at;
        if (pace === "slow") {
          if (this.way === "ink") this.turnTo("half");
          else return this.stop();
        } else if (pace === "fine" && this.way === "half") this.turnTo("ink", 40);
        const { until } = this.clips[this.on.name]!;
        if (until && at >= until) {
          video.pause();
          return this.ended(this.on.name);
        }
      }
      ask();
    };
    const ask = () => {
      if ("requestVideoFrameCallback" in video) video.requestVideoFrameCallback((now, m) => each(now, m.mediaTime));
      else requestAnimationFrame((now) => each(now, Math.floor((video as HTMLVideoElement).currentTime * RATE) / RATE));
    };
    ask();
  }

  private turnTo(way: Way, patience?: number) {
    this.way = way;
    this.pace = new Pace(patience);
    if (way === "plain") this.canvas.hidden = true;
  }

  /** The picture that tells the most, in place of a clip that does not come or does not run. */
  private stop() {
    this.fell = performance.now();
    this.turnTo("still");
    this.canvas.hidden = true;
    if (!this.on) return;
    this.box.querySelectorAll("video").forEach((v) => (v.pause(), v.remove()));
    this.on.video = null;
    this.img.src = this.cut(this.on.name).still;
  }

  private wake() {
    const v = this.on?.video;
    if (!v) return;
    if (document.hidden || this.held) v.pause();
    else if (v.paused && !v.ended) void v.play().catch(() => {});
  }

  /** Puts the picture into the window, now and whenever the window changes. */
  private lay(name = this.on?.name): boolean {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (!w || !h || !name) return false;
    const dpr = devicePixelRatio || 1;
    const f = (this.place = fit({ w, h, dpr, side: this.side }, this.clips[name]!.see));
    const u = f.k / dpr;
    const px = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, `${v * u}px`]));
    Object.assign(this.box.style, px({ width: f.frame.w, height: f.frame.h, left: -f.x, top: -f.y }));
    Object.assign(this.canvas.style, px({ width: f.cols, height: f.rows, left: f.x, top: f.y }));
    if (this.on && (!this.on.video || this.on.frame !== f.frame)) {
      const { loop, video } = this.on;
      // The other file of the same scene, or the first one of all.
      video?.pause();
      video?.remove();
      this.on = null;
      this.canvas.hidden = true;
      void this.start(name, loop);
    }
    return true;
  }
}
