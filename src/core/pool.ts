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
  MerkleService,
  NoteStatus,
  PoolSessionBuilder,
  PoseidonHashService,
  type ProtocolKeys,
  type RelayerChainDetails,
  type RelayerInfo,
  RelayerInteractor,
  ViemRPCInteractor,
  createEvmKeystoreInteractor,
} from "@0xbow/privacy-pools-v2-sdk";
import { type Abi, type Address, type Hex, type PublicClient, decodeFunctionData, keccak256, numberToHex, parseAbi, toBytes } from "viem";
import { poolAbi } from "./abi.ts";
import { ASP_PUBLIC_KEY, CHAIN_ID, KEYSTORE_START_BLOCK, POOL, POOL_START_BLOCK, PP_USDT, PP_USDT_ROUTER, PP_USDT_ZAP, RELAYER_ADDRESS, USDT } from "./config.ts";
import { NotYet, type Ways } from "./nodes.ts";
import { LIVE, type PublicRecord, type Services, fetchPublicRecord } from "./record.ts";
import type { Send, TxRequest } from "./tx.ts";
import type { RefillWallet } from "./words.ts";

/** What this file and flows.ts ask of BNB Chain. */
export type Chain = Pick<PublicClient, "readContract" | "simulateContract" | "waitForTransactionReceipt">;

const keystoreAbi = parseAbi(["function nullifyingKeys(address) view returns (uint256)", "function viewingKeys(address) view returns (bytes32)"]);

/** What a wallet signs in other Privacy Pools apps to open its account, as the SDK docs prescribe. Hornbill asks for no such signature. See seal.ts. */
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

