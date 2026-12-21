/**
 * Wires the Privacy Pools v2 SDK for BNB Chain. Everything here runs on the
 * user's device: key derivation, note state and proofs.
 */
import {
  APP_IDENTIFIER,
  CryptoService,
  type EvmPoolSession,
  HTTPClient,
  HttpASPDataProvider,
  LiFiSwapQuoteProvider,
  PoolSessionBuilder,
  type PoolSessionBuilderConfig,
  type ProtocolKeys,
  type RelayerChainDetails,
  relayerInfoFromDetails,
  yieldEarnedEventsFromSnapshot,
} from "@0xbow/privacy-pools-v2-sdk";
import { type Address, type Hex, keccak256, numberToHex, toBytes } from "viem";
import { CHAIN_ID, POOL, POOL_START_BLOCK, PP_USDT } from "./config.ts";
import { LIVE, type Services, fetchPublicRecord } from "./record.ts";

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

export async function fetchRelayerDetails(services = LIVE): Promise<RelayerChainDetails> {
  const res = await fetch(`${services.relayer}/v1/details`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`The relayer did not answer (${res.status}).`);
  const { chains } = (await res.json()) as { chains: RelayerChainDetails[] };
  const bsc = chains.find((c) => c.id === CHAIN_ID);
  if (!bsc) throw new Error("The relayer no longer serves BNB Chain.");
  return bsc;
}

/** Aave interest on this account's own pool shares so far, or null when the public record cannot settle it. */
export async function interestEarned(session: EvmPoolSession, services = LIVE): Promise<bigint | null> {
  try {
    const feed = new HttpASPDataProvider({ aspUrl: services.asp, chainId: CHAIN_ID, entrypointAddress: POOL.entrypoint, httpClient: new HTTPClient() });
    const [depositFacts, rateSeries, snapshot] = await Promise.all([feed.getYieldDepositFacts(PP_USDT), feed.getYieldRateSeries(PP_USDT), feed.getEventSnapshot()]);
    const e = await session.yieldFor(PP_USDT)!.earned!.compute({ depositFacts, rateSeries, events: yieldEarnedEventsFromSnapshot(snapshot) });
    return e.status === "ok" && e.maxUnderstatement < 10n ** 14n && e.valueIn > 0n ? e.earnedTotal : null;
  } catch {
    return null;
  }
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
