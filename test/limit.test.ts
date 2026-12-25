/** The counters behind every endpoint, on their own. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Limiter, take, visitor, waitFor } from "../server/limit.ts";

beforeEach(() => void vi.useFakeTimers({ now: 1_000_000, toFake: ["Date"] }));
afterEach(() => void vi.useRealTimers());
const both = (each: number, all: number, ms = 10_000) => ({ each: new Limiter(each, ms), all: new Limiter(all, ms) });

it("starts again when the time is over, and not before, and says how long that is", () => {
  const l = new Limiter(2, 10_000);
  expect([l.take("a"), l.take("a"), l.take("a"), l.take("b", 2), l.take("b"), l.take("c", 3)]).toEqual([true, true, false, true, false, false]);
  expect(l.wait).toBe(10);
  vi.advanceTimersByTime(7_500);
  expect(l.wait).toBe(3);
  vi.advanceTimersByTime(2_499);
  expect([l.wait, l.take("a")]).toEqual([1, false]);
  vi.advanceTimersByTime(1);
  expect([l.take("a", 2), l.take("a")]).toEqual([true, false]);
});
it("starts again when the clock was ahead and has been set right, and not only when the old time comes round", () => {
  const l = new Limiter(1, 10_000);
  vi.setSystemTime(90_000_000);
  expect([l.take("a"), l.take("a")]).toEqual([true, false]);
  vi.setSystemTime(1_000_000);
  expect([l.take("a"), l.take("a"), l.wait]).toEqual([true, false, 10]);
});
it("forgets the oldest visitors and never grows past its size, and one it knows pushes nobody out", () => {
  const l = new Limiter(2, 10_000, 100);
  for (let i = 0; i < 5000; i++) l.take(`k${i}`);
  expect((l as unknown as { used: Map<string, number> }).used.size).toBe(100);
  const two = new Limiter(5, 10_000, 2);
  for (const who of ["a", "b", "b", "b"]) two.take(who);
  expect([two.take("a", 5), two.take("a", 4)]).toEqual([false, true]);
});
it("needs room for the visitor and for all together, takes from both, and goes on with the next share", () => {
  const [first, second] = [both(2, 3), both(1, 1)];
  const from = [first, second];
  // Two of the first share, then the second one, then nothing.
  expect([1, 2, 3, 4].map(() => take(from, "a"))).toEqual([true, true, true, false]);
  // One is left of the first for somebody else, and nobody has used it up by asking in vain.
  expect([take(from, "b"), take(from, "b"), take(from, "c")]).toEqual([true, false, false]);
  expect([first.all.room("all"), first.each.room("c"), first.each.room("b", 1), first.each.room("b", 2)]).toEqual([false, true, true, false]);
  expect(take([both(10, 10)], "a", 11)).toBe(false);
});
it("says when the first of the shares has enough again for this visitor", () => {
  const [slow, fast] = [both(1, 5, 60_000), both(1, 5, 20_000)];
  expect(waitFor([slow, fast], "a")).toBe(0);
  take([slow], "a");
  expect([waitFor([slow], "a"), waitFor([slow, fast], "a"), waitFor([slow], "b"), waitFor([slow], "b", 2)]).toEqual([60, 0, 0, 60]);
  take([fast], "a");
  expect(waitFor([slow, fast], "a")).toBe(20);
  const full = both(5, 1, 30_000);
  take([full], "a");
  expect(waitFor([full], "b")).toBe(30);
});

it("knows an IPv6 line by its first 56 bits and an IPv4 address by itself, however they are written", () => {
  // An ordinary line has a /56, which is 256 networks.
  expect(new Set(["2001:db8::1", "2001:db8::ffff:2", "2001:0db8:0:ff:9:8:7:6", "2001:DB8:0:0::4"].map(visitor)).size).toBe(1);
  expect(visitor("2001:db8:0:100::1")).not.toBe(visitor("2001:db8::1"));
  for (const [ip, line] of [
    ["::1", "0:0:0:0"],
    ["2001:db8:abcd:12ff:1:2:3:4", "2001:db8:abcd:1200"],
    ["ffff:ffff:ffff:ffff::", "ffff:ffff:ffff:ff00"],
    ["8001:8002:8003:8104::1", "8001:8002:8003:8100"],
    ["1::2:3:4:5:6:7", "1:0:2:0"],
    ["1::200:300:400:500:600:700", "1:0:200:300"],
    ["::a:b:c:d00:1:2:3", "0:a:b:0"],
    ["fe80::1%eth0", "fe80:0:0:0"],
  ] as const) expect([ip, visitor(ip)]).toEqual([ip, `${line}::/56`]);
  expect(["::ffff:9.8.7.6", "9.8.7.6", "junk"].map(visitor)).toEqual(["9.8.7.6", "9.8.7.6", "unknown"]);
});
