/**
 * Sends a nest's signed order to BNB Chain and pays the gas, so the owner's
 * everyday wallet never touches the nest. It cannot change what was signed: the
 * nest checks the signature. If the courier is down, anyone can send the same
 * order from any wallet. It logs no orders and no signatures.
 */
import { type Address, type Hex, BaseError, ContractFunctionRevertedError, HttpRequestError, TimeoutError, createPublicClient, encodeFunctionData, erc20Abi, formatEther, hexToBytes, http, isAddress, keccak256, parseEther, parseUnits, stringToBytes } from "viem";
import { type PrivateKeyAccount, privateKeyToAccount } from "viem/accounts";
import { bsc } from "viem/chains";
import { ASSETS, CHAIN_ID, LIFI_DIAMOND, USDT, factory, knownFactory } from "../src/core/config.ts";
import { HSS_SIGNATURE_LEN, LMOTS_TYPE, LMS_TYPE, verifyHSS } from "../src/core/lms.ts";
import { BNB, type Call, type Gain, MAX_ORDER_GAS, type Order, factoryAbi, nestAddress, orderDigest, rehearsal } from "../src/core/nest.ts";
import { Limiter } from "./limit.ts";

const MAX_CALLS = 8;
const MAX_GAINS = 6;
/** An order's own gas, plus checking the signature, building the nest and the call data. */
const MAX_GAS = 5_000_000n;
/** What one order usually needs, to tell how long the purse lasts. */
const USUAL_GAS = 2_000_000n;
const MAX_DATA = 40_000;
const LONGEST = 3600n;
/** With less time than this left, an order could expire on its way. */
const SHORTEST = 30n;

/** About 1 USD of each. A nest with less than that in all is dust, and serving it would only drain the purse. */
const WORTH: [Address, bigint][] = [
  [USDT, parseUnits("1", 18)],
  [ASSETS.sgov.address, parseUnits("0.01", 18)],
  [ASSETS.xaut.address, parseUnits("0.0003", 6)],
  [ASSETS.btcb.address, parseUnits("0.00002", 18)],
  [ASSETS.wbnb.address, parseUnits("0.002", 18)],
];
const TOKENS = new Set(WORTH.map(([a]) => a.toLowerCase()));

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** 24 hours at 0.45 seconds a block. */
const DAY_BLOCKS = 192_000n;
const perVisitor = new Limiter(12, HOUR);
const perNest = new Limiter(6, HOUR);
const DAILY_BUDGET = parseEther("0.01");
/** In gwei, which a plain number holds. */
const DAILY_GWEI = Number(DAILY_BUDGET / 10n ** 9n);
const spent = new Limiter(DAILY_GWEI, DAY);
/**
 * Only half of the day's money is there for everybody. The other half is for
 * nests that have held real savings for a day, a few orders each. To use that up
 * too, a stranger has to leave the same amount lying in many nests at once.
 */
const spentOnAnyone = new Limiter(DAILY_GWEI / 2, DAY);
const SAVINGS_USD = 20n;
const saverTurns = new Limiter(4, DAY);
/** What transactions on their way may cost at most, until their receipts say what they did cost. */
const reserved = new Map<Hex, { gwei: number; saver: boolean; at: number }>();
const warned = new Limiter(1, HOUR);
const inGwei = (wei: bigint) => Number((wei + 10n ** 9n - 1n) / 10n ** 9n);

/** Orders already sent, by digest. None outlives its deadline by much, and the budget bounds how many there are. */
const sent = new Map<Hex, { hash: Hex; at: number }>();
/** How long a node may take to show a transaction or a nonce it was just given. */
const SETTLE_MS = 60_000;
let last: { nonce: number; at: number } | null = null;

const MAX_WAITING = 10;
let waiting = 0;
let queue: Promise<unknown> = Promise.resolve();
/** One order at a time, so two never take the same nonce. */
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  waiting++;
  const run = queue.then(job).finally(() => waiting--);
  queue = run.catch(() => {});
  return run;
}

