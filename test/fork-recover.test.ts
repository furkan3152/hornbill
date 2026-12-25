/**
 * The day when our page is gone, on a fork of BNB Chain: scripts/recover.ts
 * gets the money with the 12 words alone. Contracts and proofs are real. The page
 * makes the deposits first; from then on its server and the relayer are never
 * asked. The test plays the person at the terminal, and nodes as strict as the
 * free ones are.
 */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { type Server, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { type Address, formatEther, parseEther, toFunctionSelector } from "viem";
import { afterAll, beforeAll, expect, it } from "vitest";
import { type Places, recover } from "../scripts/recover.ts";
import { USDC } from "../src/core/config.ts";
import type { Keeper } from "../src/core/keeper.ts";
import { accountKeyOf } from "../src/core/seal.ts";
import { accountOf } from "../src/core/words.ts";
import { world } from "./support/world.ts";

/** What the person saw, past the test runner that hides it. */
const note = (text: string) => appendFileSync(process.env.SAY ?? "/dev/null", `${text}\n`);
let w: Awaited<ReturnType<typeof world>>;
const nodes: Server[] = [];
/** The proof files that the script asks for before it offers a way out, and none of the others. */
const files = mkdtempSync(join(tmpdir(), "files-"));
for (const f of ["ragequit/wasm", "ragequit/zkey", "transact_1x1/wasm", "transact_1x1/zkey"]) {
  mkdirSync(dirname(join(files, f)), { recursive: true });
  symlinkSync(resolve("public/circuits", f), join(files, f));
}
beforeAll(async () => void (w = await world(8720)), 60_000);
afterAll(() => (nodes.forEach((n) => n.close()), rmSync(files, { recursive: true }), w?.stop()));

const must = async (k: Keeper, done: Promise<boolean>) => expect(await done, k.view().trouble ?? "").toBe(true);
const bare = (a: Address) => a.slice(2).toLowerCase();
const WHEN = toFunctionSelector("commitments(uint256)");

/** A node in front of another one. It refuses some questions, with this HTTP status and this code, and writes down what it was asked. */
async function strict(behind: string, refuses: (method: string, about: any) => [number, number] | null) {
  const heard: string[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    heard.push(body.toLowerCase());
    const { id, method, params } = JSON.parse(body);
    const no = refuses(method, params?.[0]);
    res.writeHead(no?.[0] ?? 200, { "content-type": "application/json" });
    res.end(no ? JSON.stringify({ jsonrpc: "2.0", id, error: { code: no[1], message: "refused" } }) : await (await fetch(behind, { method: "POST", body })).text());
  });
  nodes.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, heard };
}

/** Somebody at the terminal who types these answers, one after the other. What is a function happens right before the answer. Resolves to all that the screen showed. */
async function sit(places: Places, answers: [string, ...(string | (() => string))[]]) {
  for (const list of Object.values(w.fork.heard)) list.length = 0;
  const screen: string[] = [];
  const left = [...answers];
  const relayer = () => w.fork.heard.direct.filter((q) => q.startsWith("/direct/relayer"));
  let agreed = false;
  const ask = async (question: string, hidden?: boolean) => {
    screen.push(question);
    if (!left.length) throw new Error(`No answer to "${question}" after:\n${screen.join("\n")}`);
    const next = left.shift()!;
    const typed = typeof next === "string" ? next : next();
    // Whatever the person looks at or begins, the relayer hears nothing before the yes to a payment in private.
    if (!agreed) expect(relayer()).toEqual([]);
    agreed ||= typed === "yes" && screen.at(-2)!.includes("go out of the pool to");
    if (!hidden) screen.push(`> ${typed}`);
    return typed;
  };
  const t0 = Date.now();
  await recover({ ask, say: (line) => void screen.push(line) }, { files: pathToFileURL(`${files}/`), ...places });
  const shown = screen.join("\n");
  note(`${shown}\n(${((Date.now() - t0) / 1000).toFixed(0)} seconds)\n`);
  expect(left, shown).toEqual([]);
  // The words show nowhere, and our server is not asked, so it asks nobody either. The relayer is asked only by whoever wants it.
  expect(shown).not.toContain(answers[0].split(" ").slice(0, 2).join(" "));
  const { ours, asp, relayer: through } = w.fork.heard;
  expect([ours, asp, through]).toEqual([[], [], []]);
  if (!places.relayer) expect(relayer()).toEqual([]);
  return shown;
}

