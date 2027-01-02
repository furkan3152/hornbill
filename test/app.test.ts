/** The front page's own steps, without a browser: what opens when somebody presses its big button. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { STORAGE_KEY } from "../src/core/config.ts";
import { App } from "../src/ui/App.tsx";
import type { Front } from "../src/ui/Front.tsx";

let front: Parameters<typeof Front>[0];
let opened: string[];
let told: string | null;
vi.mock("../src/ui/Front.tsx", () => ({ Front: (p: typeof front) => ((front = p), null) }));
vi.mock("../src/threads/desk.ts", () => {
  const keeper = (name: string) => async () => (opened.push(name), { make: async () => "", keep: async () => true, use: async () => true, view: () => ({ address: null }) });
  return { openKeeper: keeper("the wallet"), newPractice: keeper("the practice run"), player: async () => {} };
});
vi.mock("../src/ui/bits.tsx", async (real) => ({
  ...(await real<object>()),
  useAction: () => ({ doing: null, wrong: null, hush: () => {}, run: (_: string, work: () => Promise<void>) => work().catch((e: Error) => void (told = e.message)) }),
}));

let kept: Map<string, string>;
beforeEach(() => {
  // Nothing that comes a moment later, for the keyboard, may outlive its test.
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  [opened, told, kept] = [[], null, new Map()];
  vi.stubGlobal("location", { hash: "#test" });
  vi.stubGlobal("document", { getElementById: () => null });
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null });
});
afterEach(() => (vi.useRealTimers(), vi.unstubAllGlobals()));

async function press(text: string) {
  renderToStaticMarkup(createElement(App));
  [front.way, ...front.more].find((w) => w.text === text)!.go();
  await vi.waitFor(() => expect(told ?? opened[0]).toBeTruthy());
}

it("opens a refill wallet, and the practice run", async () => {
  await press("Refill a wallet");
  expect([opened, told]).toEqual([["the wallet"], null]);
  await press("Try it with play money");
  expect([opened, told]).toEqual([["the wallet", "the practice run"], null]);
});

it("says before anybody pays in that this browser can make no proof, and lets whoever has a wallet here get to the 12 words", async () => {
  vi.stubGlobal("WebAssembly", undefined);
  await press("Refill a wallet");
  expect(opened).toEqual([]);
  expect(told).toBe("This browser has WebAssembly switched off, as some private or locked modes do. Without it no money can go into the pool or come out again. Nothing has moved. Switch it on, or open this page in another browser.");
  told = null;
  await press("Try it with play money");
  expect([opened, told]).toEqual([["the practice run"], null]);
  opened = [];
  kept.set(STORAGE_KEY, "{}");
  await press("My refill wallet");
  expect([opened, told]).toEqual([["the wallet"], null]);
});

it("has its final size in the first picture, and does not jump to it a moment later", async () => {
  const steps: string[] = [];
  vi.doMock("react-dom/client", () => ({ createRoot: () => ({ render: () => void steps.push("the page") }) }));
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  // A phone.
  for (const [k, v] of Object.entries({ innerWidth: 390, innerHeight: 844, devicePixelRatio: 3 })) vi.stubGlobal(k, v);
  vi.stubGlobal("document", { getElementById: () => ({}), documentElement: { style: { setProperty: (k: string, v: string) => void steps.push(`${k} ${v}`) } } });
  await import("../src/main.tsx");
  expect(steps).toEqual([`--p ${5 / 3}px`, "--w 390px", "the page"]);
});
