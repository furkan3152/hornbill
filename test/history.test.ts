/** Reading the pool from BNB Chain alone, off nodes that each have their own idea of a long list. The chain is played here. */
import { type Address, type Hex, HttpRequestError, encodeAbiParameters, encodeEventTopics, parseAbi, toHex } from "viem";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { poolAbi } from "../src/core/abi.ts";
import { KEYSTORE_START_BLOCK, POOL, POOL_START_BLOCK } from "../src/core/config.ts";
import { readHistory } from "../src/core/history.ts";

const HEAD = POOL_START_BLOCK + 12_000_000n;
const ASSET = "0x6C17bE9c864254CA4b2d36223f31AdE94B4d64c2";
const joined = parseAbi(["event LeafInserted(uint256 leaf, uint256 root, uint256 leafIndex)"]);

/** One entry in the chain's log, as a node gives it out. */
const entry = (address: Address, blockNumber: bigint, topics: unknown, data: Hex) => ({ address, blockNumber, topics, data, logIndex: 0, transactionIndex: 0, transactionHash: toHex(blockNumber, { size: 32 }), blockHash: toHex(blockNumber, { size: 32 }), removed: false });
const deposit = (block: bigint, note: bigint) => entry(POOL.poolVault, block, encodeEventTopics({ abi: poolAbi, eventName: "Deposited", args: { asset: ASSET, caller: ASSET } }), encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [note, 5n]));
const exit = (block: bigint, note: bigint) => entry(POOL.poolVault, block, encodeEventTopics({ abi: poolAbi, eventName: "Ragequit", args: { ragequitter: ASSET, asset: ASSET } }), encodeAbiParameters(Array(4).fill({ type: "uint256" }), [5n, note, 1n, 2n]));
const leaf = (block: bigint, n: bigint) => entry(POOL.keystore, block, encodeEventTopics({ abi: joined, eventName: "LeafInserted" }), encodeAbiParameters(Array(3).fill({ type: "uint256" }), [n, 9n, n]));

let chain: ReturnType<typeof entry>[];
let asked: { address: string; from: bigint; to: bigint }[];
/** Why the node refuses this one, or null. */
let refuses: (blocks: bigint) => string | null;
const client = {
  getBlockNumber: async () => HEAD,
  getLogs: async ({ address, fromBlock, toBlock }: { address: Address; fromBlock: bigint; toBlock: bigint }) => {
    asked.push({ address, from: fromBlock, to: toBlock });
    const no = refuses(toBlock - fromBlock + 1n);
    if (no) throw no.includes("too often") ? new HttpRequestError({ url: "https://node.test", status: 429, details: JSON.stringify({ error: no }) }) : new Error(no);
    return chain.filter((l) => l.address === address && l.blockNumber >= fromBlock && l.blockNumber <= toBlock);
  },
  readContract: async () => "still here",
};
const read = (said?: (percent: number) => void) => readHistory(client as never, said);
const notes = (logs: unknown[]) => (logs as { eventName: string; args: { commitment?: bigint; outputCommitment?: bigint } }[]).map((l) => `${l.eventName} ${l.args.outputCommitment ?? l.args.commitment}`);
const events = (...names: string[]) => poolAbi.filter((x) => x.type === "event" && names.includes(x.name));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  [asked, refuses] = [[], () => null];
  chain = [leaf(KEYSTORE_START_BLOCK, 1n), leaf(HEAD - 5n, 2n), deposit(POOL_START_BLOCK, 11n), exit(POOL_START_BLOCK + 9_000_000n, 11n), deposit(HEAD, 12n)];
});
afterEach(() => void vi.useRealTimers());
/** Lets every pause pass at once. */
const quickly = async <T>(work: Promise<T>) => {
  let done = false;
  void work.catch(() => {}).finally(() => (done = true));
  while (!done) await vi.advanceTimersByTimeAsync(1_000);
  return work;
};

