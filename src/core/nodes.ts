/**
 * Who is asked about which wallet. Public nodes know the refill wallet and the
 * big one, our own server knows the small one, so that neither of them could
 * write down that they belong to the same person. A question that would tell
 * somebody about both sides is never asked.
 */
import { type Hex, type Log, type Transport, custom, encodeEventTopics, fallback, http, keccak256, parseEventLogs, toFunctionSelector } from "viem";
import { bsc } from "viem/chains";
import { poolAbi } from "./abi.ts";
import { POOL } from "./config.ts";
import { NAME } from "../name.ts";

/** An address, or a number the chain knows a note or a transaction by. */
export type Mark = string | bigint;

export class WouldLink extends Error {
  constructor() {
    super(`${NAME} stopped, because this step would have shown your two wallets together. Nothing was sent.`);
  }
}

/** A payment that this page has not made: another device has, or the page before it was loaded again. Whoever is asked about it learns whose it is, so the pool's public list has to show it first. */
export class NotYet extends Error {
  constructor() {
    super(`Your last payment is not on the pool's public list yet, so ${NAME} cannot see what is left. It looks again in a few seconds.`);
  }
}

/** As it stands inside a request. */
const plain = (m: Mark) => (typeof m === "string" && /^0x[0-9a-f]{40}$/i.test(m) ? m.slice(2).toLowerCase() : BigInt(m).toString(16).padStart(64, "0"));

/** Asks when a note was made: names one of this person's own notes. */
const NOTE = toFunctionSelector("commitments(uint256)");
/** Asks whether a note is spent, by a number that only its owner knows before it is. To ask would tie the two for good, so it is asked of nobody. */
const SPENT = toFunctionSelector("spentNullifiers(uint256)");
/** Money taken out in public. */
const [EXIT] = encodeEventTopics({ abi: poolAbi, eventName: "Ragequit" });
/** These name one transaction, and so everybody who is in it. */
const BY_HASH = ["eth_getTransactionReceipt", "eth_getTransactionByHash"];

export interface Ways {
  /** For the client that every read of the app goes through. */
  transport: Transport;
  /** These belong to the refill wallet, or to the big wallet that fills it and that money goes home to. What public nodes have heard of once stays with them. */
  home(...marks: Mark[]): void;
  /** These belong to the small wallet and to its refills. */
  away(...marks: Mark[]): void;
  /** A payment out of the pool belongs where the notes belong that it made. If this browser knows none of them, it stays unknown. */
  paid(hash: Hex, notes: readonly Mark[]): void;
  isHome(mark: Mark): boolean;
  /** Whether it is known on which side this belongs. */
  knows(mark: Mark): boolean;
  /** While this runs, questions without a name go to the public nodes too: the exact size of a deposit names it. */
  atHome<T>(work: () => Promise<T>): Promise<T>;
  /** The refill wallet is about to take its money out in public, which shows on the chain what is kept apart here. */
  inPublic(): void;
}

/** Milliseconds that a public node has for an answer, and how often all of them are asked in turn before a question is given up. */
const PATIENCE = 15_000;
const ROUNDS = 4;
/** An answer within this time comes over a quick line. */
const QUICK = 5_000;
export function ways(ours: string, nodes: readonly string[]): Ways {
  const homes = new Set<string>();
  const aways = new Set<string>();
  const server = http(ours, { timeout: 30_000 })({ chain: bsc });
  const line = [...nodes];
  /** On a slow line each node has the time of all its rounds in one piece. To ask again as impatiently would never bring an answer there. */
  let slow = false;
  const patience = () => (slow ? PATIENCE * ROUNDS : PATIENCE);
  const inLine = () => fallback(line.map((url) => http(url, { timeout: patience() })), { retryCount: slow ? 0 : ROUNDS - 1 })({ chain: bsc });
  let anyone = inLine();
  /** One that has let somebody wait to the end is asked last from then on. Otherwise every question would wait for it. */
  const waited = (asked: typeof anyone, since: number, answered: boolean) => {
    const took = Date.now() - since;
    if (asked !== anyone) return;
    if (slow && answered && took < QUICK) slow = false;
    else if (took < patience()) return;
    else {
      slow ||= !answered && took >= PATIENCE * ROUNDS;
      line.push(line.shift()!);
    }
    anyone = inLine();
  };
  let working = 0;
  let open = false;

  const home = (...marks: Mark[]) => marks.map(plain).forEach((m) => (homes.add(m), aways.delete(m)));
  const away = (...marks: Mark[]) => marks.map(plain).forEach((m) => homes.has(m) || aways.add(m));
  const isHome = (m: Mark) => homes.has(plain(m));
  const isAway = (m: Mark) => aways.has(plain(m));
  function paid(hash: Hex, notes: readonly Mark[]) {
    if (notes.some(isHome)) home(hash, ...notes);
    else if (notes.some(isAway)) away(hash, ...notes);
  }
  const names = (marks: Set<string>, text: string) => [...marks].some((m) => text.includes(m));

  function whom(method: string, params: unknown) {
    const text = JSON.stringify(params ?? []).toLowerCase();
    const { data, fromBlock, toBlock } = (params as { data?: string; fromBlock?: string; toBlock?: string }[] | undefined)?.[0] ?? {};
    const asks = String(data ?? "").slice(0, 10);
    if (asks === SPENT) throw new Error(`${NAME} was about to give away one of its own numbers, so it stopped. Nothing was sent.`);
    // The SDK confirms this person's own public exit by asking for its block, and the block tells whose it is.
    const ownExit = method === "eth_getLogs" && fromBlock !== undefined && fromBlock === toBlock && text.includes(EXIT);
    const near = method === "eth_sendRawTransaction" || ownExit || names(homes, text);
    const far = names(aways, text);
    if (near && far && !open) throw new WouldLink();
    if (near) return anyone;
    if (far) return server;
    if (asks === NOTE || BY_HASH.includes(method)) {
      if (!open) throw new NotYet();
      return anyone;
    }
    // Lists of all events name nobody, and public nodes refuse long ones.
    return working > 0 && method !== "eth_getLogs" ? anyone : server;
  }

  /** The newest deposits and payments, out of the pool's own events. */
  function learn(logs: unknown) {
    const ofPool = (logs as Log[]).filter((l) => l.address.toLowerCase() === POOL.poolVault.toLowerCase());
    for (const l of parseEventLogs({ abi: poolAbi, logs: ofPool })) {
      if (l.eventName === "Deposited") home(l.transactionHash, l.args.outputCommitment);
      if (l.eventName === "Transacted") paid(l.transactionHash, l.args.outputCommitments);
    }
  }

  const request = async ({ method, params }: { method: string; params?: unknown }) => {
    const way = whom(method, params);
    if (method === "eth_sendRawTransaction") home(keccak256((params as [Hex])[0]));
    const since = Date.now();
    const done = (answered: boolean) => way !== server && waited(way as typeof anyone, since, answered);
    const answer = await way.request({ method, params } as never).catch((e: unknown) => (done(false), Promise.reject(e)));
    done(true);
    if (method === "eth_getLogs") learn(answer);
    return answer;
  };

  return {
    transport: custom({ request }, { key: "ways", name: "Two sides", retryCount: 0 }),
    home,
    away,
    paid,
    isHome,
    knows: (m) => isHome(m) || isAway(m),
    async atHome(work) {
      working++;
      try {
        return await work();
      } finally {
        working--;
      }
    },
    inPublic: () => void (open = true),
  };
}
