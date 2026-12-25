/** What scripts/recover.ts says to the person at the terminal when something does not answer, is missing or is still under way. The pool and the chain are played here; test/fork-recover.test.ts has the real ones. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";
import { type Address, type Hex, HttpRequestError, TransactionReceiptNotFoundError, getAddress, parseEther, toHex } from "viem";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Places, recover, terminal } from "../scripts/recover.ts";
import { PP_USDT, USDT } from "../src/core/config.ts";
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
const [HASH, NOTE, REST] = [77, 7, 8].map((n) => toHex(n, { size: 32 })) as [Hex, Hex, Hex];
const e = (n: number) => parseEther(String(n));

const sent: TxRequest[] = [];
let usdt: bigint;
let bnb: bigint;
/** Of the pool, loose in the wallet. */
let shares: bigint;
/** Transactions the wallet has made. */
let made: number;
/** How long ago the newest block was made, in minutes: at the node for lists, and at the ones that know the refill wallet. */
let ages: [number, number];
/** How the transaction with this hash ended. Null as long as nobody has seen it. */
let ended: "success" | "reverted" | null;
/** In the pool, approved unless it says something else. */
let notes: { commitment: Hex; label: Hex; tokenId: string; value: string; status: string; createdAtBlock: Hex; txHash: Hex }[];
/** Who does not answer. "lists": the nodes give out no old ones. */
let down: ("node" | "index" | "lists")[];
const note = (shares: bigint, status = "ACTIVE", commitment = NOTE) => ({ commitment, label: commitment, tokenId: "0x6C17bE9c864254CA4b2d36223f31AdE94B4d64c2", value: String(shares), status, createdAtBlock: "0x64" as Hex, txHash: HASH });

const node = <A extends unknown[], T>(says: (...a: A) => T) => async (...a: A) => (down.includes("node") ? Promise.reject(new HttpRequestError({ url: "http://node" })) : says(...a));
/** Whether the nodes that know the refill wallet are asked. */
let atHome = false;
const client = {
  getBalance: node(() => bnb),
  getGasPrice: node(() => 50_000_000n),
  getBlockNumber: node(() => 130_000_000n),
  getTransactionCount: node(() => made),
  getBlock: node(() => ({ timestamp: BigInt(Math.floor(Date.now() / 1000) - 60 * ages[atHome ? 1 : 0]) })),
  getCode: node(() => undefined),
  getTransactionReceipt: node(({ hash }: { hash: Hex }) => (hash === HASH && ended ? { status: ended, logs: [] } : Promise.reject(new TransactionReceiptNotFoundError({ hash })))),
  getLogs: node(() => (down.includes("lists") ? Promise.reject(new Error("no")) : [])),
  readContract: node(({ address, functionName, args }: { address: Address; functionName: string; args: any[] }) => (functionName === "balanceOf" ? (address === USDT ? usdt : address === PP_USDT ? shares : 0n) : functionName.startsWith("preview") ? (args[0] * 1006n) / 1000n : 5n)),
};

const files = mkdtempSync(join(tmpdir(), "files-"));
/** Where the proof files lie, with these in it. */
function having(...names: string[]) {
  rmSync(files, { recursive: true, force: true });
  for (const n of names) {
    mkdirSync(join(files, n, ".."), { recursive: true });
    writeFileSync(join(files, n), "");
  }
}
afterAll(() => rmSync(files, { recursive: true, force: true }));

const sides = () => {
  const w = ways("http://ours", ["http://node"]);
  return { ...w, atHome: async <T>(work: () => Promise<T>) => w.atHome(() => ((atHome = true), work().finally(() => (atHome = false)))) };
};

beforeEach(() => {
  [usdt, bnb, shares, made, ended, notes, down, ages] = [0n, e(0.001), 0n, 3, null, [note(e(50))], [], [0, 0]];
  having("ragequit/wasm", "ragequit/zkey", "transact_1x1/wasm", "transact_1x1/zkey");
  vi.clearAllMocks();
  vi.mocked(tools.connect).mockImplementation((o) => ({ ...o, client: client as never, ways: sides(), send: () => async (tx) => (sent.push(tx), tx.value && (bnb = 0n), HASH), open: async () => Promise.reject(new Error("not used")) }));
  sent.length = 0;
  vi.mocked(pools.openPool).mockImplementation(async ({ exitOnly }) => {
    const index = () => {
      if (down.includes("index") && !exitOnly) throw new Error("The pool's public index did not answer. Your money has not moved. Try again in a minute.");
    };
    index();
    const session = { exportAccount: async () => ({ notes }), discoverNotes: node(() => {}) };
    pools.insides.set(session, { nullifierOf: () => 0n, latest: () => null });
    return { session, relayer: null, home: exitOnly ? null : async () => ({ url: "http://relayer" }), sealed: true, latest: () => null, screening: (): Screening | null => null, missed: () => null, differs: async () => null } as never;
  });
  vi.mocked(spend.payments).mockResolvedValue([]);
});