const STAYS = "Nothing was sent and nothing moved.";
/** An answer for the user. */
class No extends Error {
  /** `clear`: it is certain that this order is not on its way. */
  constructor(readonly status: number, message: string, readonly clear = true) {
    super(message);
  }
}

/** A private key, or a long random secret such as a host's "Generate" button makes; its hash is the key then. */
function secretKey(text: string): Hex {
  if (/^(0x)?[0-9a-fA-F]{64}$/.test(text)) return `0x${text.replace(/^0x/, "")}`;
  // One that starts like a key and is not one was copied badly. Something short could be guessed.
  if (/^0x([0-9a-f]*$|.{58})/i.test(text)) throw new Error(`starts with 0x but has ${text.length - 2} characters after it and not 64 hex digits`);
  if (text.length < 32) throw new Error(`has only ${text.length} characters`);
  if (new Set(text).size < 10) throw new Error("repeats too few characters");
  if ([/[a-z]/, /[A-Z]/, /\d/].filter((kind) => kind.test(text)).length < 2) throw new Error("has only digits or only letters, so it does not look random");
  // Typed by hand: runs such as 1234 or aaaa, or the same piece again. By chance these are rare.
  const steps = [...text].slice(1).filter((c, i) => Math.abs(c.charCodeAt(0) - text.charCodeAt(i)) <= 1).length;
  const pieces = new Set([...text].slice(3).map((_, i) => text.slice(i, i + 4))).size;
  if (steps > text.length * 0.45 || pieces < (text.length - 3) * 0.9) throw new Error("has runs or repeats, so it does not look random");
  return keccak256(stringToBytes(text));
}
function purse(): PrivateKeyAccount | null {
  try {
    const text = process.env.COURIER_KEY?.trim();
    return text ? privateKeyToAccount(secretKey(text)) : null;
  } catch {
    return null;
  }
}
/** The courier's address, or why there is none. Never the key. */
export function purseAddress(): string | null {
  const text = process.env.COURIER_KEY?.trim();
  if (!text) return process.env.COURIER_KEY ? "none: COURIER_KEY is blank" : null;
  try {
    secretKey(text);
  } catch (e) {
    return `none: COURIER_KEY is neither a private key nor a long random secret. It ${(e as Error).message}.`;
  }
  return purse()?.address ?? "none: COURIER_KEY is not a usable private key";
}

const connect = () => createPublicClient({ chain: bsc, transport: http(process.env.BSC_RPC_URL || undefined, { timeout: 10_000, retryCount: 1, batch: true }), cacheTime: 0 });

const isHexOf = (v: unknown, bytes: number): v is Hex => typeof v === "string" && v.length === 2 + bytes * 2 && /^0x[0-9a-fA-F]*$/.test(v);
const isBytes = (v: unknown): v is Hex => typeof v === "string" && v.length <= MAX_DATA && /^0x([0-9a-fA-F]{2})*$/.test(v);
const isAddr = (v: unknown): v is Address => typeof v === "string" && isAddress(v, { strict: false });
const isUint = (v: unknown): v is string => typeof v === "string" && /^(0|[1-9]\d{0,77})$/.test(v) && BigInt(v) < 2n ** 256n;

/** Only what the app itself asks for: move a listed token, allow or call the swap contract, or send BNB. */
function allowed({ to, value, data }: Call): boolean {
  if (data === "0x") return value > 0n;
  if (value !== 0n) return false;
  if (to.toLowerCase() === LIFI_DIAMOND.toLowerCase()) return data.length >= 10;
  const spender = LIFI_DIAMOND.slice(2).toLowerCase();
  return TOKENS.has(to.toLowerCase()) && new RegExp(`^0x(a9059cbb0{24}[0-9a-f]{40}|095ea7b30{24}${spender})[0-9a-f]{64}$`, "i").test(data);
}

