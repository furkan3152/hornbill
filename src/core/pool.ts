/**
 * Wires the Privacy Pools v2 SDK for BNB Chain. Everything here runs on the
 * user's device: key derivation, note state and proofs.
 */
import {
  APP_IDENTIFIER,
  AUTH_TYPE_DIRECT_KEY,
  AddressSchema,
  CryptoService,
  type EvmPoolSession,
  EvmAddressFieldConverter,
  HTTPClient,
  HttpASPDataProvider,
  KEYSTORE_WRITE_ABI,
  LiFiSwapQuoteProvider,
  MerkleService,
  PoolSessionBuilder,
  PoseidonHashService,
  type ProtocolKeys,
  type RelayerChainDetails,
  type RelayerInfo,
  RelayerInteractor,
  ViemRPCInteractor,
  createEvmKeystoreInteractor,
  yieldEarnedEventsFromSnapshot,
} from "@0xbow/privacy-pools-v2-sdk";
import { type Abi, type Address, type Hex, type PublicClient, decodeFunctionData, isAddressEqual, keccak256, numberToHex, parseAbi, recoverTypedDataAddress, toBytes } from "viem";
import type { PublicDeposit } from "./checks.ts";
import { ASP_PUBLIC_KEY, CHAIN_ID, KEYSTORE_START_BLOCK, POOL, POOL_START_BLOCK, PP_USDT, PP_USDT_ROUTER, PP_USDT_ZAP, RELAYER_ADDRESS, SGOV, USDT } from "./config.ts";
import type { TxRequest } from "./flows.ts";
import { LIVE, type Services, fetchPublicRecord } from "./record.ts";

/** What this file and flows.ts ask of BNB Chain. */
export type Chain = Pick<PublicClient, "readContract" | "simulateContract" | "waitForTransactionReceipt">;
/** Submits one transaction from the user's wallet. Resolves to the hash that was mined, once it has succeeded. */
/** `onSent` hears the hash, and how many transactions the wallet had made before, as soon as it is out. */
export type OnSent = (hash: Hex, count: number) => void;
export type Send = (tx: TxRequest, onSent?: OnSent) => Promise<Hex>;

export const poolAbi = parseAbi([
  "struct RagequitProof { uint256[2] pA; uint256[2][2] pB; uint256[2] pC; uint256[7] pubSignals; }",
  "function ragequit(RagequitProof proof)",
  "event Deposited(uint256 outputCommitment, address indexed asset, uint256 depositedValue, address indexed caller)",
  "event Ragequit(address indexed ragequitter, address indexed asset, uint256 value, uint256 commitment, uint256 nullifierHash, uint256 label)",
]);
const keystoreAbi = parseAbi(["function nullifyingKeys(address) view returns (uint256)", "function viewingKeys(address) view returns (bytes32)"]);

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

function deriveKeys(address: Address, signature: Hex): ProtocolKeys {
  const keys = new CryptoService().deriveKeysFromSignature({
    signature,
    signerAddress: address,
    addressHash: derivationPayload(address).message.addressHash,
    revocableKeyIndex: "0x0",
  });
  return { ...keys, revocableKeyIndex: "0x0" };
}

const answered = <T>(p: Promise<T>): Promise<T> =>
  p.catch((cause) => {
    throw new Error("BNB Chain did not answer. Your money has not moved. Try again in a minute.", { cause });
  });

/** What the pool's keystore contract holds for an account. A viewing key of 0 has not been set yet. */
export interface Registration {
  nullifyingKeyHash: bigint;
  viewingKey: bigint;
}
export async function readRegistration(chain: Chain, address: Address): Promise<Registration | null> {
  const read = (functionName: "nullifyingKeys" | "viewingKeys") => chain.readContract({ address: POOL.keystore, abi: keystoreAbi, functionName, args: [address] });
  const [hash, viewingKey] = await answered(Promise.all([read("nullifyingKeys"), read("viewingKeys")]));
  return BigInt(hash) === 0n ? null : { nullifyingKeyHash: BigInt(hash), viewingKey: BigInt(viewingKey) };
}