/** What would be said to somebody who stops right now. */
let last: () => string | null;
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
  await recover({ ask, say: (line) => void screen.push(line), atStop: (words) => void (last = words) }, { nodes: ["http://node"], index: "http://index", relayer: "http://relayer", files: pathToFileURL(`${files}/`), ...places });
  expect(left, screen.join("\n")).toEqual([]);
  return screen.join("\n");
}
/** The relayer takes a payment, and it does not show up. `meanwhile` happens while it is under way. */
const payingOut = (meanwhile = () => {}) =>
  vi.mocked(spend.payOut).mockImplementation(async ({ to, usdt, save, repeats }) => {
    const attempt = { to, usdt: String(usdt), shares: "1", input: NOTE, home: true as const, at: Math.floor(Date.now() / 1000), outputs: [REST], txHash: HASH };
    if (!repeats) await save({ ...attempt, outputs: undefined });
    expect(!!last?.()).toBe(!!repeats);
    await save(attempt);
    meanwhile();
    return { state: "open", attempt };
  });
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
  payingOut();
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

it("takes the words as the page does, and counts them when there are too many", async () => {
  const words = "legal winner thank year wave sausage worth useful legal winner thank yellow";
  for (const typed of [words.replaceAll("i", "ı"), words.toUpperCase().replaceAll("I", "İ"), words.replaceAll("in", "i\u00adn").replaceAll("ear", "e\u200dar")]) expect(await sit([typed, ""])).toContain("\nRefill wallet 0x");
  const shown = await sit([`${words.replace("legal", "lego")}`, `${words} junk junc`, WORDS, ""]);
  expect(shown).toContain("Not a word that wallets use: number 1. Check the spelling.");
  expect(shown).toContain("These are 14 words. There should be 12.");
  const several = await sit([WORDS.replace(/^test test test/, "tesst test tset"), WORDS.replace(/^test test test test test/, "tesst test tset test tets"), WORDS, ""]);
  expect(several).toContain("Not words that wallets use: numbers 1 and 3. Check the spelling.");
  expect(several).toContain("Not words that wallets use: numbers 1, 3 and 5. Check the spelling.");
});

it("says to whoever stops that a payment may still arrive, from the moment it is handed over until it has landed", async () => {
  const MAY = `The payment to ${HOME} may still arrive. Look there before you pay again.`;
  const other = getAddress("0x00000000000000000000000000000000000c0c03");
  let under: string | null = null;
  payingOut(() => (under = last()));
  vi.mocked(spend.settleAttempt).mockResolvedValue("unspent");
  const pay = (to: string) => ["1", to, "15", "yes"];
  expect((await sit([WORDS, ...pay(HOME), ""])).endsWith(MAY)).toBe(true);
  expect([under, last()]).toEqual([MAY, MAY]);
  // Another one that takes its place spends the same note, and either of the two may arrive.
  expect((await sit([WORDS, ...pay(HOME), ...pay(other), ""])).endsWith(MAY.replace(HOME, `${HOME} or ${other}`))).toBe(true);
  // Nothing is said when it has landed, nor to somebody who has paid nobody.
  const lands = () => (vi.mocked(spend.settleAttempt).mockResolvedValue("done"), "look");
  expect(await sit([WORDS, ...pay(HOME), lands, ""])).not.toContain("may still arrive");
  expect([await sit([WORDS, ""]), last()]).toEqual([expect.not.stringContaining("may still arrive"), null]);
});

