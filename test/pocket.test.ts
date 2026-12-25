import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Address } from "viem";
import { USDT } from "../src/core/config.ts";
import { type Partners, readAddress, readPocket } from "../src/core/pocket.ts";
import { readable } from "../src/readable.ts";

const MAIN: Address = "0x00000000000000000000000000000000000A11cE";
const SECOND: Address = "0x0000000000000000000000000000000000000A02";
const POCKET: Address = "0x00000000000000000000000000000000000B0B02";
const SHOP: Address = "0x0000000000000000000000000000000000005B0b";
const client = (bnb: bigint, code?: string) => ({ getBalance: async () => bnb, getCode: async () => code }) as never;
const says = (p: Partners) => async () => p;

describe("an address as wallets hand it out", () => {
  const MINE: Address = "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359";
  const [low, HIGH] = [MINE.slice(2).toLowerCase(), MINE.slice(2).toUpperCase()];
  it.each([
    ["as it is", MINE],
    ["in small letters", `0x${low}`],
    ["in capital letters", `0x${HIGH}`],
    ["all in capital letters, as in some camera codes", `ETHEREUM:0X${HIGH}`],
    ["with spaces and a line break around it", ` \u00a0${MINE}\n`],
    ["with a line break in it, which the field turns into a space", `${MINE.slice(0, 20)} ${MINE.slice(20)}`],
    ["with signs around it that nobody sees", `\ufeff\u2068\u200e${MINE}\u200b\u2069`],
    ["in a camera code", `ethereum:${MINE}`],
    ["in a camera code that asks for a payment", `ethereum:pay-${MINE}`],
    ["in a camera code that names BNB Chain", `ethereum:${MINE}@56`],
    ["in a camera code that names BNB Chain as MetaMask does", `ethereum:${MINE}@0x38`],
    ["behind the short name of BNB Chain, as Safe does it", `bnb:${MINE}`],
    ["behind the other short name of BNB Chain", `bsc:${MINE}`],
    ["behind the number of BNB Chain", `eip155:56:${MINE}`],
  ])("is read %s", (_, text) => expect(readAddress(text)).toBe(MINE));

  const NONE = "This is not an address. Copy it again from your wallet app.";
  const ELSEWHERE = "This address is for another network. Copy the one for BNB Chain from your wallet app.";
  it.each([
    ["with a letter in the wrong case", MINE.replace("fB", "FB"), NONE],
    ["with such a letter in a link", `ethereum:${MINE.replace("fB", "FB")}@56`, NONE],
    ["with a digit too few", MINE.slice(0, -1), NONE],
    ["with a digit too many", `${MINE}0`, NONE],
    ["twice", `${MINE} ${MINE}`, NONE],
    ["without its beginning", MINE.slice(2), NONE],
    ["in a link to a page", `https://bscscan.com/address/${MINE}`, NONE],
    ["of a coin, in a link that sends that coin to somebody", `ethereum:${USDT}@56/transfer?address=${MINE}&uint256=1`, NONE],
    ["in a link that asks for an amount", `ethereum:${MINE}@56?value=1e18`, NONE],
    ["of nobody", "", NONE],
    ["in a link that names Ethereum", `ethereum:${MINE}@1`, ELSEWHERE],
    ["in a link that names another network as MetaMask does", `ethereum:${MINE}@0xa`, ELSEWHERE],
    ["with a network's number that only begins like ours", `ethereum:${MINE}@560`, ELSEWHERE],
    ["behind the short name of another network", `eth:${MINE}`, ELSEWHERE],
    ["behind the number of another network", `eip155:1:${MINE}`, ELSEWHERE],
    ["with two networks", `bnb:${MINE}@1`, ELSEWHERE],
  ])("is refused %s", (_, text, why) => {
    expect(() => readAddress(text)).toThrow(why);
    expect(readable(new Error(why))).toBe(why);
  });
});

