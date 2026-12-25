import { type Hex, createPublicClient, encodeAbiParameters, encodeEventTopics, encodeFunctionData, erc20Abi, keccak256, numberToHex, parseAbi } from "viem";
import { bsc } from "viem/chains";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { poolAbi } from "../src/core/abi.ts";
import { POOL, PP_USDT, USDT } from "../src/core/config.ts";
import { WouldLink, ways } from "../src/core/nodes.ts";
import { readable } from "../src/readable.ts";

const OURS = "https://ours.test/api/rpc";
const NODES = ["https://one.test", "https://two.test"];
const REFILL = "0x00000000000000000000000000000000000000D1";
const SMALL = "0x00000000000000000000000000000000000000A1";
const vaultAbi = parseAbi(["function commitments(uint256) view returns (uint256)", "function spentNullifiers(uint256) view returns (uint256)"]);
const share = parseAbi(["function previewDeposit(uint256) view returns (uint256)"]);

/** Every request, and who got it. */
let heard: { at: string; method: string; text: string }[];
let down: Set<string>;
/** What the pool wrote down lately. */
let written: object[];
beforeEach(() => {
  heard = [];
  down = new Set();
  written = [];
  vi.stubGlobal("fetch", async (url: string | URL | Request, i?: RequestInit) => {
    const at = String(url instanceof Request ? url.url : url).replace(/\/$/, "");
    const body = i?.body ? String(i.body) : await (url as Request).text();
    const { id, method } = JSON.parse(body) as { id: number; method: string };
    heard.push({ at, method, text: body.toLowerCase() });
    if (down.has(at)) return new Response("busy", { status: 503 });
    return Response.json({ jsonrpc: "2.0", id, result: method === "eth_getLogs" ? written : numberToHex(5, { size: 32 }) });
  });
});
afterEach(() => void vi.unstubAllGlobals());

function open() {
  const w = ways(OURS, NODES);
  w.home(REFILL);
  w.away(SMALL);
  const chain = createPublicClient({ chain: bsc, transport: w.transport });
  const ask = (address: `0x${string}`, data: Hex) => chain.call({ to: address, data });
  return { w, chain, ask, balance: (of: string) => chain.readContract({ address: USDT, abi: erc20Abi, functionName: "balanceOf", args: [of as Hex] }) };
}
const who = () => heard.map((h) => h.at);

it("waits only once for a public node that never answers, and asks it last from then on", async () => {
  vi.useFakeTimers();
  try {
    const usual = fetch;
    vi.stubGlobal("fetch", (url: string | URL | Request, i?: RequestInit) => {
      const signal = i?.signal ?? (url as Request).signal;
      if (!down.has(String(url instanceof Request ? url.url : url).replace(/\/$/, ""))) return usual(url, i);
      heard.push({ at: NODES[0]!, method: "", text: "" });
      return new Promise((_, no) => signal.addEventListener("abort", () => no(signal.reason ?? new Error("aborted"))));
    });
    down = new Set([NODES[0]!]);
    const { balance } = open();
    const [first, meanwhile] = [balance(REFILL), balance(REFILL)];
    await vi.advanceTimersByTimeAsync(15_100);
    expect(await Promise.all([first, meanwhile])).toEqual([5n, 5n]);
    heard = [];
    expect(await balance(REFILL)).toBe(5n);
    expect(who()).toEqual([NODES[1]]);
    // One that says no at once keeps its place, for it costs no time.
    down = new Set();
    await balance(REFILL);
    expect(who()).toEqual([NODES[1], NODES[1]]);
  } finally {
    vi.useRealTimers();
  }
});

