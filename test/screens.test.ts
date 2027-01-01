/** What the pages say when they first appear, drawn without a browser. */
import { type ComponentProps, type FunctionComponent, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Address, Hex } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PLAY } from "../src/core/config.ts";
import { EMPTY, type View } from "../src/core/keeper.ts";
import { NoFee } from "../src/core/tx.ts";
import { readable } from "../src/readable.ts";
import { Front } from "../src/ui/Front.tsx";
import { Home } from "../src/ui/Home.tsx";
import { Journey } from "../src/ui/Journey.tsx";
import { Out } from "../src/ui/Out.tsx";
import { isTest, keys, whole } from "../src/ui/bits.tsx";
import { Closed, Fill, Small, Words, Working, oddSum } from "../src/ui/steps.tsx";

const e = (n: number) => BigInt(Math.round(n * 1e6)) * 10n ** 12n;
const SMALL: Address = "0x2222222222222222222222222222222222222222";
const HOME: Address = "0x5555555555555555555555555555555555555555";
const HASH = `0x${"ab".repeat(32)}` as Hex;
const fresh = "legal winner thank year wave sausage worth useful legal winner thank yellow";
const note = (usdt: number) => ({ commitment: HASH, label: HASH, shares: e(usdt), time: 9, since: 9 });
const paid = (to: Address | null, usdt = 20) => ({ to, time: 10, usdt: e(usdt), shares: e(usdt), hash: HASH }) as unknown as NonNullable<View["payments"]>[number];
/** 500 USDT in the pool, no payment yet. */
const view = (p: Partial<View> = {}): View => ({ ...EMPTY, address: PLAY.refill, small: [{ at: SMALL, since: 1 }], loose: { usdt: 0n, bnb: e(0.00093), shares: 0n }, pool: { ready: [note(500)], waiting: [], refused: [] }, payments: [], rate: e(1), ...p });
const nothing = () => {};