const OTHER_KEYS = "This wallet gave other keys than the ones this account was registered with, so Hornbill stopped. Nothing was moved. Use the wallet app you first opened this account with.";

/** The hashes the SDK registers and proves with. */
async function hashesOf(address: Address, keys: ProtocolKeys) {
  const poseidon = await PoseidonHashService.create();
  const nullifyingKeyHash = poseidon.hash([keys.privateNullifyingKey]);
  const authDigest = poseidon.hash([AUTH_TYPE_DIRECT_KEY, keys.privateRevocableKey]);
  return { nullifyingKeyHash: BigInt(nullifyingKeyHash), leaf: BigInt(poseidon.hash([new EvmAddressFieldConverter().toField(address), nullifyingKeyHash, authDigest])) };
}

async function assertSameKeys(address: Address, keys: ProtocolKeys, on: Registration) {
  const same = (await hashesOf(address, keys)).nullifyingKeyHash === on.nullifyingKeyHash && (on.viewingKey === 0n || on.viewingKey === BigInt(keys.viewingPublicKey));
  if (!same) throw new Error(OTHER_KEYS);
}

/**
 * Turns the wallet's signature into the account's keys. The keys come from the
 * signature alone, so a wallet that signs differently each time would lose the
 * money: a new account signs twice, a registered one is compared with the chain.
 */
export async function openKeys(address: Address, sign: (payload: ReturnType<typeof derivationPayload>) => Promise<Hex>, { registered }: { registered: Registration | null }): Promise<ProtocolKeys> {
  const payload = derivationPayload(address);
  const once = async () => {
    const signature = await sign(payload);
    const signer = await recoverTypedDataAddress({ ...payload, signature }).catch(() => null);
    if (!signer || !isAddressEqual(signer, address)) throw new Error("This wallet's signature does not belong to its address. Smart contract wallets cannot hold an account here. Use an ordinary wallet.");
    return deriveKeys(address, signature);
  };
  const keys = await once();
  if (registered) await assertSameKeys(address, keys, registered);
  else {
    const again = await once();
    if (again.privateNullifyingKey !== keys.privateNullifyingKey || again.privateRevocableKey !== keys.privateRevocableKey || again.viewingPrivateKey !== keys.viewingPrivateKey) {
      throw new Error("This wallet signs the same message differently each time, so your account could not be opened again later. Do not deposit with it. Use another wallet.");
    }
  }
  return keys;
}

