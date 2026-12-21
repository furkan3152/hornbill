/**
 * Wires the Privacy Pools v2 SDK for BNB Chain. Everything here runs on the
 * user's device: key derivation, note state and proofs.
 */
import {
  APP_IDENTIFIER,
  CryptoService,
  type EvmPoolSession,
  LiFiSwapQuoteProvider,
  PoolSessionBuilder,
  type PoolSessionBuilderConfig,
  type ProtocolKeys,
  type RelayerChainDetails,
  relayerInfoFromDetails,
} from "@0xbow/privacy-pools-v2-sdk";
import { type Address, type Hex, keccak256, numberToHex, toBytes } from "viem";
import type { PublicDeposit } from "./checks.ts";
import { CHAIN_ID, POOL, POOL_START_BLOCK, SERVICE_URLS } from "./config.ts";

/** The payload the SDK docs prescribe, so the same wallet yields the same account in any Privacy Pools app. */
export function derivationPayload(address: Address) {
  return {
    domain: {
      name: "Standardized Secret Derivation",
      version: "1",
      verifyingContract: "0x0000000000000000000000000000000000000000",
      salt: keccak256(toBytes(APP_IDENTIFIER)),
    },
    types: {
      SecretDerivation: [
        { name: "purpose", type: "string" },
        { name: "addressHash", type: "bytes32" },
      ],
    },
    primaryType: "SecretDerivation",
    message: {
      purpose:
        "This signature is used to deterministically derive application-specific secrets from your master seed. It is not a transaction and will not cost any gas.",
      addressHash: keccak256(toBytes(address)),
    },
  } as const;
}

export function deriveKeys(address: Address, signature: Hex): ProtocolKeys {
  const keys = new CryptoService().deriveKeysFromSignature({
    signature,
    signerAddress: address,
    addressHash: derivationPayload(address).message.addressHash,
    revocableKeyIndex: "0x0",
  });
  return { ...keys, revocableKeyIndex: "0x0" };
}

/** Where the two outside services live; the fork test points these at its own server. */
export interface Services {
  asp: string;
  relayer: string;
}
export const LIVE: Services = SERVICE_URLS;

export async function fetchRelayerDetails(services = LIVE): Promise<RelayerChainDetails> {
  const res = await fetch(`${services.relayer}/v1/details`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`The relayer did not answer (${res.status}).`);
  const { chains } = (await res.json()) as { chains: RelayerChainDetails[] };
  const bsc = chains.find((c) => c.id === CHAIN_ID);
  if (!bsc) throw new Error("The relayer no longer serves BNB Chain.");
  return bsc;
}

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
    deposits: { depositAddress: string; asset: string; depositedValue: string; blockTimestamp: string }[];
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
    deposits: snap.deposits.map((d): PublicDeposit => ({ from: d.depositAddress, asset: d.asset, shares: BigInt(d.depositedValue), time: Date.parse(d.blockTimestamp) / 1000 })),
  };
}

export interface SessionOptions {
  address: Address;
  keys: ProtocolKeys;
  rpcUrl: string;
  details: RelayerChainDetails;
  wallet: NonNullable<PoolSessionBuilderConfig["walletInteractor"]>;
  storage: NonNullable<PoolSessionBuilderConfig["persistentStorage"]>;
  circuits: Parameters<PoolSessionBuilder["withCircuitArtifacts"]>[0];
  services?: Services;
}

export async function createSession(o: SessionOptions) {
  const services = o.services ?? LIVE;
  const relayer = relayerInfoFromDetails({ url: services.relayer, name: "0xbow" }, o.details);
  const record = await fetchPublicRecord(services);
  const builder = PoolSessionBuilder.fromConfig({
    chainId: CHAIN_ID,
    rpcUrl: o.rpcUrl,
    ownerAddress: o.address,
    protocolKeys: o.keys,
    aspUrl: services.asp,
    relayers: [relayer],
    deployment: {
      poolAddress: POOL.poolVault,
      entrypointAddress: POOL.entrypoint,
      keystoreAddress: POOL.keystore,
      aspRegistryAddress: POOL.aspRegistry,
      relaySwapsAddress: POOL.relaySwaps,
    },
    deploymentBlock: numberToHex(POOL_START_BLOCK),
    stateLeafCacheSeed: record.stateLeaves as never,
    keystoreLeafCacheSeed: record.keystoreLeaves as never,
    walletInteractor: o.wallet,
    persistentStorage: o.storage,
  });
  const lifi = new LiFiSwapQuoteProvider({ integrator: "unlisted" });
  builder.withRelayerDetails(o.details).withCircuitArtifacts(o.circuits).withSwapQuoteProvider(lifi).withSwapAndDepositQuoteProvider(lifi);
  const session = (await builder.create()) as EvmPoolSession;
  // The first scan starts at the pool's first block, not at the chain's.
  await session.discoverNotes({ fromBlock: numberToHex(POOL_START_BLOCK) });
  return { session, relayer, deposits: record.deposits };
}
