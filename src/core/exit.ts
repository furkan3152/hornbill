/**
 * Money that leaves a nest or changes inside it: builds the order, has it
 * signed once, and finds out from the chain what became of it.
 */
import { type Address, BaseError, type Hex, HttpRequestError, type PublicClient, TimeoutError, encodeAbiParameters, encodeFunctionData, getContractAddress, hexToBytes, isAddressEqual, keccak256, parseAbi, parseEventLogs, zeroAddress } from "viem";
import { type LeafStore, type NestFile, takeLeaf } from "./backup.ts";
import { ASSETS, ASSET_IDS, type AssetId, CHAIN_ID, LIFI_DIAMOND, POOL, PP_USDT, PP_USDT_ROUTER, PP_USDT_ZAP, USDT, factory as currentFactory } from "./config.ts";
import { quoteSwap } from "./lifi.ts";
import type { LmsKey } from "./lms.ts";
import { BNB, type Call, type Gain, MAX_ORDER_GAS, type Order, approveCall, factoryAbi, nestAbi, nestAddress, orderDigest, rehearsal, signOrder, transferCall } from "./nest.ts";
import { type Side, type Token, costBps, leastFor, mostCost, readPrices } from "./prices.ts";

export type NestReader = Pick<PublicClient, "multicall" | "readContract" | "getCode" | "call" | "getBlock" | "getLogs" | "getTransactionReceipt">;

export interface Arrival {
  symbol: string;
  decimals: number;
  expected: bigint;
  minimum: bigint;
}
export interface Exit extends Omit<Order, "deadline"> {
  /** Only this nest can sign it. */
  nest: Address;
  arrives: Arrival[];
  /** The worst case of the swap against the independent price. Null when nothing is swapped. */
  costBps: number | null;
  /** When the price was read, in ms. Only a swap has a price that ages. */
  quotedAt: number;
  /** What the swap gives and what it must bring, to be checked again before it is signed. */
  swap?: { give: Side; least: Side };
}

/** The price of a swap is too old or no longer good. Nothing was signed, and a new price is needed. */
export class StalePrice extends Error {}

const addressOf = (t: Token) => (t === "usdt" ? USDT : ASSETS[t].address);
const nameOf = (t: Token) => (t === "usdt" ? { symbol: "USDT", decimals: 18 } : { symbol: ASSETS[t].symbol, decimals: ASSETS[t].decimals });

/** Room for one plain call, and for the checks around all of them. */
const CALL_GAS = 100_000n;
const BASE_GAS = 60_000n;
const gasFor = (plainCalls: number, swap = 0n) => BASE_GAS + CALL_GAS * BigInt(plainCalls) + swap;

const balanceAbi = parseAbi(["function getEthBalance(address) view returns (uint256)", "function balanceOf(address) view returns (uint256)"]);
const MULTICALL: Address = "0xcA11bde05977b3631167028862bE2a173976CA11";

export interface Balances {
  asset: Record<AssetId, bigint>;
  usdt: bigint;
  bnb: bigint;
}
export async function nestBalances(client: Pick<NestReader, "multicall">, nest: Address): Promise<Balances> {
  const [usdt, ...rest] = await client.multicall({
    allowFailure: false,
    contracts: [USDT, ...ASSET_IDS.map(addressOf), MULTICALL].map((address) => ({ address, abi: balanceAbi, functionName: address === MULTICALL ? "getEthBalance" : "balanceOf", args: [nest] }) as const),
  });
  return { asset: Object.fromEntries(ASSET_IDS.map((id, i) => [id, rest[i]!])) as Record<AssetId, bigint>, usdt: usdt!, bnb: rest.at(-1)! };
}

/** Money sent to any of these is lost or goes in a circle. */
export function assertReceiver(to: Address, nest?: Address) {
  const factory = currentFactory();
  const never = [
    USDT, PP_USDT, PP_USDT_ROUTER, PP_USDT_ZAP, LIFI_DIAMOND, MULTICALL, "0x000000000000000000000000000000000000dEaD",
    ...Object.values(POOL),
    ...ASSET_IDS.map(addressOf),
    // The factory's first contract is the one all nests share.
    ...(factory ? [factory, getContractAddress({ from: factory, nonce: 1n })] : []),
  ] as Address[];
  if (nest && isAddressEqual(to, nest)) throw new Error("That is the vault itself. Nothing was sent. Choose another address.");
  // The lowest addresses belong to BNB Chain's own contracts.
  if (BigInt(to) < 0x10000n || never.some((a) => isAddressEqual(a, to))) throw new Error("That address belongs to a contract and nobody could take the money out again. Nothing was sent. Choose another address.");
}

