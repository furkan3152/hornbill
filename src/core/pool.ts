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
  EvmNoteDiscoveryService,
  HTTPClient,
  HttpASPDataProvider,
  KEYSTORE_WRITE_ABI,
  MerkleService,
  NoteComputationService,
  NoteStatus,
  PoolSessionBuilder,
  PoseidonHashService,
  type ProtocolKeys,
  type RelayerChainDetails,
  type RelayerInfo,
  RelayerInteractor,
  ViemRPCInteractor,
  createEvmKeystoreInteractor,
  createEvmPoolVaultInteractor,
} from "@0xbow/privacy-pools-v2-sdk";
import { type Abi, type Address, type Hex, type PublicClient, decodeFunctionData, isAddress, keccak256, numberToHex, parseAbi, toBytes } from "viem";
import { poolAbi } from "./abi.ts";
import { ASP_PUBLIC_KEY, CHAIN_ID, KEYSTORE_START_BLOCK, POOL, POOL_START_BLOCK, PP_USDT, PP_USDT_ROUTER, PP_USDT_ZAP, RELAYER_ADDRESS, USDT } from "./config.ts";
import { NotYet, type Ways } from "./nodes.ts";
import { type Look, type PublicRecord, type Ragequit, type Screening, type Services, TooOften, askIndex, lookAtIndex } from "./record.ts";
import type { Send, TxRequest } from "./tx.ts";
import type { RefillWallet } from "./words.ts";
import { NAME } from "../name.ts";
import { unanswered } from "../readable.ts";

/** What this file and flows.ts ask of BNB Chain. */
export type Chain = Pick<PublicClient, "readContract" | "simulateContract" | "waitForTransactionReceipt">;

const approvedAbi = parseAbi(["function latestASPRoot() view returns (uint256)"]);
const rootsAbi = parseAbi(["function currentRootIndex() view returns (uint32)", "function roots(uint256) view returns (uint256)"]);
const keystoreAbi = parseAbi(["function nullifyingKeys(address) view returns (uint256)", "function viewingKeys(address) view returns (bytes32)"]);

/** What a wallet signs in other Privacy Pools apps to open its account, as the SDK docs prescribe. */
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

export const answered = <T>(p: Promise<T>): Promise<T> => p.catch((cause) => Promise.reject(unanswered(cause)));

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

const OTHER_KEYS = `The pool knows this wallet by other keys than these words give, so ${NAME} stopped. Nothing was moved. If you registered it in another Privacy Pools app, use that app.`;
const UNSEALED = "This refill wallet is not sealed: what stands on the chain is enough to work out the key to its payments one day. So no new money goes in. Take home what is in the pool, and start again with a new refill wallet.";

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

export interface Keys {
  /** The account's own. Its payments are made and read with these. */
  keys: ProtocolKeys;
  /** The 65 bytes that `keys` were made of. */
  secret: Hex;
  /**
   * The second key, as the pool's docs make it out of the wallet's signature. Its public
   * half is the one that the chain gets to see, so that others can pay this wallet in
   * private. No note that is made here is sealed to it.
   */
  second: Pick<ProtocolKeys, "viewingPublicKey" | "viewingPrivateKey">;
  /** False when what stands on the chain leads to `keys` after all: another app has made the account, or shown its key. */
  sealed: boolean;
}
/** The keys that belong to these words. A registered account is compared with the chain. */
export async function openKeys(account: Pick<RefillWallet, "address" | "seal" | "signTypedData">, on: Registration | null): Promise<Keys> {
  const { address, seal } = account;
  const signature = await account.signTypedData(derivationPayload(address));
  const [mine, usual] = [deriveKeys(address, seal), deriveKeys(address, signature)];
  const fits = async (keys: ProtocolKeys) => (await hashesOf(address, keys)).nullifyingKeyHash === on!.nullifyingKeyHash;
  if (!on || (await fits(mine))) return { keys: mine, secret: seal, second: usual, sealed: on?.viewingKey !== BigInt(mine.viewingPublicKey) };
  if (await fits(usual)) return { keys: usual, secret: signature, second: usual, sealed: false };
  throw new Error(OTHER_KEYS);
}

