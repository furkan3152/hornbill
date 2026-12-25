/** What stays on this device. The keeper runs in a worker, which has no storage of its own, so the page lends it one entry: the shelf. */
import type { Address, Hex } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Attempt } from "../src/core/spend.ts";
import { type Shelf, shelf } from "../src/shelf.ts";
import { Damaged, type Kept, storeOn, withLock } from "../src/store.ts";
import { fakeStorage } from "./fixtures/storage.ts";

const SMALL: Address = "0x00000000000000000000000000000000000b0b02";
const BIG: Address = "0x00000000000000000000000000000000000a11ce";
const hash = `0x${"1f".repeat(32)}` as Hex;
const words = "test test test test test test test test test test test junk";
const attempt: Attempt = { to: SMALL, usdt: "20", shares: "21", input: `0x${"07".repeat(32)}`, at: 5 };
const bare: Kept = { words, small: [], payers: [] };
const all: Kept = { words, small: [{ at: SMALL, since: 3, big: BIG, day: 9 }], payers: [BIG], homes: [BIG], deposit: { hash, count: 3, commitment: hash, at: 6 }, step: { hash, count: 4, commitment: hash, at: 7 }, attempt: { ...attempt, gas: true, home: true, outputs: [hash], txHash: hash, turnedAway: true, failed: true } };
const { attempt: _, ...settled } = all;

let box: ReturnType<typeof fakeStorage>;
beforeEach(() => void vi.stubGlobal("localStorage", (box = fakeStorage())));
afterEach(() => void vi.unstubAllGlobals());
const only = () => box.key(0)!;
const store = storeOn(shelf);

describe("the store", () => {
  it("keeps one refill wallet and gives back what it was given", async () => {
    expect(await store.kept()).toBeNull();
    expect(await store.change(() => all)).toEqual(all);
    expect(await store.kept()).toEqual(all);
    expect(await store.change((k) => ({ words: k!.words, small: [], payers: [] }))).toEqual(bare);
    expect([await store.kept(), box.length]).toEqual([bare, 1]);
    expect(await store.change(() => null)).toBeNull();
    expect([await store.kept(), box.length]).toEqual([null, 0]);
  });

  it("never puts another wallet in the place of the one it keeps", async () => {
    await store.change(() => all);
    await expect(store.change((k) => ({ ...k!, words: words.replace("junk", "test") }))).rejects.toThrow("another refill wallet");
    expect(await store.kept()).toEqual(all);
  });

  it("lets no other payment take the place of an open one", async () => {
    await store.change(() => all);
    const other = { ...attempt, input: hash };
    await expect(store.change((k) => ({ ...k!, attempt: other }))).rejects.toThrow("still open");
    await store.change((k) => ({ ...k!, attempt }));
    await store.change(() => settled);
    await store.change((k) => ({ ...k!, attempt: other }));
    expect((await store.kept())!.attempt!.input).toBe(hash);
  });

  it("never takes a damaged entry for an empty one, unless it is told to", async () => {
    await store.change(() => all);
    const good = box.getItem(only())!;
    const bad = [
      "", "null", "{}", "[]", good.slice(0, -2), good.replace('"version":1', '"version":2'), good.replace(words, "too few words"), good.replace(SMALL, "0x12"), good.replace(/"small":\[.*?\]/, '"small":7'),
      good.replace(/"payers":\[.*?\]/, '"payers":[5]'), good.replace('"count":3', '"count":"3"'), good.replace('"at":6', '"at":-6'), good.replace('"count":4', '"count":-4'), good.replace('"at":7', '"at":"7"'), good.replace('"usdt":"20"', '"usdt":20'), good.replace(/"outputs":\[.*?\]/, '"outputs":["x"]'),
      good.replace(/"homes":\[.*?\]/, '"homes":["x"]'), good.replace('"home":true', '"home":1'), good.replace('"turnedAway":true', '"turnedAway":1'), good.replace('"failed":true', '"failed":1'),
    ];
    for (const text of bad) {
      expect(text).not.toBe(good);
      box.setItem(only(), text);
      await expect(store.kept()).rejects.toThrow(Damaged);
      await expect(store.change(() => all)).rejects.toThrow(Damaged);
      await expect(store.change(() => null)).rejects.toThrow(Damaged);
      expect(box.getItem(only())).toBe(text);
      // Somebody has typed the 12 words again.
      await store.change((k) => (expect(k).toBeNull(), bare), { broken: true });
      expect(await store.kept()).toEqual(bare);
    }
    // One that can be read is never put aside like that.
    await store.change(() => all);
    await expect(store.change((k) => (expect(k).toEqual(all), { ...bare, words: words.replace("junk", "test") }), { broken: true })).rejects.toThrow("another refill wallet");
  });

  it("keeps nothing that it could not read again, and says so when the browser cannot save", async () => {
    await expect(store.change(() => ({ ...all, payers: ["0x1" as Address] }))).rejects.toThrow("could not be saved");
    expect(await store.kept()).toBeNull();
    box.full = true;
    await expect(store.change(() => all)).rejects.toThrow("could not save");
    vi.stubGlobal("localStorage", undefined);
    await expect(store.kept()).rejects.toThrow("read its storage");
  });

  it("writes nothing when nothing changes", async () => {
    await store.change(() => all);
    box.full = true;
    expect(await store.change((k) => k)).toEqual(all);
  });
});