it("reads each contract's whole past once, and answers everything about it from then on", async () => {
  const past = await quickly(read());
  const lists = asked.length;
  expect(lists).toBeLessThan(10);
  for (const [address, start] of [[POOL.keystore, KEYSTORE_START_BLOCK], [POOL.poolVault, POOL_START_BLOCK]] as const) {
    const mine = asked.filter((q) => q.address === address);
    // Nothing is left out and nothing is asked twice.
    expect(mine[0]!.from).toBe(start);
    expect(mine.at(-1)!.to).toBe(HEAD);
    mine.slice(1).forEach((q, i) => expect(q.from).toBe(mine[i]!.to + 1n));
  }
  const pool = (names: string[], fromBlock: bigint, toBlock: bigint) => past.getLogs({ address: POOL.poolVault, events: events(...names), fromBlock, toBlock } as never);
  expect(notes(await pool(["Deposited"], POOL_START_BLOCK, HEAD))).toEqual(["Deposited 11", "Deposited 12"]);
  expect(notes(await pool(["Deposited", "Ragequit"], POOL_START_BLOCK + 1n, HEAD - 1n))).toEqual(["Ragequit 11"]);
  const leaves = await past.getLogs({ address: POOL.keystore, events: joined, fromBlock: KEYSTORE_START_BLOCK, toBlock: HEAD } as never);
  expect(leaves.map((l) => (l as unknown as { args: { leaf: bigint } }).args.leaf)).toEqual([1n, 2n]);
  expect(asked.length).toBe(lists);
  expect(await past.readContract({} as never)).toBe("still here");
});

it("asks the node for what came after", async () => {
  const past = await quickly(read());
  asked = [];
  chain.push(deposit(HEAD + 3n, 13n));
  const all = await past.getLogs({ address: POOL.poolVault, events: events("Deposited"), fromBlock: HEAD - 1n, toBlock: HEAD + 5n } as never);
  expect((all as unknown as { blockNumber: bigint }[]).map((l) => l.blockNumber)).toEqual([HEAD, HEAD + 3n]);
  await past.getLogs({ address: POOL.poolVault, events: events("Deposited"), fromBlock: HEAD + 3n, toBlock: HEAD + 5n } as never);
  expect(asked.map((q) => [q.from, q.to])).toEqual([[HEAD + 1n, HEAD + 5n], [HEAD + 3n, HEAD + 5n]]);
});

it("takes shorter lists at once when the node refuses long ones, and waits when it only answers too many", async () => {
  // 50,000 blocks at most, and every twentieth question comes too soon.
  let n = 0;
  refuses = (blocks) => (blocks > 50_000n || ++n % 20 === 0 ? "limit exceeded" : null);
  const heard: number[] = [];
  const past = await quickly(read((percent) => heard.push(percent)));
  expect(notes(await past.getLogs({ address: POOL.poolVault, events: events("Deposited", "Ragequit"), fromBlock: POOL_START_BLOCK, toBlock: HEAD } as never))).toEqual(["Deposited 11", "Ragequit 11", "Deposited 12"]);
  // It finds out what the node allows with a handful of questions, and stays there.
  const refused = asked.filter((q) => q.to - q.from >= 50_000n);
  expect(refused.length).toBeLessThan(6);
  const longest = asked.map((q) => q.to - q.from + 1n).filter((b) => b <= 50_000n).reduce((a, b) => (a > b ? a : b));
  expect(asked.length).toBeLessThan(Number((24_300_000n / longest) * 12n) / 10);
  expect(heard).toEqual([10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
});

it("gives up when the node gives out no old lists at all", async () => {
  refuses = () => "header not found";
  await expect(quickly(read())).rejects.toThrow("The pool's history could not be read from BNB Chain. Your money has not moved.");
  expect(asked.length).toBeLessThan(10);
});

it("stops at once when our own server gives no more today, and says until when", async () => {
  // It would refuse a shorter list just as well.
  let n = 0;
  refuses = () => (++n > 3 ? "Your network has asked BNB Chain too often today. Try again tomorrow." : null);
  await expect(quickly(read())).rejects.toThrow("Your network has asked BNB Chain too often today. Try again tomorrow. Your money has not moved.");
  expect(asked).toHaveLength(4);
});
