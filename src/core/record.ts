import type { Hex } from "viem";
import { ASP_URL, CHAIN_ID, POOL, RELAYER_URL } from "./config.ts";

/** Where 0xbow's two services are asked. */
export interface Services {
  /** The pool's public index. */
  asp: string;
  /** The relayer, for refills. */
  relayer: string;
  /** The same relayer, for money that goes home. */
  home: string;
}
/** For whoever runs this on a computer of their own. The page asks through Hornbill's server: see `servicesAt`. */
export const LIVE: Services = { asp: ASP_URL, relayer: RELAYER_URL, home: RELAYER_URL };

export interface PublicDeposit {
  from: string;
  asset: string;
  shares: bigint;
  time: number;
  /** The note this deposit made. */
  commitment: string;
  /** Taken back in public, so it paid for nothing. */
  takenBack: boolean;
}
/** A deposit taken back in public. Everyone knows whose it was, so it hides nobody. */
export interface Ragequit {
  from: string;
  asset: string;
  shares: bigint;
  time: number;
  commitment: string;
  /** The number that shows the note as spent. Before that only its owner can work it out. */
  nullifier: string;
}
/** Money that left the pool in private, relay fee included. The record does not say whose. */
export interface Spend {
  asset: string;
  shares: bigint;
  time: number;
  /** The notes it made: what was left over of the money it was paid with, and whatever somebody got inside the pool. */
  outputs: string[];
}
/** With what names it on the chain. Only whoever paid can tell from these numbers that it was theirs. */
export interface PublicSpend extends Spend {
  hash: Hex;
  nullifiers: string[];
}

export type Row = Record<string, unknown>;

class Odd extends Error {
  constructor() {
    super("The pool's public index answered with something unexpected, so nothing was done. Your money has not moved. Try again in a minute.");
  }
}

const whole = (v: unknown): bigint => {
  if (typeof v !== "string" || !/^\d{1,78}$/.test(v)) throw new Odd();
  return BigInt(v);
};
const address = (v: unknown): string => {
  if (typeof v !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(v)) throw new Odd();
  return v.toLowerCase();
};
const hash = (v: unknown): Hex => {
  if (typeof v !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(v)) throw new Odd();
  return v.toLowerCase() as Hex;
};
const seconds = (v: unknown): number => {
  const t = typeof v === "string" ? Date.parse(v) / 1000 : NaN;
  if (!(t > 0)) throw new Odd();
  return t;
};
const numbers = (v: unknown): string[] => {
  if (!Array.isArray(v)) throw new Odd();
  return v.map((x) => String(whole(x)));
};
const list = (v: unknown): Row[] => {
  if (!Array.isArray(v) || v.some((r) => typeof r !== "object" || r === null)) throw new Odd();
  return v as Row[];
};

const newer = (r: Row) => String(r.eventType).endsWith("updated");
/** A tree's leaves in their order. An account that changes its keys gets a second row, which replaces its first one. */
function seed(rows: Row[], toBlock: bigint) {
  const first = rows.filter((r) => !newer(r));
  const later = rows.filter(newer).sort((a, b) => Number(whole(a.blockNumber) - whole(b.blockNumber)));
  const leaves: Hex[] = [];
  for (const r of [...first, ...later]) {
    const i = Number(whole(r.leafIndex));
    if (i >= first.length || (leaves[i] !== undefined) !== newer(r)) throw new Error("The pool's public index is incomplete. Try again in a minute.");
    // All 64 digits, as the SDK writes its own: it looks for an account or a note by comparing texts.
    leaves[i] = `0x${whole(r.leaf).toString(16).padStart(64, "0")}`;
  }
  return { toBlock, leaves };
}

/**
 * The index can be behind the block that it names: by six minutes on 27 August
 * 2026. So its last quarter of an hour does not count as complete, and the chain
 * is read for it as well.
 */
const OVERLAP = 2_000n;

/** Reads the index's answer. Anything missing or odd throws: a shorter list would make the privacy checks wrong. */
export function parsePublicRecord(x: unknown) {
  const snap = (typeof x === "object" && x !== null ? x : {}) as Row;
  if (snap.hasMore === true) throw new Error("The pool's public index is incomplete. Try again in a minute.");
  const toBlock = whole(snap.snapshotBlockNumber) - OVERLAP;
  const ragequits = list(snap.ragequits).map((r): Ragequit => ({ from: address(r.ragequitter), asset: address(r.asset), shares: whole(r.withdrawnValue), time: seconds(r.blockTimestamp), commitment: String(whole(r.commitment)), nullifier: String(whole(r.nullifierHash)) }));
  const back = new Set(ragequits.map((r) => r.commitment));
  return {
    toBlock,
    stateLeaves: seed(list(snap.leaves), toBlock),
    keystoreLeaves: seed(list(snap.keystoreLeaves), toBlock),
    deposits: list(snap.deposits).map((d): PublicDeposit => {
      const commitment = String(whole(d.outputCommitment));
      return { from: address(d.depositAddress), asset: address(d.asset), shares: whole(d.depositedValue), time: seconds(d.blockTimestamp), commitment, takenBack: back.has(commitment) };
    }),
    ragequits,
    spends: list(snap.transacts).map((t): PublicSpend => ({ asset: address(t.asset), shares: whole(t.withdrawnValue), time: seconds(t.blockTimestamp), outputs: numbers(t.outputCommitments), hash: hash(t.txHash), nullifiers: numbers(t.nullifierHashes) })),
  };
}