it("says of a payment that failed on the chain that it failed, and that it may arrive all the same", async () => {
  vi.mocked(spend.settleAttempt).mockResolvedValue("unspent");
  vi.mocked(spend.payOut).mockImplementationOnce(async ({ to, usdt, save }) => {
    const attempt = { to, usdt: String(usdt), shares: "1", input: NOTE, at: 1, outputs: [HASH], txHash: HASH, failed: true as const };
    await save(attempt);
    return { state: "open", attempt };
  });
  const shown = await sit([WORDS, "1", HOME, "15", "yes", ""]);
  expect(shown).toContain("The payment was handed over, but it failed on BNB Chain, so nothing was paid. Your money is still in the pool.");
  expect(shown).toContain("A payment of 15 USDT out of it has failed on BNB Chain.");
  expect(shown).not.toContain("has not shown up");
  expect(shown).toContain(`The payment to ${HOME} may still arrive.`);
});

it("sees also with a later look that a payment has arrived", async () => {
  payingOut();
  vi.mocked(spend.settleAttempt).mockImplementation(async ({ client, attempt }) => client.getTransactionReceipt({ hash: attempt.txHash! }).then(() => "done" as const, () => "open" as const));
  const shown = await sit([WORDS, "1", HOME, "15", "yes", "look", () => ((ended = "success"), "look"), ""]);
  expect(shown.match(/has not shown up yet/g)).toHaveLength(2);
  expect(last()).toBeNull();
});

it("does not tell somebody to pay again when the last look has seen what became of the payment", async () => {
  payingOut(() => vi.mocked(spend.settleAttempt).mockResolvedValue("done"));
  // Nobody is asked who was paid, so the keeper itself cannot take its words back.
  for (const read of [async () => [], async () => Promise.reject(new Error("Your earlier payments could not be read in full."))]) {
    vi.mocked(spend.payments).mockImplementation(read);
    const shown = await sit([WORDS, "1", HOME, "15", "yes", ""]);
    expect(shown).toContain("\nBNB Chain shows by now what became of your last payment. Look at the address that it went to before you go on.\n");
    expect(shown).not.toContain("try the same one again");
  }
  // The next one did not go out, because the one before it was still open.
  payingOut();
  vi.mocked(spend.settleAttempt).mockResolvedValue("unspent");
  const second = () => (vi.mocked(spend.settleAttempt).mockResolvedValueOnce("open").mockResolvedValue("done"), "yes");
  expect(await sit([WORDS, "1", HOME, "15", "yes", "1", HOME, "20", second, ""])).toContain("before you go on. Nothing else was sent.");
});

it("says also right after a payment that a way out in public shows whose it was", async () => {
  const connected = vi.mocked(tools.connect).getMockImplementation()!;
  vi.mocked(tools.connect).mockImplementation((o) => {
    const all = connected(o);
    all.ways.home(NOTE);
    return all;
  });
  vi.mocked(spend.payOut).mockImplementation(async ({ to, usdt, save }) => {
    await save({ to, usdt: String(usdt), shares: "1", input: NOTE, home: true, at: 1, outputs: [REST] });
    await save(null);
    notes = [note(e(50), "SPENT"), { ...note(e(35), "ACTIVE", REST), label: NOTE, createdAtBlock: "0x99" }];
    return { state: "done", txHash: HASH, received: usdt };
  });
  const shown = await sit([WORDS, "2", "no", "1", HOME, "15", "yes", "2", "no", ""]);
  expect(shown.match(/shows none of your small wallets|this refill wallet made that payment|\nDone\./g)).toEqual(["shows none of your small wallets", "\nDone.", "this refill wallet made that payment"]);
});

it("does not blame 0xbow for what it was not asked", async () => {
  notes = [note(e(50), "PENDING")];
  const [alone, checking] = ["This was read from BNB Chain alone, which does not say what 0xbow has approved.", "0xbow is still checking some of it"];
  const says = (shown: string) => [alone, checking].filter((x) => shown.includes(x));
  expect(says(await sit([WORDS, ""], { own: "http://own" }))).toEqual([alone]);
  expect(says(await sit([WORDS, ""]))).toEqual([checking]);
  // That node had no old lists, so the index was asked after all.
  down = ["lists"];
  expect(says(await sit([WORDS, ""], { own: "http://own" }))).toEqual([checking]);
});