export async function fetchRelayerDetails(services: Services = LIVE): Promise<RelayerChainDetails> {
  const res = await fetch(`${services.relayer}/v1/details`, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
  const chains = res?.ok ? ((await res.json().catch(() => null)) as { chains?: RelayerChainDetails[] } | null)?.chains : null;
  if (!Array.isArray(chains)) throw new Error("The relayer did not answer. Your money has not moved. Try again in a minute.");
  const bsc = chains.find((c) => c.id === CHAIN_ID);
  if (!bsc) throw new Error("The relayer no longer serves BNB Chain.");
  return bsc;
}

/** The relayer never decides where money goes. If it names other contracts, something is wrong on one side. */
export function assertKnownContracts(d: RelayerChainDetails) {
  const y = d.yield?.find((w) => w.ppToken?.toLowerCase() === PP_USDT.toLowerCase());
  const named: [string | undefined, Address][] = [
    [d.contracts?.entrypoint, POOL.entrypoint],
    [d.contracts?.poolVault, POOL.poolVault],
    [d.contracts?.relay, POOL.relay],
    [d.contracts?.relaySwaps, POOL.relaySwaps],
    [d.relayerAddress, RELAYER_ADDRESS],
    [y?.router, PP_USDT_ROUTER],
    [y?.zap, PP_USDT_ZAP],
    [y?.underlying, USDT],
  ];
  if (d.id !== CHAIN_ID || d.type !== "evm" || y?.ppDecimals !== 18 || y.underlyingDecimals !== 18 || named.some(([a, b]) => a?.toLowerCase() !== b.toLowerCase())) {
    throw new Error("The relayer names other contracts than the ones Hornbill knows, so your account was not opened. Nothing was moved. You can still take deposits back in public.");
  }
}

/** Aave interest on this account's own pool shares so far, or null when the public record cannot settle it. */
export async function interestEarned(session: EvmPoolSession, services: Services = LIVE): Promise<bigint | null> {
  try {
    const feed = new HttpASPDataProvider({ aspUrl: services.asp, chainId: CHAIN_ID, entrypointAddress: POOL.entrypoint, httpClient: new HTTPClient() });
    const [depositFacts, rateSeries, snapshot] = await Promise.all([feed.getYieldDepositFacts(PP_USDT), feed.getYieldRateSeries(PP_USDT), feed.getEventSnapshot()]);
    const e = await session.yieldFor(PP_USDT)!.earned!.compute({ depositFacts, rateSeries, events: yieldEarnedEventsFromSnapshot(snapshot) });
    return e.status === "ok" && e.maxUnderstatement < 10n ** 14n && e.valueIn > 0n ? e.earnedTotal : null;
  } catch {
    return null;
  }
}

/** Refuses a transaction unless it calls this function of this contract and carries no BNB. Returns the arguments. */
export function expectCall(tx: TxRequest, to: Address, abi: Abi, ...names: string[]): readonly unknown[] {
  let call: { functionName: string; args?: readonly unknown[] } | null = null;
  try {
    call = decodeFunctionData({ abi, data: (tx.data ?? "0x") as Hex });
  } catch {
    // Refused below.
  }
  if (!call || !names.includes(call.functionName) || tx.to.toLowerCase() !== to.toLowerCase() || BigInt(tx.value ?? 0) !== 0n) {
    throw new Error("Hornbill was about to ask for a transaction it does not expect, so it stopped. Nothing was sent.");
  }
  return call.args ?? [];
}

/** Stands in for the wallet inside the SDK: it can register this account and take a note out in public, nothing else. */
function sdkWallet(address: Address, send: Send) {
  return {
    getAccounts: async () => [address],
    getChainId: async () => CHAIN_ID,
    signTypedData: async (): Promise<Hex> => {
      throw new Error("Hornbill does not ask for this signature.");
    },
    sendTransaction: async (tx: TxRequest) => {
      if (tx.to.toLowerCase() === POOL.keystore.toLowerCase()) expectCall(tx, POOL.keystore, KEYSTORE_WRITE_ABI as Abi, "setAuthPolicy", "setViewingKey");
      else expectCall(tx, POOL.poolVault, poolAbi, "ragequit");
      return send(tx);
    },
  };
}

/** The whole history in 10,000-block pages takes minutes one by one, so eight parts are read side by side. */
function chainReader(rpcUrl: string) {
  const rpc = ViemRPCInteractor.create({ rpcUrl });
  const inOrder = rpc.getLogsPaginated.bind(rpc);
  rpc.getLogsPaginated = async (p) => {
    const from = p.fromBlock ?? 0n;
    const to = p.toBlock ?? BigInt(await rpc.getBlockNumber());
    if (to - from < 100_000n) return inOrder({ ...p, fromBlock: from, toBlock: to });
    const size = (to - from) / 8n + 1n;
    const parts = Array.from({ length: 8 }, (_, i) => from + BigInt(i) * size);
    return (await Promise.all(parts.map((start) => inOrder({ ...p, fromBlock: start, toBlock: start + size - 1n < to ? start + size - 1n : to })))).flat();
  };
  return rpc;
}

const silent = async (): Promise<never> => {
  throw new Error("The pool's public index is not used here.");
};
const noIndex = { getRoot: silent, getLeaves: silent, getLabelStatus: silent, getASPPublicKey: silent, getEventSnapshot: silent, getNoteEvents: silent };

type Keystore = ReturnType<typeof createEvmKeystoreInteractor>;
/** The list of accounts must hash to a root the contract knows, or a proof made from it would fail. */
async function knownAccounts(keystore: Keystore): Promise<Hex[] | null> {
  const leaves = await answered(keystore.getKeystoreLeaves());
  if (leaves.length === 0 || leaves.length !== Object.keys(leaves).length) return null;
  const root = await new MerkleService({ hashService: await PoseidonHashService.create() }).computeRoot(leaves);
  return (await answered(keystore.isKnownRoot(root))) ? leaves : null;
}

/**
 * LI.FI publishes swaps by the name of the app, and writes the name into the call.
 * With the SDK's own name, ours look like everybody else's from the pool. LI.FI
 * offers no T-bills under that name, by a rule set for it. So those go under our
 * own name, openly: LI.FI can then apply its rules to us, not to somebody else.
 */
const sharedName = new LiFiSwapQuoteProvider({});
const ownName = new LiFiSwapQuoteProvider({ integrator: "hornbill" });
export const swapQuotes: Pick<LiFiSwapQuoteProvider, "getSwapQuote" | "getSwapStatus"> = {
  getSwapQuote: (q) => (q.toToken.toLowerCase() === SGOV.toLowerCase() ? ownName : sharedName).getSwapQuote(q),
  getSwapStatus: (q) => sharedName.getSwapStatus(q),
};

/** The notes a proof makes. Their numbers are random, so they tell this proof from every other. */
export const madeBy = (p: { proof: { publicSignals: readonly string[] }; inputNullifierNumber: number; outputCommitmentNumber: number }) =>
  p.proof.publicSignals.slice(p.inputNullifierNumber, p.inputNullifierNumber + p.outputCommitmentNumber).map((s) => numberToHex(BigInt(s)));
/** Hands purchases to the relayer, after `before` has seen what is about to go out. When it throws, nothing goes. */
class Hands extends RelayerInteractor {
  before: ((made: Hex[]) => void) | null = null;
  override async relaySwap(...a: Parameters<RelayerInteractor["relaySwap"]>) {
    if (!this.before) throw new Error("Nothing was sent, because nobody was there to write it down.");
    this.before(madeBy(a[1] as unknown as Parameters<typeof madeBy>[0]));
    return super.relaySwap(...a);
  }
}
/** What spend.ts needs of a session and the SDK does not show: the last look at a purchase, and the number that shows a note as spent. */
export const insides = new WeakMap<object, { hands: Pick<Hands, "before">; nullifierOf: (commitment: Hex) => bigint }>();

export interface Pool {
  session: EvmPoolSession;
  /** Null in a session that can only take out in public. */
  relayer: RelayerInfo | null;
  /** Null when the public index did not answer. */
  deposits: PublicDeposit[] | null;
  address: Address;
  keys: ProtocolKeys;
  chain: Chain;
  send: Send;
  keystore: Keystore;
}

/**
 * Stops unless the keys in this session are the ones the pool's keystore holds
 * for this wallet. A deposit under any other keys could never be taken out.
 */
export async function assertMyKeystore({ address, keys, chain, keystore }: Pick<Pool, "address" | "keys" | "chain" | "keystore">): Promise<void> {
  const on = await readRegistration(chain, address);
  if (!on) throw new Error("This account is not registered with the pool yet. Nothing was moved.");
  await assertSameKeys(address, keys, on);
  const [leaves, { leaf }] = await Promise.all([knownAccounts(keystore), hashesOf(address, keys)]);
  if (!leaves) throw new Error("The pool's list of accounts could not be read in full. Nothing was moved. Try again in a minute.");
  if (!leaves.some((l) => BigInt(l) === leaf)) throw new Error("The pool's list of accounts does not show this account's current key. If you just registered, try again in a minute. If you changed your keys in another Privacy Pools app, use that app.");
}

/** Registers this account with the pool, once. Continues where an earlier try stopped, and does nothing when all is done. */
export async function registerKeystore(pool: Pool): Promise<void> {
  const on = await readRegistration(pool.chain, pool.address);
  if (on) await assertSameKeys(pool.address, pool.keys, on);
  await pool.session.registerKeystore();
  // The node that answers next may be a block behind.
  for (let i = 0; ; i++) {
    try {
      return await assertMyKeystore(pool);
    } catch (e) {
      if (i >= 5) throw e;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

export interface SessionOptions {
  address: Address;
  keys: ProtocolKeys;
  chain: Chain;
  rpcUrl: string;
  send: Send;
  circuits: Parameters<PoolSessionBuilder["withCircuitArtifacts"]>[0];
  services?: Services;
  /**
   * For taking deposits back in public when the relayer or the public index is
   * down or wrong. The relayer is not asked, and the notes are read from the
   * chain itself, which takes minutes and needs a node that serves old logs.
   */
  exitOnly?: boolean;
}

export async function createSession(o: SessionOptions): Promise<Pool> {
  const services = o.services ?? LIVE;
  const details = o.exitOnly ? null : await fetchRelayerDetails(services);
  if (details) assertKnownContracts(details);
  // An index that is wrong looks just like one that is right, so its notes are not used on the way home.
  let record = await fetchPublicRecord(services).catch((e) => {
    if (o.exitOnly) return null;
    throw e;
  });

  const rpc = chainReader(o.rpcUrl);
  const wallet = sdkWallet(o.address, o.send);
  const accounts = (seed?: NonNullable<typeof record>["keystoreLeaves"]) => createEvmKeystoreInteractor({ rpcInteractor: rpc, contractAddress: POOL.keystore, deploymentBlock: KEYSTORE_START_BLOCK }, { seed: seed as never });
  let keystore = accounts(record?.keystoreLeaves);
  let known = await knownAccounts(keystore);
  if (!known && record && o.exitOnly) {
    record = null;
    keystore = accounts();
    known = await knownAccounts(keystore);
  }
  if (!known) throw new Error("The pool's list of accounts could not be read in full. Nothing was moved. Try again in a minute.");

  const relayer: RelayerInfo = { url: services.relayer, name: "0xbow", status: "active", chainId: CHAIN_ID, chainType: "evm", address: RELAYER_ADDRESS, processorAddress: POOL.relay };
  const builder = PoolSessionBuilder.fromConfig({
    chainId: CHAIN_ID,
    rpcUrl: o.rpcUrl,
    ownerAddress: o.address,
    protocolKeys: o.keys,
    ...(record && !o.exitOnly && { aspUrl: services.asp }),
    aspPublicKey: ASP_PUBLIC_KEY,
    deployment: {
      poolAddress: POOL.poolVault,
      entrypointAddress: POOL.entrypoint,
      keystoreAddress: POOL.keystore,
      aspRegistryAddress: POOL.aspRegistry,
      relaySwapsAddress: POOL.relaySwaps,
    },
    deploymentBlock: numberToHex(KEYSTORE_START_BLOCK),
    // Taking out in public proves nothing about the pool's own tree, so without the index it stays unread.
    stateLeafCacheSeed: (record?.stateLeaves ?? { toBlock: BigInt(await answered(rpc.getBlockNumber())), leaves: [] }) as never,
    keystoreLeafCacheSeed: keystore.exportLeafCache() as never,
    persistentStorage: { type: "memory" },
  });
  const hands = new Hands({ relayers: [relayer], httpClient: new HTTPClient(), addressSchema: AddressSchema });
  builder
    .withRpcInteractor(rpc)
    .withWalletInteractor(wallet as never)
    .withYieldDeployments([{ ppRouter: PP_USDT_ROUTER, zap: PP_USDT_ZAP, ppUSDC: PP_USDT, ppUSDCDecimals: 18, underlying: USDT, underlyingDecimals: 18, underlyingSymbol: "USDT" }])
    .withCircuitArtifacts(o.circuits)
    .withRelayerInteractor(hands)
    .withSwapQuoteProvider(swapQuotes)
    .withSwapAndDepositQuoteProvider(sharedName);
  if (details) builder.withRelayerDetails(details);
  if (!record || o.exitOnly) builder.withAspDataProvider(noIndex as never);
  const session = (await builder.create()) as EvmPoolSession;
  const poseidon = await PoseidonHashService.create();
  insides.set(session, { hands, nullifierOf: (commitment) => BigInt(poseidon.hash([o.keys.privateNullifyingKey, commitment])) });
  // The first scan starts at the pool's first block, not at the chain's.
  await answered(session.discoverNotes({ fromBlock: numberToHex(POOL_START_BLOCK) }));
  return { session, relayer: details && relayer, deposits: record?.deposits ?? null, address: o.address, keys: o.keys, chain: o.chain, send: o.send, keystore };
}