describe("a line on which every answer takes long", () => {
  /** Milliseconds that an answer takes. */
  let slow: number;
  beforeEach(() => {
    vi.useFakeTimers();
    const usual = fetch;
    vi.stubGlobal("fetch", async (url: string, i: RequestInit) => {
      const answer = await usual(url, i);
      return new Promise((ok, no) => {
        setTimeout(ok, down.has(url) ? 1e9 : slow, answer);
        i.signal!.addEventListener("abort", () => no(i.signal!.reason));
      });
    });
  });
  afterEach(() => void vi.useRealTimers());
  /** What became of a question after so many seconds, and how many were asked for that. */
  const after = async (seconds: number, asked: Promise<unknown>) => {
    heard = [];
    let end: unknown = "still waiting";
    asked.then((n) => (end = n), () => (end = "no answer"));
    await vi.advanceTimersByTimeAsync(seconds * 1000);
    return [end, heard.length];
  };

  it("gets more time once no public node has answered in time, until answers are quick again", async () => {
    const { balance } = open();
    slow = 20_000;
    // Four rounds of two nodes, 15 seconds each, and the pauses between the rounds.
    expect(await after(119, balance(REFILL))).toEqual(["still waiting", 8]);
    await vi.advanceTimersByTimeAsync(3_000);
    for (let i = 0; i < 3; i++) expect(await after(21, balance(REFILL))).toEqual([5n, 1]);
    // It is no longer wait than before when they do not answer at all.
    slow = 1e9;
    expect(await after(121, balance(REFILL))).toEqual(["no answer", 2]);
    // One answer that comes just in time says little about the next.
    slow = 14_000;
    expect(await after(15, balance(REFILL))).toEqual([5n, 1]);
    slow = 20_000;
    expect(await after(21, balance(REFILL))).toEqual([5n, 1]);
    slow = 100;
    expect(await after(1, balance(REFILL))).toEqual([5n, 1]);
    down = new Set([who()[0]!]);
    expect(await after(16, balance(REFILL))).toEqual([5n, 2]);
  });
  it("does not make a transaction go out in any other form than the signed one", async () => {
    const { chain } = open();
    slow = 1e9;
    const send = () => chain.sendRawTransaction({ serializedTransaction: "0x02ab" });
    expect(await after(122, send())).toEqual(["no answer", 8]);
    expect(new Set(heard.map((h) => JSON.parse(h.text).params[0]))).toEqual(new Set(["0x02ab"]));
    // Nobody offers it again but the one who has asked for that.
    expect(await after(300, Promise.resolve())).toEqual([undefined, 0]);
    slow = 20_000;
    expect(await after(21, send())).toEqual([expect.stringMatching(/^0x/), 1]);
  });
});

describe("who is asked", () => {
  it("public nodes about the refill wallet, our server about the small wallet and everything else", async () => {
    const { chain, balance } = open();
    await balance(REFILL);
    await chain.getBalance({ address: REFILL });
    await chain.getTransactionCount({ address: REFILL });
    expect(who()).toEqual([NODES[0], NODES[0], NODES[0]]);
    heard = [];
    await balance(SMALL);
    await chain.getBlockNumber({ cacheTime: 0 });
    await chain.getLogs({ address: POOL.poolVault, fromBlock: 1n, toBlock: 2n });
    expect(who()).toEqual([OURS, OURS, OURS]);
  });
  it("the public nodes about the public exits of one block, because the SDK looks up only this person's own like that", async () => {
    const { chain } = open();
    const [exits] = poolAbi.filter((x) => x.type === "event" && x.name === "Ragequit");
    const at = (fromBlock: bigint, toBlock: bigint, events?: unknown[]) => chain.getLogs({ address: POOL.poolVault, fromBlock, toBlock, events } as never);
    await at(5n, 5n, [exits]);
    await at(5n, 6n, [exits]);
    // Whatever else is new since the last look may lie in one block too. That names nobody, and not every public node gives out lists.
    await at(5n, 5n);
    expect(who()).toEqual([NODES[0], OURS, OURS]);
  });
  it("the public nodes about an address that was looked up as a small wallet and then turned out to be a big one", async () => {
    const { w, balance } = open();
    const both = "0x00000000000000000000000000000000000000C1";
    w.away(both);
    await balance(both);
    w.home(both);
    await balance(both);
    // They have heard of it now, so it stays with them.
    w.away(both);
    await balance(both);
    expect(who()).toEqual([OURS, NODES[0], NODES[0]]);
  });
  it("the public nodes about a transaction the refill wallet signed, from then on", async () => {
    const { chain } = open();
    const raw = "0x02aabb";
    await chain.request({ method: "eth_sendRawTransaction", params: [raw] });
    await chain.request({ method: "eth_getTransactionReceipt", params: [keccak256(raw)] });
    expect(who()).toEqual([NODES[0], NODES[0]]);
  });
  it("the next public node when one is down, and never our server instead", async () => {
    const { balance } = open();
    down.add(NODES[0]!);
    await balance(REFILL);
    expect(who()).toEqual(NODES);
    down.add(NODES[1]!);
    heard = [];
    await expect(balance(REFILL)).rejects.toThrow();
    expect(who()).not.toContain(OURS);
  });
  it("nobody, when one question would name both wallets", async () => {
    const { w, chain } = open();
    const both = encodeFunctionData({ abi: erc20Abi, functionName: "allowance", args: [REFILL, SMALL] });
    const e = await chain.call({ to: USDT, data: both }).catch((x) => x);
    expect(readable(e)).toContain("would have shown your two wallets together");
    expect(e.walk((x: unknown) => x instanceof WouldLink)).toBeTruthy();
    // Nor may the refill wallet ever pay the small one itself: that stays on the chain for good.
    const pays = `0x02${SMALL.slice(2)}00` as Hex;
    await expect(chain.request({ method: "eth_sendRawTransaction", params: [pays] })).rejects.toThrow("two wallets together");
    expect(heard).toEqual([]);
    expect(w.isHome(REFILL.toLowerCase())).toBe(true);
    expect(w.isHome(SMALL)).toBe(false);
  });
});