describe("what a pasted address gives away", () => {
  it("is linked after one payment with any own wallet, however the address is written", async () => {
    for (const own of [[MAIN], [SECOND, MAIN]])
      expect(await readPocket(client(0n), POCKET, own, says({ with: [SHOP.toLowerCase(), MAIN.toLowerCase()], complete: true }))).toEqual({ link: "linked", by: MAIN, needsGas: true });
    // Also when the list was cut short: what is there is enough.
    expect((await readPocket(client(0n), POCKET, [MAIN], says({ with: [MAIN], complete: false }))).link).toBe("linked");
    expect((await readPocket(client(0n), MAIN, [MAIN], says({ with: [], complete: true }))).link).toBe("linked");
  });
  it("counts as apart or new only when the whole history was read", async () => {
    expect((await readPocket(client(0n), POCKET, [MAIN], says({ with: [SHOP], complete: true }))).link).toBe("apart");
    expect((await readPocket(client(0n), POCKET, [MAIN], says({ with: [], complete: true }))).link).toBe("new");
    // It has had more payments than the server reads. Asking again changes nothing.
    expect(await readPocket(client(0n), POCKET, [MAIN], says({ with: [SHOP], complete: false }))).toEqual({ link: "unknown", needsGas: true, never: "This wallet has had more payments than we can read, so we cannot tell whether it is tied to your other wallets. Take a new one." });
    expect((await readPocket(client(0n), POCKET, [MAIN], async () => Promise.reject(new Error("down")))).link).toBe("unknown");
  });
  it("asks for BNB only when there is too little to pay with", async () => {
    const ask = says({ with: [], complete: true });
    expect((await readPocket(client(3n * 10n ** 13n - 1n), POCKET, [MAIN], ask)).needsGas).toBe(true);
    expect((await readPocket(client(3n * 10n ** 13n), POCKET, [MAIN], ask)).needsGas).toBe(false);
  });
  it("is refused when a contract lives there, but not when a wallet borrows a contract's abilities", async () => {
    const ask = says({ with: [], complete: true });
    await expect(readPocket(client(0n, "0x6080"), POCKET, [MAIN], ask)).rejects.toThrow("There is a contract at this address");
    expect((await readPocket(client(0n, `0xef0100${"11".repeat(20)}`), POCKET, [MAIN], ask)).link).toBe("new");
  });
  it("never names the own wallets in the question", async () => {
    const sent: string[] = [];
    vi.stubGlobal("fetch", async (u: string, i: RequestInit) => (sent.push(`${u} ${i.body}`), Response.json({ with: [MAIN.toLowerCase()], complete: true })));
    expect((await readPocket(client(0n), POCKET, [MAIN])).link).toBe("linked");
    vi.unstubAllGlobals();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(POCKET);
    expect(sent[0]!.toLowerCase()).not.toContain(MAIN.slice(2).toLowerCase());
  });
  it("says why when trying again in a minute does not help, and only then: one's own server may have no key, and ours answers only so often a day", async () => {
    const NO_KEY = "This server has no node key, so it cannot look up who filled a wallet.";
    const TOMORROW = "Your network has asked BNB Chain too often today. Try again tomorrow.";
    for (const [status, error, never] of [[501, NO_KEY, NO_KEY], [429, TOMORROW, TOMORROW], [502, NO_KEY, undefined], [429, undefined, undefined]] as const) {
      vi.stubGlobal("fetch", async () => Response.json({ error }, { status }));
      expect(await readPocket(client(0n), POCKET, [MAIN])).toEqual({ link: "unknown", needsGas: true, ...(never && { never }) });
      // What is known without it still counts.
      expect((await readPocket(client(0n), MAIN, [MAIN])).link).toBe("linked");
    }
    vi.unstubAllGlobals();
  });
  it("does not wait for ever", async () => {
    let signal: AbortSignal | null | undefined;
    vi.stubGlobal("fetch", async (_: string, i: RequestInit) => ((signal = i.signal), Response.json({ with: [], complete: true })));
    await readPocket(client(0n), POCKET, [MAIN]);
    vi.unstubAllGlobals();
    expect(signal).toBeInstanceOf(AbortSignal);
  });
});