function parse(b: any) {
  const o = b?.order;
  if (!isAddr(b?.factory) || !isHexOf(b.id, 16) || !isHexOf(b.root, 32) || !isHexOf(b.sig, HSS_SIGNATURE_LEN) || !isUint(o?.gas) || !isUint(o.deadline) || !Array.isArray(o.calls) || !Array.isArray(o.gains)) return null;
  if (o.calls.length < 1 || o.calls.length > MAX_CALLS || !o.calls.every((c: any) => isAddr(c?.to) && isUint(c.value) && isBytes(c.data))) return null;
  if (o.gains.length < 1 || o.gains.length > MAX_GAINS || !o.gains.every((g: any) => isAddr(g?.token) && isAddr(g.holder) && isUint(g.least))) return null;
  const order: Order = {
    calls: o.calls.map((c: any): Call => ({ to: c.to, value: BigInt(c.value), data: c.data })),
    gains: o.gains.map((g: any): Gain => ({ token: g.token, holder: g.holder, least: BigInt(g.least) })),
    gas: BigInt(o.gas),
    deadline: BigInt(o.deadline),
  };
  return { factory: b.factory as Address, id: b.id as Hex, root: b.root as Hex, sig: b.sig as Hex, order };
}
type Signed = NonNullable<ReturnType<typeof parse>>;

function check({ factory, id, root, sig, order }: Signed) {
  if (!knownFactory(factory)) throw new No(400, `The courier does not know this kind of nest. ${STAYS}`);
  if (!order.calls.every(allowed)) throw new No(400, `The courier only moves the listed tokens and BNB, or swaps them. ${STAYS}`);
  if (!order.gains.every((g) => g.token === BNB || TOKENS.has(g.token.toLowerCase())) || !order.gains.some((g) => g.least > 0n)) throw new No(400, `The order does not say what must arrive, so the courier will not send it. ${STAYS}`);
  if (order.gas > MAX_ORDER_GAS) throw new No(400, `This order needs too much gas for the courier. ${STAYS}`);
  const nest = nestAddress(factory, { id, root });
  const digest = orderDigest(nest, CHAIN_ID, order);
  const key = hexToBytes(`0x${[LMS_TYPE, LMOTS_TYPE].map((n) => n.toString(16).padStart(8, "0")).join("")}${id.slice(2)}${root.slice(2)}`);
  // Checked here first, so a made-up signature costs no call to the node.
  if (!verifyHSS(key, hexToBytes(digest), hexToBytes(sig))) throw new No(400, `The signature does not fit this order. ${STAYS}`);
  return { nest, digest };
}

function checkTime(deadline: bigint) {
  const left = deadline - BigInt(Math.floor(Date.now() / 1000));
  if (left < SHORTEST) throw new No(422, "This order has expired or is about to, so it was not sent.");
  if (left > LONGEST) throw new No(400, `This order stays valid for more than an hour. ${STAYS}`);
}

type Client = ReturnType<typeof connect>;

/** The hash of an order that is already out, unless the network has lost it. */
async function already(client: Client, digest: Hex): Promise<Hex | null> {
  const s = sent.get(digest);
  if (!s) return null;
  if (Date.now() - s.at < SETTLE_MS) return s.hash;
  return client.request({ method: "eth_getTransactionByHash", params: [s.hash] }).then((seen) => (seen ? s.hash : null), () => s.hash);
}

/** About what a nest holds, in US cents, so several small balances add up. */
async function centsIn(client: Client, nest: Address, blockNumber?: bigint): Promise<bigint> {
  const held = await Promise.all(WORTH.map(([address]) => client.readContract({ address, abi: erc20Abi, functionName: "balanceOf", args: [nest], blockNumber })));
  return held.reduce((sum, n, i) => sum + (n * 100n) / WORTH[i]![1], 0n);
}
/** Whether a nest may use the money kept for savers. A day ago counts too: the same 20 USD can be passed on from nest to nest. */
async function isSaver(client: Client, nest: Address, cents: bigint): Promise<boolean> {
  if (cents < SAVINGS_USD * 100n || !saverTurns.room(nest)) return false;
  const before = await client.getBlockNumber().then((n) => centsIn(client, nest, n - DAY_BLOCKS)).catch(() => null);
  // Not every node remembers yesterday. Then what the nest holds now has to do.
  return before === null || before >= SAVINGS_USD * 100n;
}