it("goes on when another window's step has taken the place of its own, and does not say that the money went where this one sent it", async () => {
  const connected = vi.mocked(tools.connect).getMockImplementation()!;
  const TAKEN = "Another transaction of your refill wallet has gone through in place of your last step. Look at your balances before you go on. It is the newest one on https://bscscan.com/address/0x";
  const sends = (send: (tx: TxRequest) => Promise<Hex>) => vi.mocked(tools.connect).mockImplementation((o) => ({ ...connected(o), send: () => send }));
  sends(async () => {
    [usdt, made] = [0n, 4];
    throw new Unconfirmed(HASH, 3);
  });
  usdt = e(7);
  const shown = await sit([WORDS, "3", HOME, "yes", ""]);
  expect(shown).toContain(TAKEN);
  expect(shown).not.toContain("The USDT is sent");
  expect(shown.split("\nRefill wallet ").at(-1)).toContain("In the wallet: 0 USDT");
  // Also when the chain turned its own down because of that.
  [usdt, made] = [e(7), 3];
  sends(async () => {
    usdt = 0n;
    throw new Error("BNB Chain would not accept this step. Look at your balances, then try again.");
  });
  expect(await sit([WORDS, "3", HOME, "yes", ""])).not.toContain("The USDT is sent");
  // One that failed is called so.
  sends(async () => {
    [made, ended] = [5, "reverted"];
    throw new Unconfirmed(HASH, 4);
  });
  [usdt, made] = [e(7), 4];
  const failed = await sit([WORDS, "3", HOME, "yes", ""]);
  expect(failed).toContain("Your last step failed on BNB Chain.");
  expect(failed).not.toContain(TAKEN);
  // The way out of the pool ends in the same way.
  ended = null;
  vi.mocked(flows.takeOutInPublic).mockImplementation(async () => {
    made = 5;
    throw new Unconfirmed(HASH, 4);
  });
  made = 4;
  expect(await sit([WORDS, "2", "yes", ""])).toContain(TAKEN);
  // One that has landed by the time of the look is not called lost.
  [made, ended] = [4, "success"];
  const through = await sit([WORDS, "2", "yes", ""]);
  expect(through).toContain("This step has gone through by now, or another one of this wallet has taken its place. Look at it before you go on. It is the newest one on https://bscscan.com/address/0x");
  expect(through).not.toContain(TAKEN);
});

it("says that the USDT is gone when only a later step fails, and nothing of USDT that was not there", async () => {
  const connected = vi.mocked(tools.connect).getMockImplementation()!;
  vi.mocked(tools.connect).mockImplementation((o) => ({ ...connected(o), send: () => async (tx) => (tx.value ? Promise.reject(new Error("BNB Chain did not answer. Try again in a minute.")) : ((usdt = 0n), HASH)) }));
  [usdt, notes] = [e(7), []];
  expect(await sit([WORDS, "3", HOME, "yes", ""])).toContain("\nThe USDT is sent. BNB Chain did not answer.");
  expect(await sit([WORDS, "3", HOME, "yes", ""])).not.toContain("The USDT is sent");
});

it("does not call a step sent that no node ever took", async () => {
  const URL = "https://bscscan.com/address/0x";
  const says = async (taken: boolean) => {
    vi.mocked(flows.takeOutInPublic).mockRejectedValue(new Unconfirmed(HASH, 3, taken));
    return sit([WORDS, "2", "yes", "2", "yes", ""]);
  };
  const [went, unknown] = [await says(true), await says(false)];
  expect(went).toContain(`It was sent, but BNB Chain has not confirmed it yet. Look at the transaction before you try again. It is the newest one on ${URL}`);
  expect(unknown).toContain(`Give it a few minutes before you try again. If it went out, it is the newest one on ${URL}`);
  for (const shown of [went, unknown]) expect(shown).toContain(`BNB Chain has not confirmed your last step yet. Give it a moment. If it went out, it is the newest one on ${URL}`);
});

it("says that the numbers are old when a node is behind, on either side, and does not call it the end then", async () => {
  const OLD = /These numbers may be (\d+) minutes old, .* Type "look" in a few minutes\./;
  const says = async (...now: typeof ages) => ((ages = now), (await sit([WORDS, ""])).match(OLD)?.[1]);
  expect([await says(0, 0), await says(1, 1), await says(24, 0), await says(0, 24), await says(24, 24)]).toEqual([undefined, undefined, "24", "24", "24"]);
  // The clock of this computer is an hour late. A block of the future is not behind, and one that is older than another still is.
  expect([await says(-60, -60), await says(-36, -60)]).toEqual([undefined, "24"]);
  [notes, bnb, ages] = [[], 0n, [24, 24]];
  const comes = () => (([notes, ages] = [[note(e(50))], [0, 0]]), "look");
  const shown = await sit([WORDS, comes, ""]);
  expect(shown).not.toContain("nothing more to do here");
  expect(shown.match(/In the pool: .*/g)).toEqual(["In the pool: 0 USDT", "In the pool: 50.3 USDT"]);
});