describe("the server's answer about one address", () => {
  let asked: { url: string; body: any }[] = [];
  let node: (body: any) => Response;
  const list = (...pairs: [string, string | null, object?][]) => ({ transfers: pairs.map(([from, to, more]) => ({ from, to, category: "erc20", hash: `0x${"ab".repeat(32)}`, metadata: { blockTimestamp: "2026-12-20T10:00:00.000Z" }, rawContract: { value: "0x1", address: USDT }, ...more })) });
  const coin = (value: bigint, address: string | null = USDT) => ({ rawContract: { value: `0x${value.toString(16)}`, address }, ...(address === null && { category: "external" }) });
  const both = (a: object, b: object = list()) => () => Response.json([{ jsonrpc: "2.0", id: 0, result: a }, { jsonrpc: "2.0", id: 1, result: b }, { jsonrpc: "2.0", id: 2, result: "0x38" }]);
  const load = async () => (await import("../server/links.ts")).POST;
  const ask = async (of: unknown, ip = "1.2.3.4") => (await load())(new Request("http://x/", { method: "POST", headers: { "x-client-ip": ip }, body: JSON.stringify({ of }) }));
  beforeEach(() => {
    asked = [];
    vi.resetModules();
    vi.stubEnv("BSC_RPC_URL", "https://node.example/v2/secret-node-key");
    vi.stubGlobal("fetch", async (url: string, i: RequestInit) => {
      const body = JSON.parse(String(i.body));
      asked.push({ url, body });
      return node(body);
    });
  });
  afterEach(() => (vi.unstubAllEnvs(), vi.unstubAllGlobals()));

  it("lists each partner once, for BNB and tokens, in both directions", async () => {
    node = both(list([MAIN, POCKET], [MAIN.toLowerCase(), POCKET]), list([POCKET, SHOP], [POCKET, null]));
    const r = await ask(POCKET);
    expect(await r.json()).toEqual({ with: [MAIN.toLowerCase(), SHOP.toLowerCase()], complete: true, last: [] });
    const p = asked[0]!.body.slice(0, 2).map((c: any) => c.params[0]);
    expect(p.map((x: any) => [x.toAddress, x.fromAddress])).toEqual([[POCKET, undefined], [undefined, POCKET]]);
    for (const x of p) expect(x).toMatchObject({ category: ["external", "internal", "erc20"], fromBlock: "0x0", excludeZeroValue: true, order: "desc", withMetadata: true });
  });
  it("names who filled it last, newest first, without the dust that strangers send", async () => {
    const E = 10n ** 18n;
    const [a, b] = [MAIN.toLowerCase(), SECOND.toLowerCase()];
    node = both(list([SHOP, POCKET, coin(5000n * E, SHOP)], [SHOP, POCKET, coin(E / 100n)], [MAIN, POCKET, coin(25n * E)], [MAIN, POCKET, coin(30n * E)], [SECOND, POCKET, coin(E / 100n, null)], [SHOP, POCKET, coin(E / 10_000n, null)]), list([POCKET, SHOP, coin(5n * E)]));
    const time = Date.parse("2026-12-20T10:00:00Z") / 1000;
    const hash = `0x${"ab".repeat(32)}`;
    expect((await (await ask(POCKET)).json()).last).toEqual([
      { from: a, coin: "USDT", value: String(25n * E), time, hash },
      { from: b, coin: "BNB", value: String(E / 100n), time, hash },
    ]);
    // A row it cannot read is left out of this list, but never out of the one that decides.
    node = both(list([MAIN, POCKET, { rawContract: null }], [SECOND, POCKET, { metadata: undefined, ...coin(E) }]));
    expect(await (await ask(POCKET)).json()).toEqual({ with: [a, b], complete: true, last: [] });
  });
  it("says when the list is not complete", async () => {
    node = both({ ...list([SHOP, POCKET]), pageKey: "more" });
    expect(await (await ask(POCKET)).json()).toEqual({ with: [SHOP.toLowerCase()], complete: false, last: [] });
  });
  it("fails instead of calling a wallet clean, and never shows the node's address", async () => {
    const bad: (() => Response)[] = [
      () => Response.json([{ id: 0, result: list() }, { id: 1, error: { message: "https://node.example/v2/secret-node-key" } }, { id: 2, result: "0x38" }]),
      () => Response.json([{ id: 0, result: list() }, { id: 1, result: list() }, { id: 2, error: { message: "https://node.example/v2/secret-node-key" } }]),
      () => Response.json([{ id: 0, result: list() }]),
      () => new Response("https://node.example/v2/secret-node-key", { status: 500 }),
      () => new Response("x".repeat(4_000_001)),
      () => { throw new Error("https://node.example/v2/secret-node-key"); },
    ];
    for (const b of bad) {
      node = b;
      const r = await ask(POCKET);
      expect(r.status).toBe(502);
      expect(await r.text()).not.toContain("secret");
    }
  });
  it("takes one address and nothing else, a limited number of times", async () => {
    node = both(list());
    for (const of of [undefined, "", "0x12", [POCKET], `${POCKET}0`]) expect((await ask(of)).status).toBe(400);
    expect(asked).toHaveLength(0);
    const f = await load();
    const one = () => f(new Request("http://x/", { method: "POST", headers: { "x-client-ip": "9.9.9.9" }, body: JSON.stringify({ of: POCKET }) }));
    for (let i = 0; i < 20; i++) expect((await one()).status).toBe(200);
    expect((await one()).status).toBe(429);
  });
  it("says plainly that this server has no node key, and what to set", async () => {
    vi.stubEnv("BSC_RPC_URL", "");
    const r = await ask(POCKET);
    expect([r.status, ((await r.json()) as { error: string }).error]).toEqual([501, "This server has no node key, so it cannot look up who filled a wallet. Whoever runs it has to set BSC_RPC_URL."]);
    expect(asked).toHaveLength(0);
  });
});
