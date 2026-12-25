/** What scripts/recover.ts says to the person at the terminal when something does not answer, is missing or is still under way. The pool and the chain are played here; test/fork-recover.test.ts has the real ones. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type Address, type Hex, HttpRequestError, getAddress, parseEther, toHex } from "viem";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { type Places, recover } from "../scripts/recover.ts";
import { USDT } from "../src/core/config.ts";
import * as flows from "../src/core/flows.ts";
import { ways } from "../src/core/nodes.ts";
import * as pools from "../src/core/pool.ts";
import type { Screening } from "../src/core/record.ts";
import * as spend from "../src/core/spend.ts";
import * as tools from "../src/core/tools.ts";
import { type TxRequest, Unconfirmed } from "../src/core/tx.ts";

vi.mock("../src/core/flows.ts", { spy: true });
vi.mock("../src/core/pool.ts", { spy: true });
vi.mock("../src/core/spend.ts", { spy: true });
vi.mock("../src/core/tools.ts", { spy: true });

const WORDS = "test test test test test test test test test test test junk";
const HOME = getAddress("0x00000000000000000000000000000000000b0b02");
const [HASH, NOTE] = [toHex(77, { size: 32 }), toHex(7, { size: 32 })];
const e = (n: number) => parseEther(String(n));

const sent: TxRequest[] = [];
let usdt: bigint;
let bnb: bigint;
/** In the pool, approved unless it says something else. */
let notes: { commitment: Hex; label: Hex; tokenId: string; value: string; status: string; createdAtBlock: Hex; txHash: Hex }[];
/** Who does not answer. "lists": the nodes give out no old ones. */
let down: ("node" | "index" | "lists")[];
const note = (shares: bigint, status = "ACTIVE", commitment = NOTE) => ({ commitment, label: commitment, tokenId: "0x6C17bE9c864254CA4b2d36223f31AdE94B4d64c2", value: String(shares), status, createdAtBlock: "0x64" as Hex, txHash: HASH });

const node = <A extends unknown[], T>(says: (...a: A) => T) => async (...a: A) => (down.includes("node") ? Promise.reject(new HttpRequestError({ url: "http://node" })) : says(...a));
const client = {
  getBalance: node(() => bnb),
  getGasPrice: node(() => 50_000_000n),
  getBlockNumber: node(() => 130_000_000n),
  getTransactionCount: node(() => 3),
  getCode: node(() => undefined),
  getTransactionReceipt: node(() => Promise.reject(new Error("not found"))),
  getLogs: node(() => (down.includes("lists") ? Promise.reject(new Error("no")) : [])),
  readContract: node(({ address, functionName, args }: { address: Address; functionName: string; args: any[] }) => (functionName === "balanceOf" ? (address === USDT ? usdt : 0n) : functionName.startsWith("preview") ? (args[0] * 1006n) / 1000n : 5n)),
};

const files = mkdtempSync(join(tmpdir(), "files-"));
/** Where the proof files lie, with these in it. */
function having(...names: string[]) {
  rmSync(files, { recursive: true });
  for (const n of names) {
    mkdirSync(join(files, n, ".."), { recursive: true });
    writeFileSync(join(files, n), "");
  }
}
afterAll(() => rmSync(files, { recursive: true, force: true }));

beforeEach(() => {
  [usdt, bnb, notes, down] = [0n, e(0.001), [note(e(50))], []];
  having("ragequit/wasm", "ragequit/zkey", "transact_1x1/wasm", "transact_1x1/zkey");
  vi.clearAllMocks();
  vi.mocked(tools.connect).mockImplementation((o) => ({ ...o, client: client as never, ways: ways("http://ours", ["http://node"]), send: () => async (tx) => (sent.push(tx), tx.value && (bnb = 0n), HASH), open: async () => Promise.reject(new Error("not used")) }));
  sent.length = 0;
  vi.mocked(pools.openPool).mockImplementation(async ({ exitOnly }) => {
    const index = () => {
      if (down.includes("index") && !exitOnly) throw new Error("The pool's public index did not answer. Your money has not moved. Try again in a minute.");
    };
    index();
    const session = { exportAccount: async () => ({ notes }), discoverNotes: node(() => {}) };
    pools.insides.set(session, { nullifierOf: () => 0n, latest: () => null });
    return { session, relayer: null, home: exitOnly ? null : async () => ({ url: "http://relayer" }), sealed: true, latest: () => null, screening: (): Screening | null => null, missed: () => null } as never;
  });
  vi.mocked(spend.payments).mockResolvedValue([]);
});