/** What is left when everything went home: a fee that pays for nothing more. */
async function empty(address: Address) {
  expect(await w.usdt(address)).toBe(0n);
  expect(await w.client.getBalance({ address })).toBeLessThan(parseEther("0.00002"));
}

/** A refill wallet that has paid 20 of its 50 USDT to a small wallet. */
async function refilled() {
  const k = w.browser();
  const { big, words, address } = await w.approved(k, "50");
  const small = w.someone().address;
  await k.use(small);
  await must(k, k.refill(20));
  k.stop();
  await w.client.mine({ blocks: 3 });
  const before = await w.usdt(big.address);
  return { words, address, big, small, home: async () => Number(formatEther((await w.usdt(big.address)) - before)) };
}

it("gets everything out with free nodes while the relayer and the page are gone", async () => {
  const { client, fork, usdt } = w;
  const k = w.browser();
  // An earlier deposit went in and came out again. Free nodes show that for about an hour only.
  const { big, words, address } = await w.approved(k, "20");
  await must(k, k.exit("all"));
  const old = await client.getBlockNumber();
  await w.pay(big, address, "30");
  await must(k, k.start());
  k.stop();
  await client.mine({ blocks: 3 });
  const lists = await strict(fork.node, (method, q) => (method === "eth_getLogs" && BigInt(q.toBlock) <= old ? [403, -32602] : null));
  // BNB Chain's own nodes give no lists at all.
  const others = await strict(fork.node, (method) => (method === "eth_getLogs" ? [200, -32005] : null));
  const before = await usdt(big.address);

  const free = { nodes: [lists.url, others.url], index: fork.direct.asp };
  const shown = await sit(free, [words, "3", "1", "2", "no", "2", "yes", "3", "0x1234", "3", USDC, "yes", "3", big.address, "", "3", big.address.toLowerCase(), "yes"]);
  // The deposit that waits for approval is there, the old one is not. Nothing happens without a yes, or by a number that is not on the list.
  expect(shown.match(/In the pool: .*/g)).toEqual([...Array(4).fill("In the pool: 49.99 USDT"), ...Array(5).fill("In the pool: 0 USDT")]);
  expect(shown).toContain("0xbow is still checking some of it");
  expect(shown).toContain("No refill was paid from this money");
  expect(shown).toContain("This is not an address");
  expect(shown.match(/There is a contract at this address.*\n\n.*\nIn the wallet: .* USDT/)?.[0]).toContain(": 50 USDT");
  expect(shown.split(`goes to\n${big.address}\n`)).toHaveLength(3);
  expect(Number(formatEther((await usdt(big.address)) - before))).toBeCloseTo(50, 1);
  await empty(address);
  // The node that is asked for lists never hears the refill wallet's address.
  expect(lists.heard.length).toBeGreaterThan(0);
  expect(lists.heard.filter((q) => q.includes(bare(address)))).toEqual([]);
}, 280_000);

it("says what a public exit shows after a refill, goes on where it was interrupted, and tells nobody about the small wallet", async () => {
  const { words, address, big, small, home } = await refilled();
  const free = { nodes: [`${w.fork.node}/lists`, w.fork.node], index: w.fork.direct.asp };
  // Enough BNB to leave the pool, too little for the last step.
  await w.client.setBalance({ address, value: parseEther("0.0000465") });
  const first = await sit(free, [words, "2", "yes", ""]);
  expect(first).toContain("In the pool: 29.9");
  expect(first).toContain("follow it from your small wallet back to your savings wallet");
  expect(first).toContain("One step is left: choice 2 turns it into USDT. The refill wallet has too little BNB for the network fee. Send a little more to it from your savings wallet, never from a small one.");
  await w.client.setBalance({ address, value: parseEther("0.001") });
  const heard = Object.values(w.fork.heard).flat();
  const then = await sit(free, [words, "2", "3", big.address, "yes"]);
  expect(then).toMatch(/In the wallet: 0 USDT, 0.001 BNB, 29\.\d+ ppUSDT .*\nIn the pool: 0 USDT/);
  expect(await home()).toBeCloseTo(29.95, 1);
  await empty(address);
  const told = (a: Address) => [...heard, ...Object.values(w.fork.heard).flat()].filter((q) => q.includes(bare(a))).length;
  expect(told(small)).toBe(0);
  expect(told(address)).toBeGreaterThan(0);
}, 280_000);

