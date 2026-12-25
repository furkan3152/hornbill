/** The pool's whole past, read from BNB Chain itself: for the day when the pool's public index is down or wrong. */
import { type Abi, type Address, type Log, type PublicClient, parseEventLogs } from "viem";
import { tooOften, unanswered } from "../readable.ts";
import { KEYSTORE_START_BLOCK, POOL, POOL_START_BLOCK } from "./config.ts";

/** Blocks in one list. It starts with the longest, and a node that allows less gets shorter ones. */
const LONGEST = 5_000_000n;
const SHORTEST = 2_000n;
const TRIES = 5;

type Question = { address: Address; events: Abi; fromBlock: bigint; toBlock: bigint };

/**
 * Reads everything that the pool and its list of accounts ever wrote, once. The
 * SDK would ask for the pool's part three times over in pieces of 10,000 blocks,
 * which are thousands of questions. So it gets its answers out of memory, and only
 * what is newer comes from the node. `said` hears how much is read, in percent.
 */
export async function readHistory(client: PublicClient, said?: (percent: number) => void): Promise<PublicClient> {
  const head = await client.getBlockNumber();
  const past = new Map<string, Log[]>();
  const all = 2n * (head + 1n) - KEYSTORE_START_BLOCK - POOL_START_BLOCK;
  let [length, works, read, tenths] = [LONGEST, false, 0n, 0n];
  for (const [address, start] of [[POOL.keystore, KEYSTORE_START_BLOCK], [POOL.poolVault, POOL_START_BLOCK]] as const) {
    const logs: Log[] = [];
    for (let from: bigint = start, tries = 0; from <= head; ) {
      const to = from + length - 1n < head ? from + length - 1n : head;
      try {
        logs.push(...(await client.getLogs({ address, fromBlock: from, toBlock: to })));
        read += to - from + 1n;
        [from, tries, works] = [to + 1n, 0, true];
      } catch (e) {
        // Our own server refuses a shorter list just as well.
        if (tooOften(e)) throw unanswered(e);
        // A node refuses a list that is too long and one question too many in the same words. But a length that has worked is not too long.
        if (works && ++tries < TRIES) await new Promise((r) => setTimeout(r, tries * 1_000));
        else if (length / 5n >= SHORTEST) [length, tries, works] = [length / 5n, 0, false];
        else throw new Error("The pool's history could not be read from BNB Chain. Your money has not moved. Try again in a few minutes.", { cause: e });
      }
      for (; tenths < (read * 10n) / all; said?.(Number(tenths) * 10)) tenths++;
    }
    past.set(address.toLowerCase(), logs);
  }
  async function getLogs({ address, events, fromBlock, toBlock }: Question) {
    const known = past.get(address.toLowerCase())!.filter((l) => l.blockNumber! >= fromBlock && l.blockNumber! <= toBlock);
    const news = toBlock > head ? await client.getLogs({ address, events, fromBlock: fromBlock > head ? fromBlock : head + 1n, toBlock }) : [];
    return [...parseEventLogs({ abi: events, logs: known }), ...news];
  }
  return { ...client, getLogs } as unknown as PublicClient;
}