/** Finds notes as the SDK does, and once more with the second key: whoever pays this wallet in private seals the note to that one. */
export async function finder({ viewingPrivateKey }: Keys["second"]): Promise<EvmNoteDiscoveryService> {
  const [cryptoService, hashService] = [new CryptoService(), await PoseidonHashService.create()];
  const find = new EvmNoteDiscoveryService({ cryptoService, hashService, noteComputationService: new NoteComputationService({ hashService, cryptoService }), addressFieldConverter: new EvmAddressFieldConverter() });
  const scan = find.scanCatchAll.bind(find);
  find.scanCatchAll = (events, own, address) => [...scan(events, own, address), ...(viewingPrivateKey === own ? [] : scan(events, viewingPrivateKey, address))];
  return find;
}

/** The block that the search for this account's notes starts at. Nobody can pay into an account before it is registered, and each older note would keep a phone busy for some milliseconds. */
export function searchFrom(on: Registration | null, leaf: bigint, look: Look | null): bigint {
  if (look && !on) return look.record.toBlock;
  const row = (look?.raw.keystoreLeaves as { leaf: string; blockNumber: string }[] | undefined)?.find((r) => BigInt(r.leaf) === leaf);
  return BigInt(row?.blockNumber ?? POOL_START_BLOCK);
}

/**
 * What the relayer at this address says about itself. Null: it does not answer. It
 * never decides where money goes. If it names other contracts, something is wrong
 * on one side. Which account it sends from is its own affair: the proof fixes who
 * gets what.
 */
export async function askRelayer(url: string): Promise<RelayerChainDetails | null> {
  const res = await fetch(`${url}/v1/details`, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
  const chains = res?.ok ? ((await res.json().catch(() => null)) as { chains?: RelayerChainDetails[] } | null)?.chains : null;
  const d = Array.isArray(chains) ? chains.find((c) => c.id === CHAIN_ID) : null;
  if (!d) return null;
  const y = d.yield?.find((w) => w.ppToken?.toLowerCase() === PP_USDT.toLowerCase());
  const named: [string | undefined, Address][] = [
    [d.contracts?.entrypoint, POOL.entrypoint],
    [d.contracts?.poolVault, POOL.poolVault],
    [d.contracts?.relay, POOL.relay],
    [d.contracts?.relaySwaps, POOL.relaySwaps],
    [y?.router, PP_USDT_ROUTER],
    [y?.zap, PP_USDT_ZAP],
    [y?.underlying, USDT],
  ];
  if (d.type !== "evm" || !isAddress(d.relayerAddress ?? "", { strict: false }) || y?.ppDecimals !== 18 || y.underlyingDecimals !== 18 || named.some(([a, b]) => a?.toLowerCase() !== b.toLowerCase())) {
    throw new Error(`The relayer names other contracts than the ones ${NAME} knows, so it stopped. Nothing was moved. You can still take deposits back in public.`);
  }
  return d;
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
    throw new Error(`${NAME} was about to ask for a transaction it does not expect, so it stopped. Nothing was sent.`);
  }
  return call.args ?? [];
}

/** Stands in for the wallet inside the SDK: it can register this account and take a note out in public, nothing else. It would not show a viewing key: the SDK only knows the one that must stay here. */
function sdkWallet(address: Address, send: Send) {
  return {
    getAccounts: async () => [address],
    getChainId: async () => CHAIN_ID,
    signTypedData: async (): Promise<Hex> => {
      throw new Error(`${NAME} does not ask for this signature.`);
    },
    sendTransaction: async (tx: TxRequest) => {
      if (tx.to.toLowerCase() === POOL.keystore.toLowerCase()) expectCall(tx, POOL.keystore, KEYSTORE_WRITE_ABI as Abi, "setAuthPolicy");
      else expectCall(tx, POOL.poolVault, poolAbi, "ragequit");
      return send(tx);
    },
  };
}

/**
 * Reads BNB Chain for the SDK, but for three questions that would name this person or
 * one of the notes. When a note was made stands in the pool's public record, and only
 * one that is too new for that is asked about. Whether a note is spent is asked of
 * nobody: the number that shows it is known to its owner alone until it is. And the
 * pool's newest events are always read from the block on that the record reaches:
 * after a gap the SDK would start where this account was registered, or where its own
 * payment stands, and whoever looks at that block finds one of the wallets.
 * `unread` collects the notes that nobody could say the time of.
 */