/** Replaces what was set aside by what the receipts say. */
async function book(client: Client) {
  await Promise.all([...reserved].map(async ([hash, r]) => {
    const receipt = await client.getTransactionReceipt({ hash }).catch(() => null);
    // One that never shows may still land, so in the end it counts in full.
    if (!receipt && Date.now() - r.at < HOUR) return;
    if (!reserved.delete(hash)) return;
    const gwei = receipt ? inGwei(receipt.gasUsed * receipt.effectiveGasPrice) : r.gwei;
    spent.take("all", gwei);
    if (!r.saver) spentOnAnyone.take("all", gwei);
  }));
}
function affordable(gwei: number, saver: boolean): boolean {
  const all = [...reserved.values()];
  const sum = (l: typeof all) => l.reduce((n, r) => n + r.gwei, gwei);
  return spent.room("all", sum(all)) && (saver || spentOnAnyone.room("all", sum(all.filter((r) => !r.saver))));
}

function warnIfLow(balance: bigint, price: bigint) {
  if (balance < 10n * USUAL_GAS * price && warned.take("low")) console.warn(`The courier's purse is low: ${formatEther(balance)} BNB`);
}

async function deliver(client: Client, account: PrivateKeyAccount, s: Signed, nest: Address, digest: Hex): Promise<Hex> {
  const before = await already(client, digest);
  if (before) return before;
  checkTime(s.order.deadline);
  if (!perNest.room(nest)) throw new No(429, `The courier has served this nest several times in the last hour. ${STAYS} Try again in an hour.`);
  const [cents, price, balance] = await Promise.all([centsIn(client, nest), client.getGasPrice(), client.getBalance({ address: account.address }), book(client)]);
  if (cents < 100n) throw new No(400, "This nest holds too little for the courier to serve, so nothing was sent.");
  warnIfLow(balance, price);

  const args = [s.id, s.root, s.order, s.sig] as const;
  const call = { account: account.address, address: s.factory, abi: factoryAbi, functionName: "deployAndExecute", args, gasPrice: price } as const;
  const empty = new No(503, `The courier has run out of BNB for gas. ${STAYS} Try again later.`);
  if (balance < MAX_GAS * price) throw empty;
  // The estimate is the least gas that gets past the nest's own gas check. The rest is headroom for the calls.
  const least = await client.estimateContractGas(call);
  if (least > MAX_GAS) throw new No(400, `This order needs too much gas for the courier. ${STAYS}`);
  const gas = (least * 13n) / 10n < MAX_GAS ? (least * 13n) / 10n : MAX_GAS;
  const cost = gas * price;
  // The nest uses up a signature even when the calls fail, so an order that would fail must not go out.
  // Run with the real gas, price and sender: a target that tells a test from the real thing sees no difference.
  const { result: done } = await client.simulateContract({ ...call, gas });
  if (!done) throw new No(422, `This order would fail on BNB Chain now, perhaps because the price moved. ${STAYS}`);
  // The gas an order asks for sets the least that has to be paid out front, so it must be near what its calls use.
  const uses = await client.estimateGas(rehearsal(s.factory, s, s.order.calls, s.order.gains).run).catch(() => null);
  if (uses !== null && s.order.gas > 3n * uses + 300_000n) throw new No(400, `This order asks for far more gas than it needs. ${STAYS}`);
  const saver = await isSaver(client, nest, cents);
  if (!affordable(inGwei(cost), saver)) throw new No(503, `The courier has spent its gas money for today. ${STAYS} Try again tomorrow.`);

  const hash = await broadcast(client, account, { to: s.factory, data: encodeFunctionData({ abi: factoryAbi, functionName: "deployAndExecute", args }), gas, gasPrice: price }, empty);
  reserved.set(hash, { gwei: inGwei(cost), saver, at: Date.now() });
  if (saver) saverTurns.take(nest);
  perNest.take(nest);
  for (const [d, { at }] of sent) if (Date.now() - at > 2 * HOUR) sent.delete(d);
  sent.set(digest, { hash, at: Date.now() });
  return hash;
}

