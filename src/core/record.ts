import { type Hex, numberToHex } from "viem";
import type { PublicDeposit } from "./checks.ts";
import { CHAIN_ID, POOL, SERVICE_URLS } from "./config.ts";

/** Where the two outside services live; the fork test points these at its own server. */
export interface Services {
  asp: string;
  relayer: string;
}
export const LIVE: Services = SERVICE_URLS;

/** A deposit taken back in public. Everyone knows whose it was, so it hides nobody. */
export interface Ragequit {
  from: string;
  asset: string;
  shares: bigint;
  time: number;
  commitment: string;
}
/** Money that left the pool in private, relay fee included. The record does not say whose. */
export interface Spend {
  asset: string;
  shares: bigint;
  time: number;
}

type Row = Record<string, unknown>;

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
const seconds = (v: unknown): number => {
  const t = typeof v === "string" ? Date.parse(v) / 1000 : NaN;
  if (!(t > 0)) throw new Odd();
  return t;
};
const list = (v: unknown): Row[] => {
  if (!Array.isArray(v) || v.some((r) => typeof r !== "object" || r === null)) throw new Odd();
  return v as Row[];
};

function seed(rows: Row[], toBlock: bigint) {
  const leaves: Hex[] = [];
  for (const r of rows) {
    const i = Number(whole(r.leafIndex));
    if (i >= rows.length || leaves[i] !== undefined) throw new Error("The pool's public index is incomplete. Try again in a minute.");
    leaves[i] = numberToHex(whole(r.leaf));
  }
  return { toBlock, leaves };
}

/** Reads the index's answer. Anything missing or odd throws: a shorter list would make the privacy checks wrong. */
export function parsePublicRecord(x: unknown) {
  const snap = (typeof x === "object" && x !== null ? x : {}) as Row;
  if (snap.hasMore === true) throw new Error("The pool's public index is incomplete. Try again in a minute.");
  const toBlock = whole(snap.snapshotBlockNumber);
  const ragequits = list(snap.ragequits).map((r): Ragequit => ({ from: address(r.ragequitter), asset: address(r.asset), shares: whole(r.withdrawnValue), time: seconds(r.blockTimestamp), commitment: String(whole(r.commitment)) }));
  const back = new Set(ragequits.map((r) => r.commitment));
  return {
    stateLeaves: seed(list(snap.leaves), toBlock),
    keystoreLeaves: seed(list(snap.keystoreLeaves), toBlock),
    deposits: list(snap.deposits).map((d): PublicDeposit => {
      const commitment = String(whole(d.outputCommitment));
      return { from: address(d.depositAddress), asset: address(d.asset), shares: whole(d.depositedValue), time: seconds(d.blockTimestamp), commitment, takenBack: back.has(commitment) };
    }),
    ragequits,
    spends: list(snap.transacts).map((t): Spend => ({ asset: address(t.asset), shares: whole(t.withdrawnValue), time: seconds(t.blockTimestamp) })),
  };
}

/**
 * The pool's public record: both Merkle trees, so a session starts without
 * scanning the pool's whole history, and what went in and out, for the privacy
 * checks. The trees are not trusted: a wrong leaf gives a root the contract does
 * not know and the proof is refused.
 */
export async function fetchPublicRecord(services = LIVE) {
  const res = await fetch(`${services.asp}/${CHAIN_ID}/public/event-snapshot/payload?entrypoint=${POOL.entrypoint}`, { signal: AbortSignal.timeout(20_000) }).catch(() => null);
  if (!res?.ok) throw new Error("The pool's public index did not answer. Your money has not moved. Try again in a minute.");
  return parsePublicRecord(await res.json().catch(() => null));
}