/** A swap whose lower limit holds against LI.FI's own offer and against the independent price. */
async function fairSwap(o: { client: NestReader; nest: Address; from: Token; into: Token; amount: bigint; receiver: Address }) {
  const { from, into, amount } = o;
  const [prices, swap] = await Promise.all([readPrices(o.client), quoteSwap({ from: addressOf(from), into: addressOf(into), amount, holder: o.nest, receiver: o.receiver })]);
  const give = { token: from, amount };
  const least = leastFor(prices, give, into, mostCost(from, into));
  if (least === null) throw new Error("There is no independent price to check this swap against right now, so nothing was signed. Your money is still in the vault. You can take out the token itself, or try again later.");
  if (swap.expected < least) throw new Error("The best offer is too far below the market price, so nothing was signed. Your money is still in the vault. Try again later.");
  const minimum = swap.minimum > least ? swap.minimum : least;
  const token = addressOf(from);
  const calls: Call[] = [approveCall(token, LIFI_DIAMOND, amount), { to: LIFI_DIAMOND, value: 0n, data: swap.data }, approveCall(token, LIFI_DIAMOND, 0n)];
  return { calls, expected: swap.expected, minimum, gas: swap.gas, costBps: costBps(prices, give, { token: into, amount: minimum }), quotedAt: Date.now(), swap: { give, least: { token: into, amount: minimum } } };
}

/** A contract that refuses BNB would make the whole order fail. */
const takesBnb = (client: NestReader, from: Address, to: Address, value: bigint) => client.call({ account: from, to, value }).then(() => true, () => false);

/** Takes out everything there is of one asset, as itself or as USDT, together with the loose USDT and BNB. "usdt": only those two. */
export async function takeOut({ client, nest, to, asset, as }: { client: NestReader; nest: Address; to: Address; asset: Token; as: "usdt" | "token" }): Promise<Exit> {
  assertReceiver(to, nest);
  const held = await nestBalances(client, nest);
  const amount = asset === "usdt" ? 0n : held.asset[asset];
  const calls: Call[] = [];
  const gains: Gain[] = [];
  const arrives: Arrival[] = [];
  const arrive = (token: Address, name: { symbol: string; decimals: number }, expected: bigint, minimum: bigint) => {
    gains.push({ token, holder: to, least: minimum });
    arrives.push({ ...name, expected, minimum });
  };

  const sale = as === "usdt" && amount > 0n ? await fairSwap({ client, nest, from: asset, into: "usdt", amount, receiver: to }) : null;
  if (sale) calls.push(...sale.calls);
  else if (amount > 0n) {
    calls.push(transferCall(addressOf(asset), to, amount));
    arrive(addressOf(asset), nameOf(asset), amount, amount);
  }
  if (held.usdt > 0n) calls.push(transferCall(USDT, to, held.usdt));
  if (sale || held.usdt > 0n) arrive(USDT, nameOf("usdt"), (sale?.expected ?? 0n) + held.usdt, (sale?.minimum ?? 0n) + held.usdt);
  if (held.bnb > 0n && (await takesBnb(client, nest, to, held.bnb))) {
    calls.push({ to, value: held.bnb, data: "0x" });
    arrive(BNB, { symbol: "BNB", decimals: 18 }, held.bnb, held.bnb);
  }
  if (calls.length === 0) throw new Error("There is nothing of this in the vault.");
  return { nest, calls, gains, gas: gasFor(calls.length - (sale ? 1 : 0), sale?.gas), arrives, costBps: sale?.costBps ?? null, quotedAt: sale?.quotedAt ?? Date.now(), ...(sale && { swap: sale.swap }) };
}

/** Changes one token into another. The nest itself receives it. */
export async function swapInNest({ client, nest, from, into, amount }: { client: NestReader; nest: Address; from: Token; into: Token; amount: bigint }): Promise<Exit> {
  if (from === into) throw new Error("Choose two different assets.");
  const held = await nestBalances(client, nest);
  if (amount <= 0n || amount > (from === "usdt" ? held.usdt : held.asset[from])) throw new Error("The vault does not hold that much.");
  const { calls, expected, minimum, gas, ...rest } = await fairSwap({ client, nest, from, into, amount, receiver: nest });
  return { nest, calls, gains: [{ token: addressOf(into), holder: nest, least: minimum }], gas: gasFor(2, gas), arrives: [{ ...nameOf(into), expected, minimum }], ...rest };
}