const unanswered = (e: unknown) => e instanceof BaseError && e.walk((x) => x instanceof HttpRequestError || x instanceof TimeoutError) !== null;

async function broadcast(client: Client, account: PrivateKeyAccount, tx: { to: Address; data: Hex; gas: bigint; gasPrice: bigint }, empty: No): Promise<Hex> {
  const pending = await client.getTransactionCount({ address: account.address, blockTag: "pending" });
  // A node behind the others may not count the last one yet.
  let nonce = last && Date.now() - last.at < SETTLE_MS ? Math.max(pending, last.nonce + 1) : pending;
  for (let again = true; ; again = false, nonce++) {
    const serializedTransaction = await account.signTransaction({ ...tx, type: "legacy", chainId: CHAIN_ID, nonce });
    const hash = keccak256(serializedTransaction);
    try {
      await client.sendRawTransaction({ serializedTransaction });
    } catch (e) {
      const text = e instanceof BaseError ? e.details : "";
      // No answer means it may be out. The hash lets the app look, and the same order can be sent again.
      if (unanswered(e)) {
        last = null;
        return hash;
      }
      if (again && /nonce too low|replacement transaction underpriced/i.test(text)) continue;
      if (/insufficient funds/i.test(text)) throw empty;
      if (!/already known/i.test(text)) throw e;
    }
    last = { nonce, at: Date.now() };
    return hash;
  }
}

const REFUSED: Record<string, string> = {
  Expired: "This order has expired, so it was not sent.",
  InvalidSignature: `The signature does not fit this order. ${STAYS}`,
};

function explain(e: unknown): No {
  if (e instanceof No) return e;
  if (unanswered(e)) return new No(502, `BNB Chain did not answer the courier. ${STAYS} Try again in a minute.`);
  const revert = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
  const name = revert instanceof ContractFunctionRevertedError ? revert.data?.errorName : undefined;
  if (name === "LeafAlreadyUsed") return new No(422, "This signature was used before. The order may already have run, so look at what is in the nest.", false);
  return new No(422, (name && REFUSED[name]) || `BNB Chain refused the order. ${STAYS}`);
}

export async function POST(req: Request): Promise<Response> {
  let known: Hex | null = null;
  try {
    const account = purse();
    if (!account || !factory()) throw new No(503, `The courier is not running. ${STAYS}`);
    const s = parse(await req.json().catch(() => null));
    if (!s) throw new No(400, `This is not an order for a nest. ${STAYS}`);
    const { nest, digest } = check(s);
    known = digest;
    const client = connect();
    const before = await already(client, digest);
    if (before) return Response.json({ hash: before });
    // Counted only now, so nobody can use up the turns of others with junk.
    if (!perVisitor.take(req.headers.get("x-client-ip") || "unknown")) throw new No(429, `Too many orders from your network. ${STAYS} Try again in an hour.`);
    if (waiting >= MAX_WAITING) throw new No(503, `The courier is busy. ${STAYS} Try again in a minute.`);
    return Response.json({ hash: await inTurn(() => deliver(client, account, s, nest, digest)) });
  } catch (e) {
    const { status, message, clear } = explain(e);
    // `sent: false` lets the app say that nothing is on its way. One that went out before may still land.
    return Response.json({ error: message, ...(clear && !(known && sent.has(known)) && { sent: false }) }, { status });
  }
}

async function isOpen(): Promise<boolean> {
  const account = purse();
  if (!account || !factory()) return false;
  try {
    const client = connect();
    const [price, balance] = await Promise.all([client.getGasPrice(), client.getBalance({ address: account.address }), book(client)]);
    warnIfLow(balance, price);
    const one = USUAL_GAS * price;
    return balance >= 3n * one && affordable(inGwei(one), true);
  } catch {
    return false;
  }
}

const FRESH_MS = 10_000;
let state: { at: number; open: Promise<boolean> } | null = null;
/** Whether the courier can serve, so the app can ask before anything is signed. */
export async function GET(): Promise<Response> {
  if (!state || Date.now() - state.at > FRESH_MS) state = { at: Date.now(), open: isOpen() };
  return Response.json({ open: await state.open });
}
