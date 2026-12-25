/** Why a part of the page does not load, asked from our own server. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NEWER, OLD, PART, isOld, isPart, why } from "../src/parts.ts";

const RUNS = "https://page.test/assets/index-one.js";
const page = (script: string) => `<!doctype html><div id="root"><p>x</p></div><script type="module" src="${script}"></script>`;
const lost = new TypeError("Failed to fetch dynamically imported module: https://page.test/assets/Journey-one.js");
let answers: Record<string, () => Response>;
let asked: [string, RequestInit | undefined][];
beforeEach(() => {
  asked = [];
  answers = { "https://page.test": () => new Response(page("/assets/index-one.js")) };
  vi.stubGlobal("document", { querySelector: () => ({ src: RUNS }) });
  vi.stubGlobal("HTMLDialogElement", class { showModal() {} });
  vi.stubGlobal("fetch", async (url: string, i?: RequestInit) => {
    asked.push([url, i]);
    return (answers[url] ?? (() => new Response("nothing here", { status: 404 })))();
  });
});
afterEach(() => void vi.unstubAllGlobals());

it("takes no number that a server got wrong for a part that did not load", () => {
  for (const wrong of ["1e18", "null", "0x"]) {
    let e: unknown;
    try {
      BigInt(wrong);
    } catch (x) {
      e = x;
    }
    expect(isPart(e), wrong).toBe(false);
  }
  // The same in Firefox and Safari.
  for (const said of ["invalid BigInt syntax", "Failed to parse String to BigInt"]) expect(isPart(new SyntaxError(said))).toBe(false);
  expect(isPart(new SyntaxError("Unexpected end of input"))).toBe(true);
});
it("says so when the server has a newer page than the one that runs", async () => {
  answers["https://page.test"] = () => new Response(page("/assets/index-two.js"));
  expect(await why(lost)).toBe(NEWER);
  // A copy that the browser kept would name the old one.
  expect(asked[0]![1]).toMatchObject({ cache: "no-store" });
});
it("does not take the page of a hotel for a newer one", async () => {
  answers["https://page.test"] = () => new Response("<html><body><script src=login.js></script>Welcome</body></html>");
  expect(await why(lost)).toBe(PART);
});
it("passes on what the server says when it gives no more today", async () => {
  const text = "Your network has downloaded this page too often today. Try again tomorrow.";
  answers["https://page.test/assets/Journey-one.js"] = () => Response.json({ error: text }, { status: 429 });
  expect(await why(lost)).toBe(text);
  // A worker does not say which part it was. Then the script that runs is asked for.
  expect(await why(new Error(PART))).toBe(PART);
  answers[RUNS] = () => Response.json({ error: text }, { status: 429 });
  expect(await why(new Error(PART))).toBe(text);
});
it("does so too when it was refused a file that the part needs, which no browser names", async () => {
  const text = "Your network has downloaded this page too often today. Try again tomorrow.";
  answers["https://page.test/assets/Journey-one.js"] = () => new Response('import{a as b}from"./day-one.js";import"./index-one.js";import{c}from"./pool-one.js";const d=()=>import("./later-one.js");');
  for (const name of ["day", "index", "pool"]) answers[`https://page.test/assets/${name}-one.js`] = () => new Response("export {}");
  expect(await why(lost)).toBe(PART);
  // To ask costs nothing of what is left for today.
  expect(asked.filter(([url]) => /day|index-|pool|later/.test(url)).map(([url, i]) => [url.slice(25), i?.method])).toEqual([["day-one.js", "HEAD"], ["index-one.js", "HEAD"], ["pool-one.js", "HEAD"]]);
  answers["https://page.test/assets/pool-one.js"] = () => Response.json({ error: text }, { status: 429 });
  expect(await why(lost)).toBe(text);
});
it("keeps to its sentence when nobody answers, when the answer makes no sense, and when the part is there again", async () => {
  expect(await why(lost)).toBe(PART);
  answers["https://page.test/assets/Journey-one.js"] = () => new Response("<html>", { status: 502 });
  expect(await why(lost)).toBe(PART);
  answers["https://page.test/assets/Journey-one.js"] = () => new Response("export {}");
  expect(await why(lost)).toBe(PART);
  answers["https://page.test"] = () => { throw new TypeError("Failed to fetch"); };
  expect(await why(lost)).toBe(PART);
});
it("tells an old browser from a page that is out of date", async () => {
  expect(isOld()).toBe(false);
  expect(await why(new ReferenceError("Worker is not defined"))).toBe(OLD);
  vi.stubGlobal("AbortSignal", {});
  expect(isOld()).toBe(true);
  expect(await why(lost)).toBe(OLD);
  expect(asked).toEqual([]);
});
