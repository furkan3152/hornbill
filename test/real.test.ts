/** The refill wallet with real money. The page lends its storage, and everything else happens in a worker, or in the page where no worker starts, as here. */
import type { Address } from "viem";
import { afterAll, expect, it, vi } from "vitest";
import { accountOf } from "../src/core/words.ts";
import { shelf } from "../src/shelf.ts";
import { storeOn } from "../src/store.ts";
import { fakeStorage } from "./fixtures/storage.ts";

const WORDS = "test test test test test test test test test test test junk";
const SMALL: Address = "0x00000000000000000000000000000000000b0b02";
afterAll(() => void vi.unstubAllGlobals());

it("keeps the wallet in the page's own storage, and looks again when another tab has changed it or somebody comes back", async () => {
  const box = fakeStorage();
  const events: Record<string, () => void> = {};
  const hear = (type: string, fn: () => void) => void (events[type] = fn);
  const page = { visibilityState: "visible", addEventListener: hear };
  const asked = vi.fn(async () => { throw new TypeError("offline"); });
  for (const [name, value] of Object.entries({ localStorage: box, addEventListener: hear, document: page, location: { origin: "https://page.example", hash: "" }, fetch: asked, navigator: { locks: { request: (_: string, __: object, fn: (l: object) => unknown) => fn({}) } } })) vi.stubGlobal(name, value);

  const { openKeeper } = await import("../src/threads/desk.ts");
  const k = await openKeeper();
  expect(k.view()).toMatchObject({ address: null, damaged: false });
  expect(await k.keep(await k.make())).toBe(true);
  expect(await k.forget()).toBe(true);
  expect(await k.keep(WORDS)).toBe(true);
  expect(k.view().address).toBe(accountOf(WORDS).address);
  expect(JSON.parse(box.getItem(box.key(0)!)!)).toMatchObject({ words: WORDS, small: [] });
  expect(await k.words()).toBe(WORDS);

  const store = storeOn(shelf);
  /** Nobody answers here, and it takes a moment to be sure of that. */
  const soon = (check: () => void) => vi.waitFor(check, { timeout: 8_000 });
  const choose = (at: Address) => store.change((k) => ({ ...k!, small: [...k!.small, { at, since: 1 }] }));
  await choose(SMALL);
  events.storage!();
  await soon(() => expect(k.view().small).toHaveLength(1));
  await choose("0x00000000000000000000000000000000000b0b03");
  page.visibilityState = "hidden";
  events.visibilitychange!();
  page.visibilityState = "visible";
  events.visibilitychange!();
  await soon(() => expect(k.view().small).toHaveLength(2));

  // What goes wrong is told in words, as from any other thread.
  await soon(() => expect(k.view().trouble).toMatch(/did not answer/));
  expect(asked).toHaveBeenCalled();
  await k.stop();
}, 30_000);