it("pays out in private when only the page is gone, and shows the key for 0xbow's own app", async () => {
  const { words, address, small } = await refilled();
  const to = w.someone().address;
  const places = { nodes: [`${w.fork.node}/lists`, w.fork.node], index: w.fork.direct.asp, relayer: w.fork.direct.relayer };
  // The first try gets lost on its way.
  w.fork.relays = "not at all";
  const again = () => ((w.fork.relays = "well"), "1");
  const shown = await sit(places, [words, "4", "no", "4", "yes", "1", to, "99", "1", to, "15", "no", "1", to, "15", "yes", "look", again, to, "15", "yes", ""]).finally(() => (w.fork.relays = "well"));
  expect(shown.split(accountKeyOf(address, accountOf(words).seal))).toHaveLength(2);
  expect(shown).toContain("Do not connect it there");
  expect(shown).toContain("At most 28");
  expect(shown).toContain('it has not shown up on BNB Chain yet. Leave this window open, and type "look" in a few minutes. If it does not come, try the same one again');
  expect(shown).not.toContain("keeps looking");
  // Said after that try and after the look, and no more once the second one is there.
  expect(shown.match(/A payment of 15 USDT out of it has not shown up yet\./g)).toHaveLength(2);
  expect(Number(formatEther(await w.usdt(to)))).toBeCloseTo(15, 2);
  expect(shown.match(/In the pool: .*/g)!.at(-1)).toMatch(/ 14\.[89]\d USDT$/);
  // 0xbow hears who gets the money, and never whose it was.
  const told = (a: Address) => w.fork.heard.direct.filter((q) => q.includes(bare(a))).length;
  expect([told(address), told(small)]).toEqual([0, 0]);
  expect(told(to)).toBeGreaterThan(0);
}, 280_000);

it("needs nothing but the chain when the index is down too", async () => {
  const { words, address, big, small, home } = await refilled();
  const free = { nodes: [`${w.fork.node}/lists`, w.fork.node], index: w.fork.direct.asp };
  w.fork.down = "both";
  try {
    await w.pay(big, address, "5");
    const unread = await sit(free, [words, "3", big.address, "yes", ""]);
    expect(unread).toContain("In the pool: could not be read. The pool's public index did not answer.");
    // What lies loose can go. The BNB stays, because getting money out of the pool may need it.
    expect(unread).toContain(`The USDT in the refill wallet goes to\n${big.address}\n`);
    expect(unread).toContain("The USDT is sent. The BNB stays here");
    // Nothing is left here to send, and the key for 0xbow's own app is still offered.
    expect(unread).toMatch(/In the wallet: 0 USDT, 0\.000\d+ BNB\nIn the pool: could not be read\..*\n\n4  Show the key/);
    // A free account at a node company: lists of at most 50,000 blocks, a few in a second, and one refusal for both.
    let [second, asked, hiccups] = [0, 0, 3];
    const own = await strict(w.fork.paid, (method, q) => {
      // Asked when the note was made, it knows nothing for a moment. The SDK then leaves the note out without a word.
      if (method === "eth_call" && q.data.startsWith(WHEN) && hiccups-- > 0) return [200, -32000];
      if (method !== "eth_getLogs") return null;
      const now = Math.floor(Date.now() / 1000);
      if (now !== second) [second, asked] = [now, 0];
      return BigInt(q.toBlock) - BigInt(q.fromBlock) >= 50_000n || ++asked > 40 ? [200, -32005] : null;
    });
    const shown = await sit({ ...free, own: own.url }, [words, "2", "yes", "3", big.address, "yes"]);
    expect(hiccups).toBeLessThan(0);
    expect(shown).toContain("100% read.");
    expect(shown.match(/In the pool: .*/g)).toEqual([expect.stringMatching(/ 29\.9\d USDT$/), "In the pool: 0 USDT", "In the pool: 0 USDT"]);
    expect(shown).toContain("follow it from your small wallet back to your savings wallet");
    expect([...own.heard, ...w.fork.heard.node].filter((q) => q.includes(bare(small)))).toEqual([]);
  } finally {
    w.fork.down = null;
  }
  expect(await home()).toBeCloseTo(29.95, 1);
  await empty(address);
}, 280_000);