/** The page as somebody reads it, and as it is written. */
function show<C extends FunctionComponent<any>>(page: C, props: Partial<ComponentProps<C>> & { v: View }) {
  const html = renderToStaticMarkup(createElement(page as FunctionComponent<any>, { keeper: {}, fresh, onClose: nothing, onDone: nothing, onOut: nothing, onWords: nothing, onTied: nothing, onForgot: nothing, ...props }));
  return { html, text: html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ") };
}
afterEach(() => void vi.unstubAllGlobals());

describe("the 12 words", () => {
  const none = { address: null, small: [], loose: null, pool: null, payments: null };
  it("are new ones when this browser has kept nothing", () => {
    const { text } = show(Words, { v: view(none) });
    expect(text).toContain("These twelve words are its key.");
    for (const w of fresh.split(" ")) expect(text).toContain(w);
  });
  it.each([["has gone while it was open", { gone: true, v: view(none) }, "no longer keeps your refill wallet"], ["can no longer be read", { v: view({ ...none, damaged: true }) }, "can no longer be read"]])("are asked for, and no new ones shown, when what was kept %s", (_, props, why) => {
    const { text, html } = show(Words, props as { v: View });
    expect(text).toContain("Open your refill wallet");
    expect(text).toContain(why);
    expect(text).not.toContain("winner");
    // Nor one press away.
    expect(html).not.toContain(">Back<");
  });
});

describe("whoever comes back on another device", () => {
  const none = { address: null, small: [], loose: null, pool: null, payments: null };
  it("reads on the paper where the page is", () => {
    vi.stubGlobal("location", { hash: "", host: "example.org" });
    expect(show(Words, { v: view(none) }).text).toContain("Write them on paper, and “example.org” beside them.");
  });
  it("gets to the field for the 12 words at once, and past no new ones", () => {
    const { text, html } = show(Words, { v: view(none), old: true });
    expect(text).toContain("Open your refill wallet");
    expect(text).not.toContain("winner");
    expect(html).toContain(">Back<");
    expect(text).not.toContain("no longer");
  });
  const trip = (v: View) => show(Journey as FunctionComponent<any>, { v, keeper: { watch: () => nothing, view: () => v }, onScene: nothing } as never).text;
  it("sees the sum that was found, or that it is still being read, before the page asks for a small wallet", () => {
    const found = view({ small: [], payments: [], loose: { usdt: e(3), bnb: e(0.00093), shares: 0n } });
    expect(trip(found)).toContain("503.00 USDT of yours are here.");
    expect(trip(view({ small: [], pool: null, payments: null }))).toContain("Reading what is in it");
    expect(trip(view({ small: [], pool: null, payments: null, trouble: "BNB Chain did not answer. Try again in a minute." }))).toContain("Take money out");
    // Another look cannot switch it on.
    const stuck = view({ small: [], pool: null, payments: null, trouble: readable(new Error("WebAssembly is not defined")) });
    expect(trip(stuck)).toContain("looks again by itself");
    vi.stubGlobal("WebAssembly", undefined);
    const off = trip({ ...stuck, trouble: readable(new Error("WebAssembly is not defined")) });
    vi.unstubAllGlobals();
    expect(off).toContain("Open this page in another browser with your 12 words");
    expect(off).toContain("Take money out");
    expect(off).not.toContain("looks again");
    // Only the BNB for the fees is no sum to speak of.
    expect(trip(view({ small: [], payments: [], pool: { ready: [], waiting: [], refused: [] } }))).not.toContain("of yours are here");
  });
});

describe("paying in", () => {
  it("names a sum that is not round, and another one to everybody: a round one is rare in the pool", () => {
    const l = Array.from({ length: 200 }, oddSum);
    for (const s of l) {
      expect(s).toMatch(/^\d{3}\.\d{2}$/);
      expect(Number(s)).toBeGreaterThan(400);
      expect(Number(s)).toBeLessThan(990);
      // No whole number, and no ten cents.
      expect(s.at(-1)).not.toBe("0");
    }
    expect(new Set(l).size).toBeGreaterThan(150);
    // From the whole width: few wallets in the pool have put in 440 to 560, so that would be a mark of its own.
    for (const [from, to] of [[400, 500], [500, 600], [600, 700], [700, 800], [800, 900], [900, 990]] as const) expect(l.some((s) => Number(s) >= from && Number(s) < to), `${from}`).toBe(true);
    const { text } = show(Fill, { v: at(0, 0) });
    expect(text).toMatch(/For refills of 20 send 400 to 1,000, like \d{3}\.\d{2}: a round sum stands out\./);
  });
  it("tells whoever cannot see the page that the first of the two has arrived", () => expect(show(Fill, { v: at(50, 0) }).html).toMatch(/<ul class="arrive" aria-live="polite">/));
  it("tells them each step of the way in", () => {
    const step = (s: string) => show(Working, { v: view({ ...empty, job: { what: "start", step: s } as never }) }).html;
    for (const s of ["register", "proof", "allow", "deposit"]) expect(step(s).match(/aria-current="step"/g)).toHaveLength(2);
    expect(step("proof")).toMatch(/aria-current="step" class="now"/);
  });
  const empty = { pool: { ready: [], waiting: [], refused: [] } };
  const at = (usdt: number, bnb: number) => view({ ...empty, loose: { usdt: e(usdt), bnb: e(bnb), shares: 0n } });
  it("says before the address that this is a test with real money, until everybody may do it", () => {
    for (const hash of ["", "#test"]) {
      vi.stubGlobal("location", { hash });
      expect(isTest()).toBe(true);
      const { text } = show(Fill, { v: at(0, 0) });
      expect(text.indexOf("This is a test with real money")).toBeGreaterThan(0);
      expect(text.indexOf("This is a test with real money")).toBeLessThan(text.indexOf("0x1111"));
      expect(text).toContain("Send only what you can afford to lose");
      expect(show(Fill, { v: at(0, 0), play: {} as never }).text).not.toContain("real money");
    }
  });
  it("says first that everything can be lost, for the rest may lie below the edge", () => {
    expect(show(Fill, { v: at(500, 0.001) }).text).toContain("I know that I could lose everything I put in:");
  });
  it("asks for that, and offers to go on, only once both have arrived", () => {
    for (const [usdt, bnb] of [[0, 0.001], [5, 0.001], [500, 0]] as const) {
      const { text } = show(Fill, { v: at(usdt, bnb) });
      expect(text).toContain("Send it back");
      for (const no of ["I know that I could lose", "into the pool"]) expect(text, `${usdt} ${bnb}`).not.toContain(no);
    }
  });
  it("does not take the dust of an earlier fee for the BNB that has to come", () => {
    const { text, html } = show(Fill, { v: view({ loose: { usdt: e(500), bnb: 7_463_050_000_000n, shares: 0n }, pool: { ready: [], waiting: [], refused: [] } }) });
    expect(text).toContain("0.001 BNB for fees not here yet");
    expect(text).toContain("Copy the address");
    expect(text).not.toContain("Put 500 USDT into the pool");
    expect(html.match(/class="yes"/g)).toHaveLength(1);
  });
  it("has a way back in the practice run too, once the money has been in the pool", () => {
    const play = {} as never;
    expect(show(Fill, { v: at(500, 0.001), play }).text).not.toContain("Send it back");
    expect(show(Fill, { v: at(500, 0.00093), play }).text).toContain("Send it back");
    expect(show(Fill, { v: at(500, 0.001) }).text).toContain("Send it back");
  });
  it("says what has just come home", () => {
    const returned = "500.00 USDT are back in your savings.";
    expect(show(Fill, { v: at(0, 0), returned }).text).toContain(returned);
  });
});

describe("paying in more", () => {
  const more = (inside: number, usdt: number, p: Partial<View> = {}) => show(Fill, { v: view({ pool: { ready: [note(inside)], waiting: [], refused: [] }, loose: { usdt: e(usdt), bnb: e(0.001), shares: 0n }, payments: [paid(SMALL)], ...p }) }).text;
  it("names what fits next to the money that is in already", () => {
    const text = more(604, 800);
    expect(text).toContain("12 to 396 USDT");
    expect(text).toContain("Put 396 USDT into the pool");
    expect(text).not.toContain("400 to 1,000");
    expect(more(604, 200)).toContain("Put 200 USDT into the pool");
  });
  const GO = "Take your refill first: when new money goes in, the next one has to wait some days again.";
  const counts = (place: number) => Object.fromEntries([5, 10, 20, 50, 100].map((r) => [r, { place, others: 20, enough: null, lasts: 1 }])) as unknown as View["counts"];
  it("says that it makes the first refill wait again, to whoever could take that one now", () => {
    const small = [{ at: SMALL, since: 1, day: 5 }];
    expect(more(300, 100, { payments: [], small, counts: counts(8) })).toContain(GO);
    expect(more(300, 100, { payments: [], small, counts: counts(2) })).not.toContain(GO);
    // The day that was drawn has not come.
    expect(more(300, 100, { payments: [], small: [{ ...small[0]!, day: Date.now() / 1000 + 9e5 }], counts: counts(8) })).not.toContain(GO);
    // A small wallet that has had a refill waits no more.
    expect(more(300, 100, { payments: [paid(SMALL)], small, counts: counts(8) })).not.toContain(GO);
  });
});

describe("a page that is closed for new money", () => {
  const nothingIn = { loose: { usdt: 0n, bnb: 0n, shares: 0n }, pool: { ready: [], waiting: [], refused: [] }, payments: [] };
  const trip = (v: View, more = {}) => show(Journey as FunctionComponent<any>, { v, keeper: { watch: () => nothing, view: () => v }, onScene: nothing, ...more } as never).text;
  const CLOSED = "It takes no new money yet";
  it("takes none from whoever types the words of an empty wallet", () => {
    for (const small of [[], [{ at: SMALL, since: 1 }]]) {
      const text = trip(view({ ...nothingIn, small }));
      expect(text).toContain("Nothing here or in the pool.");
      expect(text).toContain(CLOSED);
      for (const no of ["Pay in from your savings", "Copy the address", "Address of the small wallet"]) expect(text).not.toContain(no);
    }
  });
  it("takes the dust that a last fee leaves behind for nothing, and says only what went home when that has just happened", () => {
    expect(trip(view({ ...nothingIn, loose: { usdt: 0n, bnb: 7_463_050_000_000n, shares: 0n } }))).toContain("Nothing here or in the pool.");
    expect(show(Closed, { v: view(nothingIn), returned: "480.00 USDT are back in your savings." }).text).toMatch(/480.00 USDT are back in your savings\. (?!Nothing here)/);
  });
  it("leads home whatever lies in a wallet that has nothing in the pool, for the words may be those of somebody's savings", () => {
    const lies = { usdt: e(812.4), bnb: e(0.05), shares: 0n };
    for (const small of [[], [{ at: SMALL, since: 1 }]]) {
      const text = trip(view({ ...nothingIn, small, loose: lies }));
      expect(text).toContain("812.40 USDT and 0.05000 BNB lie in this wallet, and nothing of it is in the pool.");
      expect(text).toContain(`If Overcoat did not make these words, forget them here.`);
      expect(text).toContain(CLOSED);
      expect(text).toContain("Send it back");
      for (const no of ["into the pool", "Pay in from your savings", "Address of the small wallet", "of yours are here"]) expect(text).not.toContain(no);
    }
    expect(trip(view({ ...nothingIn, loose: { usdt: 0n, bnb: e(0.05), shares: 0n } }))).toContain("0.05000 BNB lie in this wallet");
    // The page behind stays the same while it goes home.
    expect(trip(view({ ...nothingIn, small: [], loose: lies, step: { hash: HASH, count: 1, commitment: HASH, at: 1 }, job: { what: "back", step: "send" } } as never))).toContain(CLOSED);
    // Whoever has just taken it out knows whose words these are.
    expect(show(Closed, { v: view({ ...nothingIn, loose: lies }), taken: true }).text).toContain("One step is left: send it home.");
  });
  it("still opens one that has something in the pool, has paid, or is about to", () => {
    const sent = { hash: HASH, count: 1, commitment: HASH, at: 1 } as const;
    for (const p of [{ pool: view().pool }, { payments: [paid(SMALL)] }, { payments: null }, { sent }, { step: sent }]) expect(trip(view({ ...nothingIn, ...p })), JSON.stringify(Object.keys(p))).not.toContain(CLOSED);
  });
  it("opens for us with #test, and the practice run is always open", () => {
    expect(trip(view(nothingIn), { play: {} })).not.toContain(CLOSED);
    vi.stubGlobal("location", { hash: "#test", host: "example.org" });
    expect(trip(view(nothingIn))).toContain("Pay in from your savings");
  });
});

it("shows where the BNB has to go when a step was missing some, also in a wallet that is not sealed", () => {
  const trouble = new NoFee().message;
  for (const sealed of [true, false]) {
    const p = { trouble, by: "command" as const, sealed, small: [{ at: SMALL, since: 1, day: 5 }] };
    for (const text of [show(Home as FunctionComponent<any>, { v: view(p), size: 20 } as never).text, show(Out, { v: view(p), first: "public" }).text]) expect(text.replace(/ /g, "")).toContain(`${PLAY.refill}Copytheaddress`);
    expect(show(Home as FunctionComponent<any>, { v: view({ ...p, trouble: "The relayer made no offer." }), size: 20 } as never).text).not.toContain("Copy the address");
  }
});

describe("a small wallet on another device", () => {
  const none = { small: [], loose: { usdt: 0n, bnb: e(0.0009), shares: 0n } };
  it("is not taken for the address that got money home", () => {
    const text = show(Small, { v: view({ ...none, payments: [paid(SMALL, 20), paid(HOME, 70)] }) }).text;
    expect(text).toContain("0x2222…2222");
    expect(text).not.toContain("0x5555…5555");
    expect(text).toContain("Only if it is your small wallet:");
    expect(show(Small, { v: view({ ...none, payments: [paid(HOME, 70)] }) }).text).not.toContain("Take that one again");
  });
});

it("says of the count what it counts: how many would be suspected before this person", () => {
  const counts = (place: number) => Object.fromEntries([5, 10, 20, 50, 100].map((r) => [r, { place, others: 20, enough: null, lasts: 1 }])) as unknown as View["counts"];
  const home = (place: number) => show(Home as FunctionComponent<any>, { v: view({ counts: counts(place), small: [{ at: SMALL, since: 1, day: 5 }] }), size: 20 } as never).text;
  expect(home(1)).toContain("0 others look more likely than you to have sent this refill. You would stand out. It takes at least 3.");
  expect(home(7)).toContain("6 others look more likely than you to have sent this refill. You blend in at a glance");
});

describe("after 12 words that somebody typed", () => {
  const nothingIn = { small: [], loose: { usdt: 0n, bnb: 0n, shares: 0n }, pool: { ready: [], waiting: [], refused: [] } };
  const said = "Compare your 12 words with your paper.";
  it("an empty wallet is named, for two words that changed places can open another one", () => {
    // This is the first page after them, because a browser that gets other words forgets the small wallet.
    expect(show(Small, { v: view(nothingIn), typed: true }).text).toContain(said);
    expect(show(Small, { v: view(nothingIn) }).text).not.toContain(said);
  });
  it("are asked for as the ones that Overcoat made, never as those of any wallet", () => {
    const { text } = show(Words, { v: view({ address: null, small: [], loose: null, pool: null, payments: null }), old: true });
    expect(text).toContain("The 12 words that Overcoat made, in their order");
    expect(text).toContain("Never type the words of your wallet app or of any other wallet, here or on any page.");
  });
  it("and one that something is in, or was, is not", () => {
    for (const p of [{ loose: { usdt: e(5), bnb: 0n, shares: 0n } }, { loose: { usdt: 0n, bnb: e(0.001), shares: 0n } }, { pool: view().pool }, { payments: [paid(SMALL)] }, { payments: null }, { pool: null }]) expect(show(Small, { v: view({ ...nothingIn, ...p }), typed: true }).text).not.toContain(said);
  });
});

it("names no sum in the pool when nobody could count it", () => {
  const pool = { ready: [], waiting: [], refused: [] };
  const home = (p: Partial<View>) => show(Home as FunctionComponent<any>, { v: view(p), size: 20 } as never).text;
  expect(home({ pool, payments: null, unread: true })).toContain("In the pool not known");
  expect(home({ pool, payments: [paid(SMALL)] })).toContain("In the pool 0.00 USDT");
  // What the list does show is there.
  expect(home({ payments: null, unread: true })).toContain("In the pool 500.00 USDT");
});

describe("taking money out", () => {
  it("stays open in public when the pool looks empty and nobody could check that", () => {
    const empty = { pool: { ready: [], waiting: [], refused: [] }, loose: { usdt: 0n, bnb: e(0.001), shares: 0n } };
    const { text } = show(Out, { v: view({ ...empty, payments: null, unread: true }) });
    expect(text).toContain("Take it out in public");
    expect(text).toContain("the pool’s whole past is read from BNB Chain");
    expect(show(Out, { v: view({ ...empty, payments: null, unread: true }), first: "words" }).text).toContain("What is still in the pool could not be read.");
    expect(show(Out, { v: view({ ...empty, payments: [paid(SMALL)] }), first: "public" }).text).toContain("Nothing of yours is in the pool.");
  });
  const none = { pool: { ready: [], waiting: [], refused: [] }, payments: [paid(SMALL)] };
  const loose = (usdt: number, bnb: number) => ({ usdt: e(usdt), bnb: e(bnb), shares: 0n });
  it("in private names the real reason when nothing can come out", () => {
    const why = (p: Partial<NonNullable<View["pool"]>>) => show(Out, { v: view({ pool: { ...none.pool, ...p } }), first: "private" }).text;
    expect(why({ refused: [note(500)] })).toContain("0xbow refused your money, so it can come out only in public.");
    expect(why({ waiting: [{ ...note(500), asks: true as const }] })).toContain("0xbow wants to know more about your money. Until it has approved it, it can come out only in public.");
    expect(why({ waiting: [note(500), { ...note(500), asks: true as const }] })).toContain("0xbow is still checking your money.");
    expect(why({ ready: [note(1.5)] })).toContain("There is not enough in the pool for a payment in private.");
  });
  it("names what still lies there before the words are forgotten", () => {
    const words = (p: Partial<View>) => show(Out, { v: view({ ...none, ...p }), first: "words" }).text;
    expect(words({ loose: loose(0, 0.0009) })).toContain("Still inside: 0.00090 BNB. Only these words bring it back.");
    expect(words({ loose: loose(5, 0.0009) })).toContain("Still inside: 5.00 USDT and 0.00090 BNB. Only");
    expect(words({ loose: loose(0, 0), sent: { hash: HASH, count: 1, commitment: HASH, at: 1 } })).toContain("Something is still on its way.");
    // What the last fee leaves is worth less than sending it.
    for (const bnb of [0, 0.000009]) expect(words({ loose: loose(0, bnb) })).toContain("Nothing is inside now.");
  });
  it("offers nothing to send back when only the dust of the last fee is left", () => {
    const back = (bnb: number) => show(Out, { v: view({ ...none, loose: loose(0, bnb) }), first: "back" }).text;
    expect(back(0.000009)).toContain("Nothing lies in the refill wallet itself.");
    expect(back(0.000009)).not.toContain("Send back the rest");
    expect(back(0.0009)).toContain("Send back the rest");
  });
  it("never reads another sum out of the field than the one that was typed", () => {
    expect([whole("12"), whole(" 70 ")]).toEqual([12, 70]);
    for (const typed of ["12.5", "12,5", "1e2", "", "-3", "0x10", "1 0"]) expect(whole(typed), typed).toBeNaN();
  });
  const sum = (v: View) => /value="(\d+)" ?[^>]*inputMode|inputMode="numeric" value="(\d+)"/i.exec(show(Out, { v, first: "private" }).html)?.slice(1).find(Boolean);
  it("in private says what is easy to match, and never fills in nearly all", () => {
    expect(show(Out, { v: view(), first: "private" }).text).toContain("is easy to match to you. So is your refill then.");
    expect(sum(view())).toBe("20");
    // An equal sum would tie the new address to the small wallet.
    expect(sum(view({ payments: [paid(SMALL)] }))).toBe("10");
    expect(sum(view({ pool: { ready: [note(4.5)], waiting: [], refused: [] } }))).toBe("3");
  });
  it("fills in the one that has not shown up as it was", () => {
    expect(sum(view({ open: { to: HOME, usdt: String(e(70)), shares: "1", input: HASH, home: true, at: 5, outputs: [HASH] } }))).toBe("70");
  });

  const notice = (payments: View["payments"]) => /What it shows: .*? I have read/.exec(show(Out, { v: view({ payments }), first: "public" }).text)![0];
  it("says of one that BNB Chain has turned down that it failed, not that it has not shown up", () => {
    const open = { to: HOME, usdt: String(e(70)), shares: String(e(70)), input: HASH, at: 9, outputs: [HASH], home: true };
    expect(show(Out, { v: view({ open } as never), first: "private" }).text).toContain("Your last payment has not shown up. This one takes its place");
    expect(show(Out, { v: view({ open: { ...open, failed: true } } as never), first: "private" }).text).toContain("Your last payment failed. This one takes its place");
  });
  it("says where the money is, and how it gets out, to whoever looks for it in the refill wallet", () => {
    const back = (p: Partial<View> = {}) => show(Out, { v: view(p), first: "back" }).text;
    expect(back()).toContain("Your 500.00 USDT are in the pool. Take them out in private, or in public, first. Nothing lies in the refill wallet itself but 0.00093 BNB for its fees. Those go back last.");
    expect(back({ pool: { ready: [], waiting: [], refused: [] }, loose: { usdt: 0n, bnb: 0n, shares: 0n } })).toContain("Nothing lies in the refill wallet itself.");
  });
  it("in public names whoever the last payments went to", () => {
    expect(notice([])).not.toContain("paid");
    expect(notice([paid(SMALL)])).toContain("the one that paid your small wallet. That");
    // A payment home is one too. Which of the two an unknown address is, nobody here can say.
    for (const l of [[paid(HOME, 498)], [paid(SMALL), paid(HOME, 70)], [paid(null)]]) expect(notice(l)).toContain("the one that paid your small wallet, or the address that got your money in private. That");
    expect(notice(null)).toContain("if it has paid your small wallet, that it was the one that paid it. That");
  });
  it("in public ties together what the deposits have paid, because each names its last payment", () => {
    const rest = { ...note(30), time: 20 };
    const other: Address = "0x3333333333333333333333333333333333333333";
    const says = (ready: NonNullable<View["pool"]>["ready"], payments: View["payments"]) => /What it shows: .*? I have read/.exec(show(Out, { v: view({ small: [SMALL, other].map((at) => ({ at, since: 1 })), pool: { ready, waiting: [], refused: [] }, payments }), first: "public" }).text)![0];
    const TIED = "Each deposit names the last wallet it paid, so these get tied to each other. That can never be taken back.";
    expect(says([rest, rest, note(50)], [paid(SMALL), paid(other)])).toContain(`the one that paid your small wallets. ${TIED}`);
    expect(says([rest, rest], [paid(SMALL), paid(HOME, 30)])).toContain(`the one that paid your small wallets, or the addresses that got your money in private. ${TIED}`);
    expect(says([rest, rest], null)).toContain(TIED);
    // One deposit has paid, or all of them the same wallet.
    for (const [ready, l] of [[[rest, note(50)], [paid(SMALL), paid(other)]], [[rest, rest], [paid(SMALL), paid(SMALL)]]] as const) expect(says([...ready], [...l])).not.toContain("tied");
  });
});

describe("the keyboard", () => {
  const press = (key: string, o: { target?: string; sheet?: boolean } = {}) => {
    vi.stubGlobal("document", { querySelector: (q: string) => (q === "dialog[open]" && o.sheet ? {} : null) });
    const [close, other] = [vi.fn(), vi.fn()];
    keys(close, other)({ key, target: { closest: (q: string) => (q.split(/, ?/).includes(o.target ?? "body") ? {} : null) } } as never);
    return [close.mock.calls.length, other.mock.calls.length];
  };
  it("closes a page and leafs through it, wherever the focus is", () => {
    expect([press("Escape"), press("ArrowRight"), press("Escape", { target: "textarea" })]).toEqual([[1, 0], [0, 1], [1, 0]]);
  });
  it("belongs to whatever lies in front, and to the text that somebody types", () => {
    expect([press("Escape", { sheet: true }), press("ArrowLeft", { sheet: true }), press("ArrowLeft", { target: "input" }), press("ArrowLeft", { target: "textarea" })]).toEqual([[0, 0], [0, 0], [0, 0], [0, 0]]);
  });
});