/**
 * The code this app was built with: the factory and the contract its nests run.
 * test/spend.test.ts works it out from the compiled contracts and fails when it differs.
 */
export const NEST_CODE: Hex = "0xa2be9f51cec93ce38ea8fc1d65b15435b385db0c30d0e24beee27f89939999be";
/** The factory's code names the implementation it created, which is different on each deployment. */
export function codeOf(factoryCode: Hex, implementation: Address, nestCode: Hex): Hex {
  const bare = factoryCode.toLowerCase().replaceAll(implementation.slice(2).toLowerCase(), zeroAddress.slice(2)) as Hex;
  return keccak256(encodeAbiParameters([{ type: "bytes" }, { type: "bytes" }], [bare, nestCode]));
}

/** Before any money goes to a nest: its factory is the one we compiled, and it will build exactly this address for this key. */
export async function assertNest(client: Pick<NestReader, "getCode" | "readContract">, file: Pick<NestFile, "factory" | "nest" | "id" | "root">): Promise<void> {
  const { factory, nest, id, root } = file;
  const implementation = getContractAddress({ from: factory, nonce: 1n });
  const [factoryCode, nestCode] = await Promise.all([client.getCode({ address: factory }), client.getCode({ address: implementation })]);
  if (!factoryCode || !nestCode || codeOf(factoryCode, implementation, nestCode) !== NEST_CODE) throw new Error("The contract that builds this vault is not the one Hornbill knows, so nothing was sent to it.");
  const onChain = await client.readContract({ address: factory, abi: factoryAbi, functionName: "nestOf", args: [id, root] });
  if (!isAddressEqual(onChain, nest) || !isAddressEqual(nestAddress(factory, { id, root }), nest)) throw new Error("This vault's address does not belong to its key, so nothing was sent to it.");
}

/** What goes to the courier. Plain strings, so it can be saved and sent again byte for byte. */
export interface SignedOrder {
  factory: Address;
  nest: Address;
  id: Hex;
  root: Hex;
  leaf: number;
  order: { calls: { to: Address; value: string; data: Hex }[]; gains: { token: Address; holder: Address; least: string }[]; gas: string; deadline: string };
  sig: Hex;
  /** The last block before it was signed. */
  since: string;
  txHash?: Hex;
}
export type Settled = { state: "done" | "failed"; txHash: Hex } | { state: "open" } | { state: "expired" } | { state: "settled" };
/** `why`: what the courier said, or that it said nothing. `refused`: it made clear that it sent nothing. */
export type Sent = { state: "done" | "failed"; txHash: Hex } | { state: "open"; order: SignedOrder; why?: string; refused?: true };
export type SubmitStage = "sign" | "send" | "wait";

/** In chain time. A swap gets less, because its price ages while the order can still run. */
const VALID_SECONDS = 600n;
const SWAP_VALID_SECONDS = 180n;
const PRICE_MS = 90_000;
/** As many blocks as server/rpc.ts reads logs of at once. */
const PAGE = 10_000n;
/** A deadline counts as passed only this many seconds later, when no reorganised block can be older. */
const FINAL_SECONDS = 10n;
const WAIT_MS = 45_000;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

const unpack = ({ order }: SignedOrder): Order => ({
  calls: order.calls.map((c) => ({ ...c, value: BigInt(c.value) })),
  gains: order.gains.map((g) => ({ ...g, least: BigInt(g.least) })),
  gas: BigInt(order.gas),
  deadline: BigInt(order.deadline),
});

/** The transaction that any wallet can send in the courier's place. */
export function orderTx(o: SignedOrder): { chainId: 56; to: Address; value: "0"; data: Hex } {
  return { chainId: CHAIN_ID, to: o.factory, value: "0", data: encodeFunctionData({ abi: factoryAbi, functionName: "deployAndExecute", args: [o.id, o.root, unpack(o), o.sig] }) };
}

/** Whether a leaf can still sign. A nest that is not built yet has used none. */
async function leafUsed(client: NestReader, nest: Address, leaf: number, blockNumber?: bigint): Promise<boolean> {
  if (!(await client.getCode({ address: nest, blockNumber }))) return false;
  return client.readContract({ address: nest, abi: nestAbi, functionName: "used", args: [leaf], blockNumber });
}

