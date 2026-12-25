/** The entry of the browser's storage had another name for some hours. Whoever has a refill wallet there finds it again, and no words are ever lost on the way. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { STORAGE_KEY as KEY } from "../src/core/config.ts";
import { moveIn, shelf } from "../src/shelf.ts";
import { fakeStorage } from "./fixtures/storage.ts";

const OLD = "hornbill:refill-wallet";
const entry = (words: string, more: object = {}) => JSON.stringify({ version: 1, words, small: [], payers: [], ...more });
const [first, other] = [entry("test test test junk"), entry("legal winner thank yellow")];

let box: ReturnType<typeof fakeStorage>;
beforeEach(() => void vi.stubGlobal("localStorage", (box = fakeStorage())));
afterEach(() => void vi.unstubAllGlobals());
const both = () => [box.getItem(KEY), box.getItem(OLD)];

it("goes by the name that every release since then reads", () => expect(KEY).toBe("refill-wallet"));

it("moves what lies under the old name, once and whole", () => {
  moveIn();
  expect(both()).toEqual([null, null]);
  box.setItem(OLD, first);
  moveIn();
  expect(both()).toEqual([first, null]);
  moveIn();
  expect(both()).toEqual([first, null]);
});

it("keeps the old one until the new one has been read back", () => {
  box.setItem(OLD, first);
  box.full = true;
  moveIn();
  expect(both()).toEqual([null, first]);
  box.full = false;
  // A browser that takes it and keeps nothing.
  const write = vi.spyOn(box, "setItem").mockImplementation(() => {});
  moveIn();
  expect(both()).toEqual([null, first]);
  write.mockRestore();
  // The page was closed in the middle of it.
  box.setItem(KEY, first);
  moveIn();
  expect(both()).toEqual([first, null]);
});

it("keeps both when they differ, and goes on with the new one", () => {
  box.setItem(OLD, first);
  box.setItem(KEY, other);
  moveIn();
  expect(both()).toEqual([other, first]);
  expect(shelf.read()).toBe(other);
});

it("says nothing when the browser does not let the page read its storage", () => {
  vi.stubGlobal("localStorage", { getItem: () => { throw new Error("SecurityError"); } });
  expect(moveIn).not.toThrow();
});

it("leaves no words behind when their wallet is forgotten, and those of another wallet where they are", () => {
  box.setItem(OLD, first);
  // The same words were typed again, and more has happened since.
  const later = entry("test test test junk", { payers: ["0x1"] });
  box.setItem(KEY, later);
  moveIn();
  expect(shelf.swap(later, null)).toBe(true);
  expect(both()).toEqual([null, null]);

  box.setItem(OLD, first);
  box.setItem(KEY, other);
  expect(shelf.swap(other, null)).toBe(true);
  expect(both()).toEqual([null, first]);
  // Nobody has seen these yet. They come back when the page starts again.
  moveIn();
  expect(shelf.read()).toBe(first);
  expect(shelf.swap(first, null)).toBe(true);
  expect(both()).toEqual([null, null]);
});