describe("what gives a wallet away without its address", () => {
  const read = (name: "commitments" | "spentNullifiers", n: bigint) => encodeFunctionData({ abi: vaultAbi, functionName: name, args: [n] });
  it("the note of a deposit is asked for where the refill wallet is known, one left over by a refill where the small wallet is", async () => {
    const { w, ask } = open();
    w.home("123456789012345678901234567890");
    w.away(77n, "0x4e");
    await ask(POOL.poolVault, read("commitments", 123456789012345678901234567890n));
    await ask(POOL.poolVault, read("commitments", 77n));
    await ask(POOL.poolVault, read("commitments", 78n));
    expect(who()).toEqual([NODES[0], OURS, OURS]);
    expect(w.knows(77n)).toBe(true);
    expect(w.knows(79n)).toBe(false);
  });
  it("a note or a transaction that belongs to neither side yet is not asked for", async () => {
    const { ask, chain } = open();
    const e = await ask(POOL.poolVault, read("commitments", 555n)).catch((x) => x);
    expect(readable(e)).toContain("not on the pool's public list yet");
    for (const method of ["eth_getTransactionReceipt", "eth_getTransactionByHash"] as const) await expect(chain.request({ method, params: [numberToHex(99, { size: 32 })] } as never)).rejects.toThrow();
    expect(heard).toEqual([]);
  });
  it("money that went home is asked for where the refill wallet is known, a refill where the small wallet is, and one of another device nowhere", async () => {
    const { w, ask, chain } = open();
    const [home, refill, deposit, other] = [1n, 2n, 3n, 4n].map((n) => numberToHex(n, { size: 32 })) as [Hex, Hex, Hex, Hex];
    const event = (transactionHash: Hex, topics: unknown, data: Hex) => ({ address: POOL.poolVault, topics, data, transactionHash, blockNumber: "0x5", blockHash: numberToHex(9, { size: 32 }), logIndex: "0x0", transactionIndex: "0x0", removed: false });
    const numbers = [{ type: "uint256[]" }, { type: "uint256[]" }, { type: "uint256" }] as const;
    const paid = (hash: Hex, made: bigint) => event(hash, encodeEventTopics({ abi: poolAbi, eventName: "Transacted", args: { asset: PP_USDT, caller: SMALL } }), encodeAbiParameters(numbers, [[made], [4n], 5n]));
    const put = event(deposit, encodeEventTopics({ abi: poolAbi, eventName: "Deposited", args: { asset: PP_USDT, caller: PP_USDT } }), encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [92n, 5n]));
    written = [paid(home, 90n), paid(refill, 91n), put, paid(other, 93n)];
    // The browser knew these notes before anybody else did: it made the proofs.
    w.home(90n);
    w.away(91n);
    await chain.getLogs({ address: POOL.poolVault, fromBlock: 1n, toBlock: 2n });
    heard = [];
    for (const n of [90n, 91n, 92n]) await ask(POOL.poolVault, read("commitments", n));
    for (const hash of [home, refill, deposit]) await chain.request({ method: "eth_getTransactionReceipt", params: [hash] });
    expect(who()).toEqual([NODES[0], OURS, NODES[0], NODES[0], OURS, NODES[0]]);
    // It may be a refill or money that went home, and only the other device knows.
    heard = [];
    await expect(ask(POOL.poolVault, read("commitments", 93n))).rejects.toThrow();
    await expect(chain.request({ method: "eth_getTransactionReceipt", params: [other] })).rejects.toThrow();
    expect(heard).toEqual([]);
  });
  it("the size of a deposit is asked for where the refill wallet is known", async () => {
    const { w, chain, ask } = open();
    const size = encodeFunctionData({ abi: share, functionName: "previewDeposit", args: [99_123456n] });
    await ask(PP_USDT, size);
    await w.atHome(async () => {
      await ask(PP_USDT, size);
      await chain.getGasPrice();
      // These say nothing about anyone, and public nodes refuse long ones.
      await chain.getLogs({ address: POOL.keystore, fromBlock: 1n, toBlock: 9000n });
    });
    await ask(PP_USDT, size);
    expect(who()).toEqual([OURS, NODES[0], NODES[0], OURS, OURS]);
  });
  it("the number that shows a note as spent is asked for nowhere: before it is spent only its owner knows it", async () => {
    const { w, ask } = open();
    w.home(10n);
    w.inPublic();
    for (const n of [9n, 10n]) await expect(ask(POOL.poolVault, read("spentNullifiers", n))).rejects.toThrow();
    expect(heard).toEqual([]);
  });
  it("goes back to our server also when the work at the refill wallet failed", async () => {
    const { w, chain } = open();
    await expect(w.atHome(async () => { throw new Error("stopped"); })).rejects.toThrow("stopped");
    await chain.getGasPrice();
    expect(who()).toEqual([OURS]);
  });
});