/** `signature`: of the payload above, or what stands in for it. See seal.ts. */
export function deriveKeys(address: Address, signature: Hex): ProtocolKeys {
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

const OTHER_KEYS = "The pool knows this wallet by other keys than these words give, so Hornbill stopped. Nothing was moved. If you registered it in another Privacy Pools app, use that app.";
const UNSEALED = "The key that opens this wallet's payments stands on the chain, so they are no longer sealed, and no money went in. Take home what is in the pool, and start again with a new refill wallet.";

/** The hashes the SDK registers and proves with. */
async function hashesOf(address: Address, keys: ProtocolKeys) {
  const poseidon = await PoseidonHashService.create();
  const nullifyingKeyHash = poseidon.hash([keys.privateNullifyingKey]);
  const authDigest = poseidon.hash([AUTH_TYPE_DIRECT_KEY, keys.privateRevocableKey]);
  return { nullifyingKeyHash: BigInt(nullifyingKeyHash), leaf: BigInt(poseidon.hash([new EvmAddressFieldConverter().toField(address), nullifyingKeyHash, authDigest])) };
}

/** The viewing key on the chain does not matter here: whatever it is, these keys move the money. */
async function assertSameKeys(address: Address, keys: ProtocolKeys, on: Registration) {
  if ((await hashesOf(address, keys)).nullifyingKeyHash !== on.nullifyingKeyHash) throw new Error(OTHER_KEYS);
}

/** The account's keys, out of the seal on the 12 words. A registered account is compared with the chain. */
export async function openKeys({ address, seal }: Pick<RefillWallet, "address" | "seal">, registered: Registration | null): Promise<Pick<Pool, "keys" | "shown">> {
  const [keys, spare] = [deriveKeys(address, seal.secret), deriveKeys(address, seal.spare)];
  if (registered) await assertSameKeys(address, keys, registered);
  return { keys, shown: spare.viewingPublicKey };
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

/**
 * `made`: when a note was made, in seconds, if that is known. To ask the chain for
 * it would name the note. `unread` collects the notes that nobody could say it of.
 */
export function chainReader(publicClient: PublicClient, made: (note: bigint) => number | undefined, unread = new Map<bigint, unknown>()) {
  const rpc = new ViemRPCInteractor({ publicClient });
  const ask = rpc.readContract.bind(rpc);
  rpc.readContract = (async (p: Parameters<typeof ask>[0]) => {
    if (p.functionName !== "commitments" || p.address.toLowerCase() !== POOL.poolVault.toLowerCase()) return ask(p);
    const note = BigInt(p.args![0] as bigint);
    try {
      const time = made(note);
      const said = time === undefined ? await ask(p) : BigInt(time);
      unread.delete(note);
      return said;
    } catch (e) {
      unread.set(note, e);
      throw e;
    }
  }) as typeof ask;
  return rpc;
}

/**
 * The pool's public index. It says when each note was made, so nobody is asked
 * about a single one. Before the session looks up any newer note by its number,
 * it is known whether a deposit or a payment made it, so that it is asked about
 * on its own side. See nodes.ts.
 */
class SidedIndex extends HttpASPDataProvider {
  private times = new Map<string, number>();
  private services: Services;
  private rpc: ViemRPCInteractor;
  private ways: Ways;
  latest: PublicRecord;
  constructor(services: Services, rpc: ViemRPCInteractor, ways: Ways, latest: PublicRecord) {
    super({ aspUrl: services.asp, chainId: CHAIN_ID, entrypointAddress: POOL.entrypoint, httpClient: new HTTPClient() });
    [this.services, this.rpc, this.ways, this.latest] = [services, rpc, ways, latest];
  }
  made = (note: bigint) => this.times.get(String(note));
  /** Why the last try got no new list. The SDK then goes on with what it has, and tells nobody. */
  missed: unknown = null;
  override async getNoteEvents(...range: Parameters<HttpASPDataProvider["getNoteEvents"]>) {
    this.missed = null;
    const record = await fetchPublicRecord(this.services).catch((e) => {
      throw (this.missed = e);
    });
    this.latest = record;
    this.times = new Map([...record.deposits.map((d) => [d.commitment, d.time] as const), ...record.spends.flatMap((s) => s.outputs.map((o) => [o, s.time] as const))]);
    this.ways.home(...record.deposits.map((d) => BigInt(d.commitment)));
    for (const s of record.spends) this.ways.paid(s.hash, s.outputs.map(BigInt));
    // The transport reads the sides of everything newer off this answer.
    await this.rpc.getLogsPaginated({ address: POOL.poolVault, events: poolAbi.filter((x) => x.type === "event"), fromBlock: record.toBlock + 1n } as never);
    return super.getNoteEvents(...range);
  }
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

/** What spend.ts needs of a session and the SDK does not show: the number that shows a note as spent, and the pool's public record as the last look at the notes found it. */
export const insides = new WeakMap<object, { nullifierOf: (commitment: Hex) => bigint; latest: () => PublicRecord | null }>();

/** Why nobody could say when a note was made, in words for the person. */
const reason = (e: unknown): Error => (e instanceof NotYet ? e : e instanceof Error && e.cause ? reason(e.cause) : new Error("BNB Chain did not answer. Your money has not moved. Try again in a minute."));
interface Truth {
  /** See `chainReader`. */
  unread: ReadonlyMap<bigint, unknown>;
  /** Everybody's notes that the pool's public list calls taken out in public. */
  takenOut: () => readonly string[];
  nullifierOf: (commitment: Hex) => bigint;
  /** When the pool has seen this number, which shows a note as spent. 0: never. */
  spentAt: (nullifier: bigint) => Promise<bigint>;
}
/**
 * Corrects two mistakes that the SDK makes in its list of notes without a word. When
 * nobody says when a note was made, it leaves the note out, and all the money seems
 * to be gone: here there is no list then. And when no node remembers the block of a
 * public exit, it counts the money as still in the pool. Free nodes forget a block
 * within the hour, but the pool itself knows better.
 */
export function corrected(session: Pick<EvmPoolSession, "exportAccount">, { unread, takenOut, nullifierOf, spentAt }: Truth) {
  const all = session.exportAccount.bind(session);
  const gone = new Set<string>();
  session.exportAccount = async () => {
    for (const e of unread.values()) throw reason(e);
    const account = await all();
    const claimed = new Set(takenOut().map(BigInt));
    for (const { commitment, status } of account.notes) {
      if (status === "SPENT" || status === "EXITED" || gone.has(commitment) || !claimed.has(BigInt(commitment))) continue;
      if ((await spentAt(nullifierOf(commitment as Hex))) > 0n) gone.add(commitment);
    }
    // They stay on the list: the payment that left one over is read with its help.
    return { ...account, notes: account.notes.map((n) => (gone.has(n.commitment) ? { ...n, status: NoteStatus.EXITED } : n)) };
  };
}
const spentAbi = parseAbi(["function spentNullifiers(uint256) view returns (uint256)"]);

export interface Pool {
  session: EvmPoolSession;
  /** Null when it did not answer, and in a session that can only take out in public. */
  relayer: RelayerInfo | null;
  address: Address;
  keys: ProtocolKeys;
  /** The viewing key that the chain gets to see. No note is sealed to it. */
  shown: Hex;
  chain: Chain;
  send: Send;
  keystore: Keystore;
  /** The pool's public record as the last look at the notes found it. Null in a session that does without. */
  latest(): PublicRecord | null;
  /** Why `latest` is older than the last look at the notes. Null when it is not. */
  missed(): unknown;
}

/**
 * Stops unless the keys in this session are the ones the pool's keystore holds
 * for this wallet. A deposit under any other keys could never be taken out.
 * It also stops when the key that the notes are sealed to can be read there.
 */
export async function assertMyKeystore({ address, keys, chain, keystore }: Pick<Pool, "address" | "keys" | "chain" | "keystore">): Promise<void> {
  const on = await readRegistration(chain, address);
  if (!on) throw new Error("This account is not registered with the pool yet. Nothing was moved.");
  await assertSameKeys(address, keys, on);
  if (on.viewingKey === BigInt(keys.viewingPublicKey)) throw new Error(UNSEALED);
  const [leaves, { leaf }] = await Promise.all([knownAccounts(keystore), hashesOf(address, keys)]);
  if (!leaves) throw new Error("The pool's list of accounts could not be read in full. Nothing was moved. Try again in a minute.");
  if (!leaves.some((l) => BigInt(l) === leaf)) throw new Error("The pool's list of accounts does not show this account's current key. If you just registered, try again in a minute. If you changed your keys in another Privacy Pools app, use that app.");
}

/**
 * Registers this account with the pool, once. Continues where an earlier try
 * stopped, and does nothing when all is done. The SDK's own shortcut for this
 * publishes the viewing key that the notes are sealed to, and a quantum computer
 * could work the private half out. So the SDK leaves that key out here, and the
 * spare one takes its place: the account looks like every other.
 */
export async function registerKeystore(pool: Pool): Promise<void> {
  const on = await readRegistration(pool.chain, pool.address);
  if (on) await assertSameKeys(pool.address, pool.keys, on);
  const plan = await pool.session.prepareRegisterKeystore({ includeViewingKey: false });
  const viewingKeyCalldata = on?.viewingKey ? null : await pool.keystore.encodeSetViewingKey(pool.shown);
  await pool.session.executeRegisterKeystore({ ...plan, alreadyRegistered: false, viewingKeyCalldata });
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

export interface PoolOptions {
  account: RefillWallet;
  /** Reads through `ways`. */
  client: PublicClient;
  ways: Ways;
  send: Send;
  circuits: Parameters<PoolSessionBuilder["withCircuitArtifacts"]>[0];
  services?: Services;
  /**
   * For taking deposits back in public when the public index is down or wrong.
   * One that is wrong looks just like one that is right, so it is not asked at
   * all, nor is the relayer. `client` has to know the pool's past: see history.ts.
   */
  exitOnly?: boolean;
}

/** Opens this wallet's account in the pool, registered or not. */
export async function openPool({ account, client, ways, send, circuits, services = LIVE, exitOnly }: PoolOptions): Promise<Pool> {
  const { address } = account;
  ways.home(address);
  const { keys, shown } = await openKeys(account, await readRegistration(client, address));
  // Only what the relayer pays out needs its answer.
  const details = exitOnly ? null : await fetchRelayerDetails(services).catch(() => null);
  if (details) assertKnownContracts(details);
  const record = exitOnly ? null : await fetchPublicRecord(services);

  let index: SidedIndex | null = null;
  const unread = new Map<bigint, unknown>();
  const rpc = chainReader(client, (note) => index?.made(note), unread);
  const keystore = createEvmKeystoreInteractor({ rpcInteractor: rpc, contractAddress: POOL.keystore, deploymentBlock: KEYSTORE_START_BLOCK }, { seed: record?.keystoreLeaves as never });
  if (!(await knownAccounts(keystore))) throw new Error("The pool's list of accounts could not be read in full. Nothing was moved. Try again in a minute.");

  index = record && new SidedIndex(services, rpc, ways, record);
  const relayer: RelayerInfo = { url: services.relayer, name: "0xbow", status: "active", chainId: CHAIN_ID, chainType: "evm", address: RELAYER_ADDRESS, processorAddress: POOL.relay };
  const builder = PoolSessionBuilder.fromConfig({
    chainId: CHAIN_ID,
    // Asked for, but never used: every read goes through the interactor below.
    rpcUrl: "https://bsc-dataseed.bnbchain.org",
    ownerAddress: address,
    protocolKeys: keys,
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
  builder
    .withRpcInteractor(rpc)
    .withWalletInteractor(sdkWallet(address, send) as never)
    .withYieldDeployments([{ ppRouter: PP_USDT_ROUTER, zap: PP_USDT_ZAP, ppUSDC: PP_USDT, ppUSDCDecimals: 18, underlying: USDT, underlyingDecimals: 18, underlyingSymbol: "USDT" }])
    .withCircuitArtifacts(circuits)
    .withRelayerInteractor(new RelayerInteractor({ relayers: [relayer], httpClient: new HTTPClient(), addressSchema: AddressSchema }))
    .withAspDataProvider((index ?? noIndex) as never);
  if (details) builder.withRelayerDetails(details);
  const session = (await builder.create()) as EvmPoolSession;
  const poseidon = await PoseidonHashService.create();
  const latest = () => index?.latest ?? null;
  const nullifierOf = (commitment: Hex) => BigInt(poseidon.hash([keys.privateNullifyingKey, commitment]));
  insides.set(session, { nullifierOf, latest });
  corrected(session, {
    unread,
    takenOut: () => latest()?.ragequits.map((r) => r.commitment) ?? [],
    nullifierOf,
    // A public exit shows this number next to the refill wallet's address.
    spentAt: (n) => (ways.home(n), client.readContract({ address: POOL.poolVault, abi: spentAbi, functionName: "spentNullifiers", args: [n] })),
  });
  // The first scan starts at the pool's first block, not at the chain's.
  await answered(session.discoverNotes({ fromBlock: numberToHex(POOL_START_BLOCK) }));
  return { session, relayer: details && relayer, address, keys, shown, chain: client, send, keystore, latest, missed: () => index?.missed ?? null };
}
