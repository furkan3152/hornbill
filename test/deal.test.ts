/** The card that every money screen shows: savings on top, the pool in the middle, the pocket below. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PLAY } from "../src/core/config.ts";
import { EMPTY } from "../src/core/keeper.ts";
import { Crowd, Deal } from "../src/ui/Deal.tsx";
import { Front } from "../src/ui/Front.tsx";
import { Fill } from "../src/ui/steps.tsx";

const draw = (el: unknown) => renderToStaticMarkup(el as never);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

describe("the card", () => {
  it("has the three places in the order in which the money goes", () => {
    const t = text(draw(createElement(Deal, { savings: { sum: "500" }, pool: { sum: "0" }, pocket: { sum: "0" } })));
    expect(t.indexOf("Savings")).toBeLessThan(t.indexOf("Pool"));
    expect(t.indexOf("Pool")).toBeLessThan(t.indexOf("Pocket"));
  });
  it("leaves out the pool where the money goes straight", () => {
    const html = draw(createElement(Deal, { savings: { sum: "5,000", eye: "open" }, pocket: { sum: "20" } }));
    expect(text(html)).not.toContain("Pool");
    expect(html).toContain("They can see this");
  });
  it("marks the one way that the money takes next", () => {
    const html = draw(createElement(Deal, { savings: {}, pool: {}, pocket: {}, first: "done", second: "next" }));
    expect(html.match(/class="gap next"/g)).toHaveLength(1);
    expect(html.match(/class="gap done"/g)).toHaveLength(1);
  });
});

describe("the crowd", () => {
  const coats = (n: number, need = 3) => draw(createElement(Crowd, { n, need }));
  const on = (html: string) => (html.match(/class="on"/g) ?? []).length;
  it("shows a coat for each, and empty places up to the number it takes", () => {
    expect([on(coats(0)), on(coats(2)), on(coats(6)), on(coats(40))]).toEqual([0, 2, 6, 8]);
    expect(coats(2).match(/<i/g)).toHaveLength(3);
    expect(coats(2)).toContain("few");
    expect(coats(3)).not.toContain("few");
  });
});

it("the front page shows the same card the usual way and with Overcoat, and hides the savings only in the second", () => {
  const page = (tale: "usual" | "covered") => draw(createElement(Front, { tale, onTale: () => {}, onTouch: () => {}, people: 53, way: { text: "Start", icon: "pocket", go: () => {} }, more: [], doing: null, wrong: null, onSee: () => {} }));
  const shown = (html: string) => text(html.split('<div class="').find((d) => d.startsWith('on"'))!);
  expect(shown(page("usual"))).toContain("5,000");
  expect(shown(page("usual"))).not.toContain("Pool");
  expect(shown(page("covered"))).not.toContain("5,000");
  expect(shown(page("covered"))).toContain("53 wallets");
});

describe("putting money in where it is not real", () => {
  const empty = { ready: [], waiting: [], refused: [] };
  const fill = (usdt: number, more: object = {}) => {
    const v = { ...EMPTY, address: PLAY.refill, small: [{ at: PLAY.small, since: 1 }], loose: { usdt: BigInt(usdt) * 10n ** 18n, bnb: usdt ? 10n ** 15n : 0n, shares: 0n }, pool: empty, payments: [], rate: 10n ** 18n };
    return draw(createElement(Fill as never, { keeper: {}, v, play: {}, fresh: "", onDone() {}, onOut() {}, onWords() {}, onSmall() {}, onClose() {}, ...more }));
  };
  it("is one press from the first moment: no address, no code, no tick", () => {
    const html = fill(0);
    expect(text(html)).toContain("Put 500 USDT in");
    expect(html.match(/class="patch red"/g)).toHaveLength(1);
    for (const no of ["checkbox", "Copy the address", "0.001 BNB"]) expect(html).not.toContain(no);
  });
  it("goes on with what has arrived already, and shows the way back for it", () => {
    expect(text(fill(430))).toContain("Put 430 USDT in");
    expect(text(fill(430))).toContain("Send it back");
    expect(text(fill(0))).not.toContain("Send it back");
  });
});