/** Somebody who types these answers. What is a function happens right before the answer. Resolves to all that the screen showed. */
async function sit(answers: (string | (() => string))[], places: Partial<Places> = {}) {
  const screen: string[] = [];
  const left = [...answers];
  const ask = async (question: string) => {
    screen.push(question);
    if (!left.length) throw new Error(`No answer to "${question}" after:\n${screen.join("\n")}`);
    const next = left.shift()!;
    return typeof next === "string" ? next : next();
  };
  await recover({ ask, say: (line) => void screen.push(line) }, { nodes: ["http://node"], index: "http://index", relayer: "http://relayer", files: pathToFileURL(`${files}/`), ...places });
  expect(left, screen.join("\n")).toEqual([]);
  return screen.join("\n");
}
const PRIVATE = "1  Take money out of the pool in private";
const PUBLIC = "2  Take everything out of the pool into the refill wallet";
const KEY = "4  Show the key that opens this account in 0xbow's own app";

it("shows the key also when the pool cannot be read and the wallet is empty, and as long as there is money anywhere", async () => {
  down = ["index"];
  const unread = await sit([WORDS, "4", "no", ""]);
  expect(unread).toContain("In the pool: could not be read.");
  expect(unread).toContain(KEY);
  expect(unread).not.toContain("There is nothing more to do here");
  [down, notes, usdt] = [[], [], e(7)];
  expect(await sit([WORDS, ""])).toContain(KEY);
  [usdt, bnb] = [0n, 0n];
  const nothing = await sit([WORDS]);
  expect(nothing).toContain("There is nothing more to do here");
  expect(nothing).not.toContain(KEY);
});

it("goes on when the chain does not answer the question for the key", async () => {
  const shown = await sit([WORDS, "4", () => ((down = ["node"]), "yes"), ""]);
  expect(shown).toMatch(/BNB Chain did not answer\..*\n\nRefill wallet/);
});

it("advises a node, another node or none, whichever can help", async () => {
  const [own, without, other] = ["docs/recovery.md tells how to read it with a node address of your own", "start again without BSC_RPC_URL", "The node in BSC_RPC_URL did not give out old lists either"];
  const says = (shown: string) => [own, without, other].filter((x) => shown.includes(x));
  down = ["index"];
  expect(says(await sit([WORDS, ""]))).toEqual([own]);
  // The way without that node leads to the same index.
  down = ["index", "lists"];
  expect(says(await sit([WORDS, ""], { own: "http://own" }))).toEqual([other]);
  // This one has read everything and then goes silent.
  down = [];
  vi.mocked(pools.openPool).mockImplementation(async () => (await client.getBlockNumber(), Promise.reject(new HttpRequestError({ url: "http://own" }))));
  expect(says(await sit([WORDS, ""], { own: "http://own" }))).toEqual([without]);
});

it("tells how to see what became of a payment that has not shown up, because nobody keeps looking here", async () => {
  vi.mocked(spend.settleAttempt).mockResolvedValue("unspent");
  vi.mocked(spend.payOut).mockImplementation(async ({ to, usdt, save }) => {
    const attempt = { to, usdt: String(usdt), shares: "1", input: NOTE, at: Math.floor(Date.now() / 1000), outputs: [toHex(8, { size: 32 })] };
    await save(attempt);
    return { state: "open", attempt };
  });
  const arrives = () => {
    vi.mocked(spend.settleAttempt).mockResolvedValue("done");
    notes = [note(e(35))];
    return "look";
  };
  const shown = await sit([WORDS, "1", HOME, "15", "yes", "look", arrives, ""]);
  expect(shown).toContain('it has not shown up on BNB Chain yet. Leave this window open, and type "look" in a few minutes. If it does not come, try the same one again');
  expect(shown).not.toContain("keeps looking");
  expect(shown.match(/In the pool: .*|A payment of 15 USDT.*/g)).toEqual(["In the pool: 50.3 USDT", ...Array(2).fill(["In the pool: 50.3 USDT", "A payment of 15 USDT out of it has not shown up yet."]).flat(), "In the pool: 35.21 USDT"]);
});

it("says that the numbers may be old when nobody has answered since", async () => {
  vi.mocked(flows.takeOutInPublic).mockImplementation(async () => {
    down = ["node"];
    throw new Unconfirmed(HASH, 3);
  });
  const OLD = "BNB Chain did not answer. Try again in a minute. Until then these numbers may be old.";
  const back = () => ((down = []), "look");
  const shown = await sit([WORDS, "2", "yes", "look", back, ""]);
  expect(shown).toContain("It was sent, but BNB Chain has not confirmed it yet");
  const looks = shown.split("\nRefill wallet ").slice(1);
  expect(looks.map((l) => l.includes(OLD))).toEqual([false, true, true, false]);
});

