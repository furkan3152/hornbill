/** The switch between the real chain and the test network: nothing of one side may ever reach the other. */
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { testNet } from "../server/test-net.ts";
import { PUBLIC_NODES, RELAYER_URL, STORAGE_KEY, TEST_KEY, isOpen, onTestNet } from "../src/core/config.ts";
import { shelf, testShelf } from "../src/shelf.ts";
import { places } from "../src/threads/real.ts";
import { sayNow } from "../src/ui/now.ts";
import { fakeStorage } from "./fixtures/storage.ts";

const HERE = "https://page.example";
const ID = "0123456789ab";
afterEach(() => void vi.unstubAllGlobals());

it.each([["", false], ["?testnet", true], ["?a=1&testnet", true], ["?testnet=1", true], ["?testnets", false], ["?x=testnet", false]])("reads the side from the page's address: %s", (search, yes) => {
  vi.stubGlobal("location", { search, hash: "", origin: HERE });
  expect(onTestNet()).toBe(yes);
  // Everybody may use test money, and nobody real money yet.
  expect(isOpen()).toBe(yes);
});

it("asks nobody but our own server on the test network, also for signed transactions and money that goes home", () => {
  const { ours, nodes, services, partners, receivers } = places(HERE, ID);
  for (const url of [ours, ...nodes, ...Object.values(services)]) expect(url.startsWith(`${HERE}/api/test/${ID}/`), url).toBe(true);
  expect([partners, receivers].every(Boolean)).toBe(true);
});
it("asks nothing of the test network with real money", () => {
  const real = places(HERE);
  expect(JSON.stringify(real)).not.toContain("/test/");
  expect(real).toMatchObject({ nodes: PUBLIC_NODES, services: { home: RELAYER_URL } });
  expect(real.partners).toBeUndefined();
});

it("looks up small wallets and payments on the same copy", async () => {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => (asked.push(url), Response.json({ with: [], complete: true, got: [null] })));
  const { partners, receivers } = places(HERE, ID);
  await partners!("0x00000000000000000000000000000000000b0b02");
  await receivers!([`0x${"ab".repeat(32)}`]);
  expect(asked).toEqual(["links", "payouts"].map((p) => `${HERE}/api/test/${ID}/${p}`));
});

it("keeps test wallets apart, drops those of an earlier copy and never touches the real one", () => {
  const box = fakeStorage();
  vi.stubGlobal("localStorage", box);
  shelf.swap(null, "real");
  testShelf("one").swap(null, "first");
  const next = testShelf("two");
  expect(box.getItem(`${TEST_KEY}one`)).toBeNull();
  expect(next.read()).toBeNull();
  next.swap(null, "second");
  next.swap("second", null);
  expect(box.getItem(STORAGE_KEY)).toBe("real");
});

const view = (more: object) => ({ most: 1000, address: "0x1", small: [{ at: "0x00000000000000000000000000000000000b0b02", since: 1 }], payments: [], rate: 10n ** 18n, loose: { usdt: 0n, bnb: 1n, shares: 0n }, pool: { ready: [], refused: [], waiting: [{ commitment: "0x1", label: "0x1", shares: 400n * 10n ** 18n, time: 1, since: Date.now() / 1000 }] }, ...more }) as never;
it("does not say that 0xbow checks test money", () => {
  const m = { size: 20 as const, now: Date.now() / 1000 };
  expect(sayNow(view({}), { ...m, test: true })).toMatchObject({ title: "Waiting for approval" });
  expect(sayNow(view({}), m)).toMatchObject({ title: "0xbow checks your money" });
});

const net = () => testNet(join(import.meta.dirname, "fixtures/copy.ts"));
const idOf = async (n: ReturnType<typeof testNet>) => ((await (await n.which()).json()) as { id: string }).id;
const ask = (n: ReturnType<typeof testNet>, path: string, o: RequestInit = {}) => n.pass(new Request(`http://x/api/test/${path}`, { ...o, headers: { "x-client-ip": "9.9.9.9", ...(o.headers as object) } }));
beforeEach(() => void delete process.env.COPY_FAILS);

it("starts one copy for everybody and hands questions on with who asks", async () => {
  const n = net();
  const [id, same] = await Promise.all([idOf(n), idOf(n)]);
  expect(same).toBe(id);
  const r = await ask(n, `${id}/asp/labels/rejected?chainId=56`, { method: "GET" });
  expect(await r.json()).toEqual({ url: "/api/asp/labels/rejected?chainId=56", body: "", who: "9.9.9.9" });
  expect(r.headers.get("x-snapshot-block")).toBe("7");
  expect(r.headers.get("set-cookie")).toBeNull();
  expect(await (await ask(n, `${id}/gift`, { method: "POST", body: "{}" })).json()).toMatchObject({ body: "{}" });
  expect((await ask(n, `${id}/rpc`, { headers: { "if-none-match": "same" } })).status).toBe(304);
  n.stop();
});

it("refuses another copy's number and every address that is not on the list", async () => {
  const n = net();
  const id = await idOf(n);
  expect((await ask(n, `${ID}/rpc`)).status).toBe(410);
  for (const path of [`${id}/feedback`, `${id}/test`, `${id}/asp/../../x`, `${id}/anvil`, id]) expect((await ask(n, path)).status, path).toBe(404);
  n.stop();
});

it("says so when the copy has ended, and the next visitor gets a new one", async () => {
  const n = net();
  const id = await idOf(n);
  expect((await ask(n, `${id}/links`)).status).toBe(502);
  await vi.waitFor(async () => expect((await ask(n, `${id}/rpc`)).status).toBe(410));
  expect(await idOf(n)).not.toBe(id);
  n.stop();
});

it("waits before it tries again when a copy did not start", async () => {
  process.env.COPY_FAILS = "1";
  const n = net();
  expect((await n.which()).status).toBe(503);
  delete process.env.COPY_FAILS;
  expect((await n.which()).status).toBe(503);
});