it("names the choice that turns loose shares into USDT", async () => {
  const LEFT = "Your money has left the pool and is in your wallet as ppUSDT. One step is left: turn it into USDT.";
  const [good, bad] = [note(e(40)), note(e(25), "REJECTED", toHex(9, { size: 32 }))];
  vi.mocked(flows.sharesToUsdt).mockRejectedValue(new Error("no"));
  vi.mocked(flows.takeOutInPublic).mockImplementation(async (_, commitment, _step, onLeft) => {
    [notes, shares] = [notes.filter((n) => n.commitment !== commitment), e(25)];
    onLeft!();
    throw new Error(LEFT);
  });
  notes = [good, bad];
  const some = await sit([WORDS, "5", "yes", "3", "nowhere", ""]);
  expect(some).toContain("One step is left: choice 3 turns it into USDT and sends it to an address that you type.");
  expect(some).toContain("3  Turn the shares into USDT and send the USDT in the refill wallet to another address, for everyone to see");
  // With nothing else in the pool the second one does it, and the money stays in the refill wallet.
  [notes, shares] = [[good], 0n];
  const all = await sit([WORDS, "2", "yes", "3", HOME, "no", ""]);
  expect(all).toContain("One step is left: choice 2 turns it into USDT.");
  expect(all).toContain("2  Turn the shares into USDT\n3  Turn the shares into USDT and send everything in the refill wallet");
  expect(all).toContain(`\nEverything in the refill wallet goes to\n${HOME}\nThe shares are turned into USDT first. Everyone`);
});

describe("the terminal", () => {
  let keys: PassThrough;
  let screen: string;
  /** Whether what is typed is hidden from the terminal itself. */
  let raw: boolean;
  const wide = Object.getOwnPropertyDescriptor(process.stdout, "columns");
  const width = (columns: number) => Object.defineProperty(process.stdout, "columns", { value: columns, configurable: true });
  const soon = () => new Promise((r) => setTimeout(r, 20));
  const type = async (text: string) => (keys.write(text), soon());
  beforeEach(() => {
    [keys, screen, raw] = [new PassThrough(), "", false];
    vi.spyOn(process, "stdin", "get").mockReturnValue(Object.assign(keys, { setRawMode: (on: boolean) => void (raw = on) }) as never);
    vi.spyOn(process.stdout, "write").mockImplementation((text) => !!(screen += text));
    vi.spyOn(console, "log").mockImplementation((text) => void (screen += `${text}\n`));
    vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
    vi.spyOn(process, "kill").mockReturnValue(true);
    width(80);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    if (wide) Object.defineProperty(process.stdout, "columns", wide);
    else delete (process.stdout as { columns?: number }).columns;
  });

  it("shows nothing of the words, not even after Ctrl-Z", async () => {
    const typed = terminal().ask("0 of 12: ", true);
    await type("legal ");
    await type("\x1a");
    await type("winner\r");
    expect([await typed, screen, raw]).toEqual(["legal winner", "0 of 12: \n", true]);
    expect(process.kill).not.toHaveBeenCalled();
  });

  it("writes a question that is wider than the window only once", async () => {
    width(50);
    const [talk, question] = [terminal(), 'Type the number, "look" to look again, or only Enter to stop: '];
    const typed = talk.ask(question);
    await type("lookk");
    screen = "";
    await type("\x7f");
    // It goes up to the first of the two lines before it draws them again.
    expect(screen).toContain("\x1b[1A");
    await type("\r");
    expect(await typed).toBe("look");
    // The next one stays below what was said meanwhile.
    screen = "";
    void talk.ask(question);
    await soon();
    expect(screen).toContain(question);
    expect(screen).not.toContain("\x1b[1A");
  });

  it("says the last words to whoever presses Ctrl-C or closes the input, and nothing when there are none", async () => {
    for (const end of [() => type("\x03"), async () => (keys.end(), soon())]) {
      for (const words of ["It may still arrive.", null]) {
        [keys, screen] = [new PassThrough(), ""];
        vi.spyOn(process, "stdin", "get").mockReturnValue(keys as never);
        terminal().atStop!(() => words);
        await end();
        expect(screen).toBe(words ? `\n${words}\n` : "");
        expect(process.exit).toHaveBeenCalledWith(130);
      }
    }
  });
});