it("names what 0xbow has refused, and what it is still checking", async () => {
  const [waiting, refused] = ["0xbow is still checking some of it. Until then that part can leave the pool only in public.", "0xbow has refused some of it. That part can leave the pool only in public."];
  const says = (shown: string) => [waiting, refused].filter((x) => shown.includes(x));
  notes = [note(e(25), "REJECTED")];
  const only = await sit([WORDS, ""]);
  expect([says(only), only.includes(PRIVATE), only.includes(PUBLIC)]).toEqual([[refused], false, true]);
  notes = [note(e(40)), note(e(30), "PENDING", toHex(8, { size: 32 })), note(e(25), "REJECTED", toHex(9, { size: 32 }))];
  expect(says(await sit([WORDS, ""]))).toEqual([waiting, refused]);
  notes = [note(e(40))];
  expect(says(await sit([WORDS, ""]))).toEqual([]);
});

it("can take out the refused part alone, so that nobody sees what was paid from the rest", async () => {
  const ONLY = "5  Take only the refused part out of the pool";
  const [good, bad] = [note(e(40)), note(e(25), "REJECTED", toHex(9, { size: 32 }))];
  const took = vi.mocked(flows.takeOutInPublic).mockImplementation(async (_, commitment) => {
    notes = notes.filter((n) => n.commitment !== commitment);
    return HASH;
  });
  notes = [good, bad];
  const shown = await sit([WORDS, "5", "yes", ""]);
  expect(shown).toContain(ONLY);
  expect(took.mock.calls.map((c) => c[1])).toEqual([bad.commitment]);
  // Not when it is all there is, nor when nothing was refused.
  for (const l of [[bad], [good]]) {
    notes = l;
    expect(await sit([WORDS, ""])).not.toContain(ONLY);
  }
});

it("sends the BNB home too once the pool is empty, and says so when it has to stay", async () => {
  // Who was paid is never asked here, so the payments cannot be read.
  vi.mocked(spend.payments).mockRejectedValue(new Error("Your earlier payments could not be read in full."));
  const fits = vi.mocked(spend.bearsOut).mockResolvedValue(true);
  notes = [note(e(40), "SPENT")];
  const goes = async (places: Partial<Places> = {}) => {
    [usdt, bnb, sent.length] = [e(5), e(0.001), 0];
    const shown = await sit([WORDS, "3", HOME, "yes", () => ((usdt = 0n), "")], places);
    return [sent.some((tx) => tx.value), shown.includes("\nDone."), shown.includes("The USDT is sent. The BNB stays here")];
  };
  expect(await goes()).toEqual([true, true, false]);
  fits.mockResolvedValue(false);
  expect(await goes()).toEqual([false, false, true]);
  // A node of the person's own shows the chain itself.
  expect(await goes({ own: "http://own" })).toEqual([true, true, false]);
});

it("says before the way out in public that the deposits tie together what they paid", async () => {
  notes = [note(e(40)), note(e(30), "ACTIVE", toHex(8, { size: 32 }))];
  expect(await sit([WORDS, "2", "no", ""])).toContain("so all addresses that got these payments get tied to each other");
  notes = [note(e(40))];
  const one = await sit([WORDS, "2", "no", ""]);
  expect(one).toContain("this refill wallet made that payment");
  expect(one).not.toContain("tied to each other");
});

it("names the proof files that a payment in private lacks before it offers one", async () => {
  having("ragequit/wasm", "ragequit/zkey", "transact_1x1/wasm");
  const shown = await sit([WORDS, "1", () => (having("ragequit/wasm", "ragequit/zkey", "transact_1x1/wasm", "transact_1x1/zkey"), "look"), ""]);
  const looks = shown.split("\nRefill wallet ").slice(1);
  expect(looks.map((l) => l.includes(PRIVATE))).toEqual([false, false, true]);
  expect(looks.map((l) => l.includes("transact_1x1/zkey"))).toEqual([true, true, false]);
  expect(looks[0]).toContain("npm run circuits");
  expect(looks[0]).not.toContain("transact_1x1/wasm");
  expect(looks[0]).toContain(PUBLIC);
  // Without money that could leave in private nobody has to hear of it.
  having();
  notes = [note(e(25), "REJECTED")];
  expect(await sit([WORDS, ""])).not.toContain("npm run circuits");
});
