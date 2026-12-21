import { type Hex, numberToHex } from "viem";
import type { PublicDeposit } from "./checks.ts";
import { CHAIN_ID, POOL, SERVICE_URLS } from "./config.ts";

/** Where the two outside services live; the fork test points these at its own server. */
export interface Services {
  asp: string;
  relayer: string;
}
export const LIVE: Services = SERVICE_URLS;

interface LeafRow {
  leaf: string;
  leafIndex: string;
}

/**
 * The pool's public record: both Merkle trees, so a session starts without
 * scanning the pool's whole history, and every deposit, for the privacy checks.
 * The trees are not trusted: a wrong leaf gives a root the contract does not
 * know and the proof is refused.
 */
export async function fetchPublicRecord(services = LIVE) {
  const res = await fetch(`${services.asp}/${CHAIN_ID}/public/event-snapshot/payload?entrypoint=${POOL.entrypoint}`, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`The pool's public index did not answer (${res.status}).`);
  const snap = (await res.json()) as {
    snapshotBlockNumber: string;
    leaves: LeafRow[];
    keystoreLeaves: LeafRow[];
    deposits: { depositAddress: string; outputCommitment: string; asset: string; depositedValue: string; blockTimestamp: string }[];
  };
  const seed = (rows: LeafRow[]) => {
    const leaves: Hex[] = [];
    for (const r of rows) leaves[Number(r.leafIndex)] = numberToHex(BigInt(r.leaf));
    if (leaves.length !== Object.keys(leaves).length) throw new Error("The pool's public index is incomplete. Try again in a minute.");
    return { toBlock: BigInt(snap.snapshotBlockNumber), leaves };
  };
  return {
    stateLeaves: seed(snap.leaves),
    keystoreLeaves: seed(snap.keystoreLeaves),
    deposits: snap.deposits.map((d): PublicDeposit => ({ from: d.depositAddress, asset: d.asset, shares: BigInt(d.depositedValue), time: Date.parse(d.blockTimestamp) / 1000, commitment: d.outputCommitment })),
  };
}
