/** Counts what each visitor uses, and says who one visitor is. */
import { isIP } from "node:net";

/** At most `max` per key in each window, or at one time when the window never ends. A function when that can change. It remembers a fixed number of keys, so strangers cannot fill the memory. */
export class Limiter {
  private start = 0;
  private used = new Map<string, number>();
  private max: () => number;
  private ms: number;
  private keys: number;
  constructor(max: number | (() => number), ms: number, keys = 10_000) {
    [this.max, this.ms, this.keys] = [typeof max === "number" ? () => max : max, ms, keys];
  }

  room(key: string, n = 1): boolean {
    const now = Date.now();
    // A window that begins in the future comes from a clock that was ahead.
    if (now < this.start || now - this.start >= this.ms) {
      this.start = now;
      this.used.clear();
    }
    return (this.used.get(key) ?? 0) + n <= this.max();
  }

  take(key: string, n = 1): boolean {
    if (!this.room(key, n)) return false;
    // The oldest key makes room. The limits that count everybody still hold.
    if (!this.used.has(key) && this.used.size >= this.keys) this.used.delete(this.used.keys().next().value!);
    this.used.set(key, (this.used.get(key) ?? 0) + n);
    return true;
  }

  /** Seconds until the window ends. */
  get wait(): number {
    return Math.max(1, Math.ceil((this.start + this.ms - Date.now()) / 1000));
  }
}

/** For one visitor, and for all together. */
export interface Limits {
  each: Limiter;
  all: Limiter;
}
/** Uses the first that has enough left. */
export const take = (from: Limits[], who: string, n = 1) => from.some(({ each, all }) => all.room("all", n) && each.take(who, n) && all.take("all", n));
/** Seconds until one of them has enough. */
export const waitFor = (from: Limits[], who: string, n = 1) => Math.min(...from.map(({ each, all }) => Math.max(each.room(who, n) ? 0 : each.wait, all.room("all", n) ? 0 : all.wait)));
/** Whether this visitor alone has used up too much, and not all together. */
export const own = (from: Limits[], who: string, n = 1) => !from.some(({ each }) => each.room(who, n));
/** When a limit of a month ends, in words. */
export function inDays(seconds: number): string {
  const days = Math.ceil(seconds / (24 * 3600));
  return days > 1 ? `in ${days} days` : "tomorrow";
}

/** One IPv6 line usually has a whole /56, so that counts as one visitor. */
export function visitor(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (mapped) return mapped;
  const plain = ip.split("%")[0]!;
  if (isIP(plain) !== 6) return isIP(plain) === 4 ? plain : "unknown";
  const [head = "", tail] = plain.split("::");
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  const words = tail === undefined ? front : [...front, ...Array<string>(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back];
  return `${words.slice(0, 4).map((w, i) => (parseInt(w, 16) & (i < 3 ? 0xffff : 0xff00)).toString(16)).join(":")}::/56`;
}