type Logs = Awaited<ReturnType<NestReader["getTransactionReceipt"]>>["logs"];
/** The nest's own word on this order, whoever sent it. */
function verdict(signed: SignedOrder, logs: Logs): Extract<Settled, { txHash: Hex }> | null {
  const digest = orderDigest(signed.nest, CHAIN_ID, unpack(signed));
  const said = parseEventLogs({ abi: nestAbi, eventName: ["Executed", "Failed"], logs }).find((l) => isAddressEqual(l.address, signed.nest) && l.args.digest === digest && l.args.leaf === signed.leaf);
  return said ? { state: said.eventName === "Executed" ? "done" : "failed", txHash: said.transactionHash } : null;
}

/**
 * Asks the chain what became of a signed order. "failed": it was tried, and
 * nothing moved. "expired": it was never tried and never can be. "settled": it
 * can never run any more, but how it ended could not be found. "open": it may still run.
 */
export async function settleOrder({ client, order: signed }: { client: NestReader; order: SignedOrder }): Promise<Settled> {
  const receipt = signed.txHash && (await client.getTransactionReceipt({ hash: signed.txHash }).catch(() => null));
  const known = receipt ? verdict(signed, receipt.logs) : null;
  if (known) return known;
  const { timestamp, number } = await client.getBlock();
  const over = (time: bigint) => time > BigInt(signed.order.deadline) + FINAL_SECONDS;
  // Read at that same block: a node that lags behind it could call a used leaf unused.
  if (!(await leafUsed(client, signed.nest, signed.leaf, number))) return { state: over(timestamp) ? "expired" : "open" };
  // Somebody else may have sent the same bytes first.
  for (let fromBlock = BigInt(signed.since); fromBlock <= number; fromBlock += PAGE) {
    const last = fromBlock + PAGE - 1n;
    const toBlock = last < number ? last : number;
    const found = verdict(signed, await client.getLogs({ address: signed.nest, events: nestAbi.filter((x) => x.type === "event"), fromBlock, toBlock }));
    if (found) return found;
    if (toBlock < number && over((await client.getBlock({ blockNumber: toBlock })).timestamp)) break;
  }
  return { state: over(timestamp) ? "settled" : "open" };
}

const NO_COURIER = "Our server, which pays the network fee, is not working right now, so nothing was signed. Your money is still in the vault. Try again later.";
/** Whether the courier can serve an order now. */
export async function courierOpen(url: string): Promise<boolean> {
  const answer = await fetch(url, { signal: AbortSignal.timeout(15_000) })
    .then((r) => (r.ok ? (r.json() as Promise<{ open?: unknown } | null>) : null))
    .catch(() => null);
  return answer?.open === true;
}

interface Sending {
  client: NestReader;
  url: string;
  /** Keeps the signed order on this device. Null once nothing can come of it any more. */
  save: (order: SignedOrder | null) => void;
  onStage?: (s: SubmitStage) => void;
}

/** Sends the same bytes again. Safe at any time: a nest runs an order once. */
export async function resend({ client, url, order: signed, save, onStage }: Sending & { order: SignedOrder }): Promise<Sent> {
  let order = signed;
  let why: string | undefined;
  let refused = false;
  let wait = WAIT_MS;
  onStage?.("send");
  try {
    const { factory, id, root, order: body, sig } = signed;
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ factory, id, root, order: body, sig }), signal: AbortSignal.timeout(60_000) });
    const answer = (await res.json().catch(() => ({}))) as { hash?: unknown; error?: unknown; sent?: unknown };
    if (res.ok && typeof answer.hash === "string" && /^0x[0-9a-fA-F]{64}$/.test(answer.hash)) {
      order = { ...signed, txHash: answer.hash as Hex };
      save(order);
    } else if (typeof answer.error === "string") {
      why = answer.error;
      // An earlier try may be out, whatever the courier says of this one.
      refused = answer.sent === false && !signed.txHash;
      wait = 0;
    } else why = "Our server gave no clear answer.";
  } catch {
    why = "Our server did not answer.";
  }
  onStage?.("wait");
  const until = Date.now() + wait;
  do {
    // An unread chain says nothing, so the order stays open.
    const now = await settleOrder({ client, order }).catch(() => ({ state: "open" }) as const);
    if (now.state === "done" || now.state === "failed") {
      save(null);
      return now;
    }
    if (Date.now() < until) await pause(1500);
  } while (Date.now() < until);
  return { state: "open", order, ...(why && { why }), ...(refused && { refused }) };
}