export function chainReader(publicClient: PublicClient, { made, spent, reach }: Pick<Index, "made" | "spent"> & { reach(): bigint | undefined }, unread = new Map<bigint, unknown>()) {
  const rpc = new ViemRPCInteractor({ publicClient });
  const ask = rpc.readContract.bind(rpc);
  rpc.readContract = (async (p: Parameters<typeof ask>[0]) => {
    const what = p.address.toLowerCase() === POOL.poolVault.toLowerCase() ? p.functionName : "";
    if (what === "spentNullifiers") return BigInt(spent(BigInt(p.args![0] as bigint)));
    if (what !== "commitments") return ask(p);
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
  const list = rpc.getLogsPaginated.bind(rpc);
  rpc.getLogsPaginated = async (q) => {
    const end = reach();
    // One block alone is asked of the public nodes. The leaves of the pool's tree are read on from where this page stopped.
    if (end === undefined || q.address.toLowerCase() !== POOL.poolVault.toLowerCase() || q.fromBlock === q.toBlock || q.events.some((e) => e.name === "LeavesInserted")) return list(q);
    if (q.fromBlock! < end) throw new Error("BNB Chain did not answer. Your money has not moved. Try again in a minute.");
    return list({ ...q, fromBlock: end });
  };
  return rpc;
}

/** The pool's public index, which is only ever read whole. */
export interface Index {
  provider: HttpASPDataProvider;
  /** When this note was made, in seconds, as far as the record goes. */
  made(note: bigint): number | undefined;
  /** When this number, which shows a note as spent, came up. 0: not that the record knows. */
  spent(nullifier: bigint): number;
  /** The last good answer. */
  latest(): Look;
  /** Why the last try got no new one. The SDK then goes on with what it has, and tells nobody. */
  missed(): unknown;
  /** What to say when its list of approved deposits is not the one in the contract. The SDK then believes neither, and tells nobody. Undefined: nobody could say. */
  differs(): Promise<Error | null | undefined>;
}
/** As patient as the SDK's own client: three more tries when the line breaks. */
async function askAgain(url: string): Promise<unknown> {
  for (let tries = 1; ; tries++) {
    try {
      return await askIndex(url);
    } catch (e) {
      if (tries > 3 || e instanceof TooOften) throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}
/**
 * Lets the SDK read the index. All that it wants for one look at the notes comes out
 * of one download, which is the same for everybody. Before the session looks up any
 * newer note by its number, it is known whether a deposit or a payment made it, so
 * that it is asked about on its own side. See nodes.ts.
 */
export function indexOf(services: Services, rpc: Pick<ViemRPCInteractor, "getLogsPaginated" | "readContract">, ways: Pick<Ways, "home" | "paid">, first: Look): Index {
  let look = first;
  let fresh = true;
  let missed: unknown = null;
  /** The last list of approved deposits, and its root once somebody wanted to know. */
  let approved: string[] | null = null;
  let hashed: { list: string; root: Hex | null } | null = null;
  let [made, spent] = [new Map<string, number>(), new Map<string, number>()];
  const get = async (url: string): Promise<unknown> => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith("/event-snapshot/payload")) return look.raw;
    if (pathname.endsWith("/association-set/leaves")) {
      // The SDK keeps quiet about it, and shows what has been approved as if it had not been.
      const unread = () => void (missed ??= new Error("0xbow's list of approved deposits could not be read, so money that it has approved may look as if it were still being checked. Try again in a minute."));
      const list = (await askAgain(url).catch((e) => (unread(), Promise.reject(e)))) as { leaves?: string[] } | null;
      if (Array.isArray(list?.leaves)) approved = list.leaves;
      else unread();
      return list;
    }
    if (!pathname.endsWith("/note-events")) return askAgain(url);
    const [since, until] = [searchParams.get("since") ?? 0, searchParams.get("until") ?? 2n ** 64n].map(BigInt) as [bigint, bigint];
    const events = look.raw.notes.filter(({ blockNumber: n }) => BigInt(n as string) >= since && BigInt(n as string) <= until);
    return { events, lastSyncedBlock: numberToHex(look.record.toBlock) };
  };
  const provider = new HttpASPDataProvider({ aspUrl: services.asp, chainId: CHAIN_ID, entrypointAddress: POOL.entrypoint, httpClient: { get } as unknown as HTTPClient });
  const read = provider.getNoteEvents.bind(provider);
  provider.getNoteEvents = async (...range) => {
    missed = null;
    if (!fresh) look = await lookAtIndex(services).catch((e) => Promise.reject((missed = e)));
    fresh = false;
    const { toBlock, deposits, spends, ragequits } = look.record;
    made = new Map([...deposits.map((d) => [d.commitment, d.time] as const), ...spends.flatMap((s) => s.outputs.map((o) => [o, s.time] as const))]);
    spent = new Map([...ragequits.map((r) => [r.nullifier, r.time] as const), ...spends.flatMap((s) => s.nullifiers.map((n) => [n, s.time] as const))]);
    ways.home(...deposits.map((d) => BigInt(d.commitment)));
    for (const s of spends) ways.paid(s.hash, s.outputs.map(BigInt));
    // The transport reads the sides of everything newer off this answer.
    await rpc.getLogsPaginated({ address: POOL.poolVault, events: poolAbi.filter((x) => x.type === "event"), fromBlock: toBlock + 1n } as never);
    return read(...range);
  };
  const differs = async () => {
    if (!approved) return undefined;
    const newest = await rpc.readContract({ address: POOL.aspRegistry, abi: approvedAbi, functionName: "latestASPRoot" } as never).catch(() => null);
    if (newest === null) return undefined;
    // Hashing takes a slow phone about a second, so each list is hashed only once.
    const list = approved.join();
    if (hashed?.list !== list) hashed = { list, root: await rootOf(approved.map((n) => numberToHex(BigInt(n)))) };
    return hashed.root !== null && BigInt(hashed.root) === newest ? null : new Error("0xbow's list of approved deposits and BNB Chain do not agree right now, so money that it has approved may look as if it were still being checked. Try again in a minute.");
  };
  return { provider, made: (n) => made.get(String(n)), spent: (n) => spent.get(String(n)) ?? 0, latest: () => look, missed: () => missed, differs };
}
const silent = async (): Promise<never> => {
  throw new Error("The pool's public index is not used here.");
};
const noIndex = { getRoot: silent, getLeaves: silent, getLabelStatus: silent, getASPPublicKey: silent, getEventSnapshot: silent, getNoteEvents: silent };

type Keystore = ReturnType<typeof createEvmKeystoreInteractor>;
/** Null when there is a hole in the list. */
async function rootOf(leaves: Hex[]): Promise<Hex | null> {
  if (leaves.length === 0 || leaves.length !== Object.keys(leaves).length) return null;
  return new MerkleService({ hashService: await PoseidonHashService.create() }).computeRoot(leaves);
}
/** The list of accounts must hash to a root the contract knows, or a proof made from it would fail. */
async function knownAccounts(keystore: Keystore): Promise<Hex[] | null> {
  const leaves = await answered(keystore.getKeystoreLeaves());
  const root = await rootOf(leaves);
  return root && (await answered(keystore.isKnownRoot(root))) ? leaves : null;
}
/**
 * Stops when the index has left out a note: its owner's wallet would look empty. The
 * contract knows older roots too, so the list has to hash to the newest one, or a list
 * that ends too early would pass for whole. `fresh` makes a new reader for each try: one
 * never asks again about a block that it has asked about, not even a node that was behind.
 */
export async function assertEveryNote<V extends Pick<ReturnType<typeof createEvmPoolVaultInteractor>, "getStateLeaves">>(chain: Pick<Chain, "readContract">, fresh: () => V): Promise<V> {
  for (let tries = 1; ; tries++) {
    const vault = fresh();
    const root = await rootOf(await answered(vault.getStateLeaves()));
    const at = await answered(chain.readContract({ address: POOL.poolVault, abi: rootsAbi, functionName: "currentRootIndex" }));
    const newest = await answered(chain.readContract({ address: POOL.poolVault, abi: rootsAbi, functionName: "roots", args: [BigInt(at)] }));
    if (root && BigInt(root) === newest) return vault;
    if (tries === 3) throw new Error("The pool's public list could not be read in full. Your money has not moved. Try again in a minute.");
    // Somebody may have paid at this very moment. What is newer than the index comes from the chain.
    await new Promise((r) => setTimeout(r, 1_500));
  }
}

/** What spend.ts needs of a session and the SDK does not show: the number that shows a note as spent, and the pool's public record as the last look at the notes found it. */
export const insides = new WeakMap<object, { nullifierOf: (commitment: Hex) => bigint; latest: () => PublicRecord | null }>();

/** Why nobody could say when a note was made, in words for the person. */
const reason = (e: unknown): Error => {
  for (let x = e; x instanceof Error; x = x.cause) if (x instanceof NotYet) return x;
  return unanswered(e);
};
interface Truth {
  /** See `chainReader`. */
  unread: ReadonlyMap<bigint, unknown>;
  /** What the pool's public record says about everybody's notes that were taken out in public. */
  takenOut: () => readonly Pick<Ragequit, "commitment" | "nullifier">[];
  nullifierOf: (commitment: Hex) => bigint;
}
/**
 * Two cases in which the SDK is careful, and its list of notes misleads all the same.
 * When nobody says when a note was made, it leaves the note out until its next look and
 * tells only its log, and all the money seems to be gone: here there is no list then.
 * And a public exit that the index names counts for it only once a node has shown the
 * block of the exit, so that a wrong index takes no note away. But free nodes forget a
 * block within the hour, and the money would count as still in the pool. Next to every
 * exit stands a number that only the owner of the note could have worked out, so a list
 * that has the right one tells the truth. test/sdk.test.ts shows both on the bare SDK.
 */
export function corrected(session: Pick<EvmPoolSession, "exportAccount">, { unread, takenOut, nullifierOf }: Truth) {
  const all = session.exportAccount.bind(session);
  session.exportAccount = async () => {
    for (const e of unread.values()) throw reason(e);
    const account = await all();
    const shown = new Map(takenOut().map((r) => [BigInt(r.commitment), BigInt(r.nullifier)]));
    const gone = (n: { commitment: string; status: string }) => n.status !== "SPENT" && shown.has(BigInt(n.commitment)) && shown.get(BigInt(n.commitment)) === nullifierOf(n.commitment as Hex);
    // They stay on the list: the payment that left one over is read with its help.
    return { ...account, notes: account.notes.map((n) => (gone(n) ? { ...n, status: NoteStatus.EXITED } : n)) };
  };
}

export interface Pool extends Omit<Keys, "secret"> {
  session: EvmPoolSession;
  /** Sends refills, asked through our own server. Null when it did not answer, and in a session that can only take out in public. */
  relayer: RelayerInfo | null;
  /**
   * The same relayer asked straight, for money that goes home: our server must not hear where that is.
   * It sees this device's IP address, so it is not asked before the payment. The answer is null when it is silent.
   */
  home: (() => Promise<RelayerInfo | null>) | null;
  address: Address;
  chain: Chain;
  send: Send;
  keystore: Keystore;
  /** The pool's public record as the last look at the notes found it. Null in a session that does without. */
  latest(): PublicRecord | null;
  /** The deposits it had refused by then. Null when nobody could say. */
  screening(): Screening | null;
  /** Why `latest` is older than the last look at the notes. Null when it is not. */
  missed(): unknown;
  /** What to say when 0xbow's list of approved deposits is not the one in the contract. Asked only while money seems to wait for its approval, and when no proof could be made. Undefined: nobody could say. */
  differs(): Promise<Error | null | undefined>;
}

/**
 * Stops unless the keys in this session are the ones the pool's keystore holds
 * for this wallet. A deposit under any other keys could never be taken out.
 */
export async function assertMyKeystore({ address, keys, chain, keystore }: Pick<Pool, "address" | "keys" | "chain" | "keystore">): Promise<void> {
  const on = await readRegistration(chain, address);
  if (!on) throw new Error("BNB Chain does not show this account in the pool right now. Nothing was moved. Try again in a minute.");
  await assertSameKeys(address, keys, on);
  const [leaves, { leaf }] = await Promise.all([knownAccounts(keystore), hashesOf(address, keys)]);
  if (!leaves) throw new Error("The pool's list of accounts could not be read in full. Nothing was moved. Try again in a minute.");
  if (!leaves.some((l) => BigInt(l) === leaf)) throw new Error("The pool's list of accounts does not show this account's current key. If you just registered, try again in a minute. If you changed your keys in another Privacy Pools app, use that app.");
}

/** For everything that puts money in: the seal holds as long as the chain does not show the key that the notes are sealed to. */
export async function assertSealed({ address, keys, sealed, chain }: Pick<Pool, "address" | "keys" | "sealed" | "chain">): Promise<void> {
  if (!sealed || (await readRegistration(chain, address))?.viewingKey === BigInt(keys.viewingPublicKey)) throw new Error(UNSEALED);
}

/**
 * Registers this account with the pool, once. Continues where an earlier try
 * stopped, and does nothing when all is done. The SDK's own shortcut for this
 * shows the chain the viewing key that the notes are sealed to, and a quantum
 * computer could work the private half out. So the SDK leaves that key out here,
 * and the second one takes its place: the account looks like most others.
 */
export async function registerKeystore(pool: Pool, pause: () => Promise<void> = async () => {}): Promise<void> {
  const { address, chain, session } = pool;
  const on = await readRegistration(chain, address);
  if (on) await assertSameKeys(address, pool.keys, on);
  await session.executeRegisterKeystore(await session.prepareRegisterKeystore({ includeViewingKey: false }));
  if (!on) await pause();
  if (!on?.viewingKey) await pool.send((await pool.keystore.encodeSetViewingKey(pool.second.viewingPublicKey)) as TxRequest);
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
  /** Where 0xbow is asked. Nobody is asked by default: whoever asks shows an IP address. */
  services: Services;
  /**
   * For taking deposits back in public when the public index is down or wrong.
   * One that is wrong looks just like one that is right, so it is not asked at
   * all, nor is the relayer. `client` has to know the pool's past: see history.ts.
   */
  exitOnly?: boolean;
}

/** Opens this wallet's account in the pool, registered or not. */
export async function openPool({ account, client, ways, send, circuits, services, exitOnly }: PoolOptions): Promise<Pool> {
  const { address } = account;
  ways.home(address);
  const on = await readRegistration(client, address);
  const { keys, second, sealed } = await openKeys(account, on);
  // Only what the relayer pays out needs its answer.
  const details = exitOnly ? null : await askRelayer(services.relayer);
  const look = exitOnly ? null : await lookAtIndex(services);
  const record = look?.record;

  let index: Index | null = null;
  const unread = new Map<bigint, unknown>();
  const rpc = chainReader(client, { made: (note) => index?.made(note), spent: (n) => index?.spent(n) ?? 0, reach: () => index?.latest().record.toBlock }, unread);
  const keystore = createEvmKeystoreInteractor({ rpcInteractor: rpc, contractAddress: POOL.keystore, deploymentBlock: KEYSTORE_START_BLOCK }, { seed: record?.keystoreLeaves as never });
  if (!(await knownAccounts(keystore))) throw new Error("The pool's list of accounts could not be read in full. Nothing was moved. Try again in a minute.");
  const vault = record && (await assertEveryNote(client, () => createEvmPoolVaultInteractor({ rpcInteractor: rpc, contractAddress: POOL.poolVault, deploymentBlock: POOL_START_BLOCK }, { seed: record.stateLeaves as never })));

  index = look && indexOf(services, rpc, ways, look);
  const at = (url: string): RelayerInfo => ({ url, name: "0xbow", status: "active", chainId: CHAIN_ID, chainType: "evm", address: (details?.relayerAddress ?? RELAYER_ADDRESS) as Address, processorAddress: POOL.relay });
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
    stateLeafCacheSeed: (vault?.exportLeafCache() ?? { toBlock: BigInt(await answered(rpc.getBlockNumber())), leaves: [] }) as never,
    keystoreLeafCacheSeed: keystore.exportLeafCache() as never,
    persistentStorage: { type: "memory" },
  });
  builder
    .withRpcInteractor(rpc)
    .withWalletInteractor(sdkWallet(address, send) as never)
    .withYieldDeployments([{ ppRouter: PP_USDT_ROUTER, zap: PP_USDT_ZAP, ppUSDC: PP_USDT, ppUSDCDecimals: 18, underlying: USDT, underlyingDecimals: 18, underlyingSymbol: "USDT" }])
    .withCircuitArtifacts(circuits)
    .withRelayerInteractor(new RelayerInteractor({ relayers: [at(services.relayer)], httpClient: new HTTPClient(), addressSchema: AddressSchema }))
    .withAspDataProvider((index?.provider ?? noIndex) as never)
    .withNoteDiscoveryService(await finder(second));
  if (details) builder.withRelayerDetails(details);
  const session = (await builder.create()) as EvmPoolSession;
  const poseidon = await PoseidonHashService.create();
  const latest = () => index?.latest().record ?? null;
  const nullifierOf = (commitment: Hex) => BigInt(poseidon.hash([keys.privateNullifyingKey, commitment]));
  insides.set(session, { nullifierOf, latest });
  corrected(session, { unread, takenOut: () => latest()?.ragequits ?? [], nullifierOf });
  await answered(session.discoverNotes({ fromBlock: numberToHex(searchFrom(on, (await hashesOf(address, keys)).leaf, look)) }));
  const home = async () => (await askRelayer(services.home)) && at(services.home);
  return { session, relayer: details && at(services.relayer), home: exitOnly ? null : home, address, keys, second, sealed, chain: client, send, keystore, latest, screening: () => index?.latest().screening ?? null, missed: () => index?.missed() ?? null, differs: async () => index?.differs() };
}