/**
 * The pool's public record: both Merkle trees, so a session starts without
 * scanning the pool's whole history, and what went in and out, for the privacy
 * checks. The trees are not trusted: a wrong leaf gives a root the contract does
 * not know and the proof is refused.
 */
export type PublicRecord = ReturnType<typeof parsePublicRecord>;

/** Our own server gives out no more for now, and says until when. */
export class TooOften extends Error {}
/** The last good answer to each question, only for as long as the page is open: a tag on the disk would let our server know this browser again. */
const copies = new Map<string, { tag: string; text: string }>();
/**
 * Asks the index for a list. Null: it refused. Our own server gives each list a tag,
 * and sends no list to whoever shows the tag of the newest one: only the block that
 * it reaches by now. Without that block the older one stays, which is right as well.
 * The chain is then read from there on.
 */
export async function askIndex(url: string): Promise<Row | null> {
  const known = copies.get(url);
  const res = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", headers: known ? { "if-none-match": known.tag } : {}, signal: AbortSignal.timeout(20_000) });
  if (known && res.status === 304) {
    const block = res.headers.get("x-snapshot-block");
    return { ...JSON.parse(known.text), ...(block && { snapshotBlockNumber: block }) };
  }
  // Our own server's refusal. One of 0xbow comes through without this header.
  if (res.status === 429 && res.headers.has("retry-after")) {
    const { error } = (await res.json().catch(() => ({}))) as { error?: string };
    if (error) throw new TooOften(error);
  }
  if (!res.ok) return null;
  const text = await res.text();
  const said = JSON.parse(text) as Row;
  const tag = res.headers.get("etag");
  if (tag) copies.set(url, { tag, text });
  return said;
}

const SECTIONS = ["deposits", "transacts", "ragequits", "leaves", "keystoreLeaves", "notes"];
/** One page holds 5,000 rows of each kind. */
const MOST_PAGES = 50;
/** The index's answer as it came. A long one comes in pages: each starts behind the block that the page before it reached. */
async function readPages({ asp }: Services): Promise<Row> {
  const page = async (since?: bigint): Promise<Row> => {
    const said = await askIndex(`${asp}/${CHAIN_ID}/public/event-snapshot/payload?entrypoint=${POOL.entrypoint}${since === undefined ? "" : `&sinceBlock=${since}`}`).catch((e) => {
      if (e instanceof TooOften) throw new Error(`${e.message} Your money has not moved.`);
      return null;
    });
    if (!said) throw new Error("The pool's public index did not answer. Your money has not moved. Try again in a minute.");
    return said;
  };
  let all = await page();
  for (let i = 1; all?.hasMore === true && i < MOST_PAGES; i++) {
    const since = whole(all.snapshotBlockNumber);
    const next = await page(since);
    if (whole(next?.snapshotBlockNumber) <= since) break;
    all = { ...next, ...Object.fromEntries(SECTIONS.map((s) => [s, [...list(all[s]).filter((r) => whole(r.blockNumber) <= since), ...list(next[s])]])) };
  }
  return all;
}
export const fetchPublicRecord = async (services: Services): Promise<PublicRecord> => parsePublicRecord(await readPages(services));

/** Everybody's deposits that the pool has refused, and those whose owner it wants to know more from: each by the hash of its label. */
export interface Screening {
  refused: ReadonlySet<bigint>;
  asks: ReadonlySet<bigint>;
}
/**
 * Both lists are read whole. The index would also answer about a single deposit,
 * but whoever hears that question knows whose deposit it is. It would go through
 * our own server, which knows the small wallet.
 */
async function readScreening({ asp }: Services): Promise<Screening> {
  const labels = async (kind: string) => new Set(numbers((await askIndex(`${asp}/labels/${kind}?chainId=${CHAIN_ID}&entrypoint=${POOL.entrypoint}`))?.labels).map(BigInt));
  const [refused, asks] = await Promise.all([labels("rejected"), labels("poi-required")]);
  return { refused, asks };
}

export interface Look {
  record: PublicRecord;
  /** Null when it could not be read. It is asked for every time, so nobody can tell who is waiting for it. */
  screening: Screening | null;
  /** The same as `record`, as the SDK reads it. */
  raw: Row & { notes: Row[] };
}
export async function lookAtIndex(services: Services): Promise<Look> {
  const [all, screening] = await Promise.all([readPages(services), readScreening(services).catch(() => null)]);
  const record = parsePublicRecord(all);
  return { record, screening, raw: { ...all, notes: list(all.notes), snapshotBlockNumber: String(record.toBlock) } };
}