const PRICE_MOVED = "The price has moved since you asked for it, so nothing was signed. Your money is still in the vault. Ask for a new price.";

/** The price feeds must still agree to what the swap brings at the least. */
async function assertFairStill(client: NestReader, swap: Exit["swap"]) {
  if (!swap) return;
  const { give, least } = swap;
  const now = leastFor(await readPrices(client), give, least.token, mostCost(give.token, least.token));
  if (now === null || least.amount < now) throw new StalePrice(PRICE_MOVED);
}

/** What a transaction costs before any of its code runs. */
const intrinsicGas = (data: Hex) => hexToBytes(data).reduce((sum, b) => sum + (b === 0 ? 4n : 16n), 21_000n);

/**
 * Tries the calls before a one-time key is used on them. Returns the gas to
 * sign for: the contract lets anyone submit with just that much, so the calls
 * must succeed with it. A node that cannot try them says nothing about them. Then
 * the courier's own trial and the short deadline have to do.
 */
async function rehearse(client: NestReader, { factory, id, root }: NestFile, exit: Exit): Promise<bigint> {
  const { run, probe, known } = rehearsal(factory, { id, root }, exit.calls, exit.gains);
  if ((await client.call(probe).catch(() => null))?.data !== known) return exit.gas;
  for (const gas of [exit.gas, exit.gas * 2n < MAX_ORDER_GAS ? exit.gas * 2n : MAX_ORDER_GAS]) {
    try {
      await client.call({ ...run, gas: gas + intrinsicGas(run.data) });
      return gas;
    } catch (e) {
      if (e instanceof BaseError && e.walk((x) => x instanceof HttpRequestError || x instanceof TimeoutError)) throw new Error("BNB Chain did not answer, so nothing was signed. Your money is still in the vault. Try again in a minute.");
    }
  }
  if (exit.swap) throw new StalePrice(PRICE_MOVED);
  throw new Error("BNB Chain would refuse this order now, so nothing was signed. Your money is still in the vault. Check the address and try again.");
}

/**
 * Signs the order with a fresh leaf and has the courier send it. Throws only
 * while nothing has been signed. After that the answer is what the chain says.
 * `alone`: only signs and saves it, for the user to send from a wallet.
 */
export async function submit({ client, url, file, key, leaves, exit, alone, save, onStage }: Sending & { file: NestFile; key: LmsKey; leaves: LeafStore; exit: Exit; alone?: boolean }): Promise<Sent> {
  const { factory, nest, id, root } = file;
  if (!isAddressEqual(exit.nest, nest)) throw new Error("This order was made for another vault. Nothing was signed.");
  const age = Date.now() - exit.quotedAt;
  // Below zero: the clock was set back meanwhile, so the age is not known.
  if (exit.swap && !(age >= 0 && age <= PRICE_MS)) throw new StalePrice("This price is too old, so nothing was signed. Your money is still in the vault. Ask for a new price.");
  if (!alone && !(await courierOpen(url))) throw new Error(NO_COURIER);
  const [gas] = await Promise.all([rehearse(client, file, exit), assertFairStill(client, exit.swap)]);
  const leaf = await takeLeaf(leaves, nest, (l) => leafUsed(client, nest, l));
  // The chain's clock and not the device's, which can be hours off.
  const { number, timestamp } = await client.getBlock();
  onStage?.("sign");
  const order: Order = { calls: exit.calls, gains: exit.gains, gas, deadline: timestamp + (exit.swap && !alone ? SWAP_VALID_SECONDS : VALID_SECONDS) };
  const signed: SignedOrder = {
    factory,
    nest,
    id,
    root,
    leaf,
    order: { calls: order.calls.map((c) => ({ ...c, value: String(c.value) })), gains: order.gains.map((g) => ({ ...g, least: String(g.least) })), gas: String(order.gas), deadline: String(order.deadline) },
    sig: signOrder(key, leaf, nest, CHAIN_ID, order),
    since: String(number),
  };
  save(signed);
  if (alone) return { state: "open", order: signed, why: "The order is signed and saved, and nobody has sent it yet." };
  return resend({ client, url, order: signed, save, onStage });
}