/** The way out in public after a refill: its transaction names the refill wallet and the note that the refill left over. If that stays forbidden, the money cannot leave when 0xbow is gone. */
it("asks the public nodes about both sides, and about notes that nobody knows, only once the money leaves in public", async () => {
  const w = ways(OURS, [NODES[0]!]);
  w.home(REFILL);
  const LEFT = 0xabcdef0123456789n;
  w.away(SMALL, LEFT);
  const chain = createPublicClient({ chain: bsc, transport: w.transport });
  const both = () => chain.call({ to: USDT, data: encodeFunctionData({ abi: erc20Abi, functionName: "allowance", args: [REFILL, SMALL] }) });
  const exit = () => chain.request({ method: "eth_sendRawTransaction", params: [`0x02${LEFT.toString(16).padStart(64, "0")}` as Hex] });
  const unknown = () => chain.call({ to: POOL.poolVault, data: encodeFunctionData({ abi: parseAbi(["function commitments(uint256) view returns (uint256)"]), functionName: "commitments", args: [555n] }) });
  const receipt = () => chain.request({ method: "eth_getTransactionByHash", params: [numberToHex(99, { size: 32 })] } as never);
  for (const ask of [both, exit, unknown, receipt]) await expect(ask()).rejects.toThrow();
  expect(heard).toEqual([]);
  w.inPublic();
  for (const ask of [both, exit, unknown, receipt]) await ask();
  expect(heard.map((h) => h.at)).toEqual(Array(4).fill(NODES[0]));
  // What names the small wallet alone still goes to our server, and never to the nodes that know the refill wallet.
  heard = [];
  await chain.getBalance({ address: SMALL });
  expect(heard.map((h) => h.at)).toEqual([OURS]);
});

it("puts a payment on the side of the one note of it that this browser knows, whatever else it made", async () => {
  const w = ways(OURS, NODES);
  w.home(REFILL, 5n);
  w.away(SMALL, 6n);
  const [one, two] = [numberToHex(101, { size: 32 }), numberToHex(102, { size: 32 })];
  w.paid(one, [900n, 5n]);
  w.paid(two, [901n, 6n]);
  expect([w.isHome(one), w.isHome(900n), w.isHome(two), w.knows(two), w.knows(901n), w.isHome(901n)]).toEqual([true, true, false, true, true, false]);
  w.paid(numberToHex(103, { size: 32 }), [902n]);
  expect(w.knows(902n)).toBe(false);
});