describe("two tabs", () => {
  /** Another tab does this right after this one has read, once. */
  const meanwhile = (work: () => Promise<unknown>): Shelf => {
    let left = 1;
    return { read: async () => { const text = shelf.read(); if (left-- > 0) await work(); return text; }, swap: async (was: string | null, next: string | null) => shelf.swap(was, next) } as unknown as Shelf;
  };

  it("lose nothing when both write at the same moment", async () => {
    await store.change(() => bare);
    const seen: (Attempt | undefined)[] = [];
    const slow = storeOn(meanwhile(() => store.change((k) => ({ ...k!, attempt }))));
    await slow.change((k) => (seen.push(k!.attempt), { ...k!, payers: [BIG] }));
    expect(seen).toEqual([undefined, attempt]);
    expect(await store.kept()).toEqual({ ...bare, payers: [BIG], attempt });
  });

  it("never have two payments open: the slower one is told before anything leaves", async () => {
    await store.change(() => bare);
    const slow = storeOn(meanwhile(() => store.change((k) => ({ ...k!, attempt }))));
    await expect(slow.change((k) => ({ ...k!, attempt: { ...attempt, input: hash } }))).rejects.toThrow("still open");
    expect((await store.kept())!.attempt).toEqual(attempt);
  });

  it("do not bring a wallet back that the other one has just forgotten", async () => {
    await store.change(() => bare);
    const slow = storeOn(meanwhile(() => store.change(() => null)));
    expect(await slow.change((k) => k && { ...k, payers: [BIG] })).toBeNull();
    expect(box.length).toBe(0);
  });

  it("work one at a time, and not at all without locks", async () => {
    const held = new Set<string>();
    const locks = {
      async request(name: string, _: object, fn: (l: object | null) => unknown) {
        if (held.has(name)) return fn(null);
        held.add(name);
        try {
          return await fn({ name });
        } finally {
          held.delete(name);
        }
      },
    };
    vi.stubGlobal("navigator", { locks });
    let free = () => {};
    const first = withLock("move", () => new Promise<string>((r) => (free = () => r("first"))));
    await expect(withLock("move", async () => "second")).rejects.toThrow("is busy with another step, perhaps in another tab. Try again in a moment.");
    await expect(withLock("other", async () => "other")).resolves.toBe("other");
    free();
    await expect(first).resolves.toBe("first");
    await expect(withLock("move", async () => { throw new Error("down"); })).rejects.toThrow("down");
    await expect(withLock("move", async () => "third")).resolves.toBe("third");
    vi.stubGlobal("navigator", {});
    await expect(withLock("move", async () => 1)).rejects.toThrow("too old");
  });
});

describe("the shelf", () => {
  it("puts something in its place only as long as nobody else has", () => {
    expect(shelf.swap(null, "a")).toBe(true);
    expect(shelf.swap(null, "b")).toBe(false);
    expect(shelf.swap("b", "c")).toBe(false);
    expect(shelf.read()).toBe("a");
    expect(shelf.swap("a", "b")).toBe(true);
    expect(shelf.swap("a", null)).toBe(false);
    expect(shelf.swap("b", null)).toBe(true);
    expect([shelf.read(), box.length]).toEqual([null, 0]);
  });

  it("asks the browser not to clear it by itself, once something is kept, and lives with a no", async () => {
    const persist = vi.fn(async () => false);
    vi.stubGlobal("navigator", { storage: { persisted: async () => false, persist } });
    shelf.swap(null, "a");
    shelf.swap("a", "b");
    await vi.waitFor(() => expect(persist).toHaveBeenCalledTimes(1));
    shelf.swap("b", null);
    vi.stubGlobal("navigator", {});
    expect(shelf.swap(null, "a")).toBe(true);
  });
});
