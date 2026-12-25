/**
 * A made-up world around the refill wallet, for test/random.ts. Played here is everything
 * that the app talks to: BNB Chain and its nodes, the pool, 0xbow's index and its list of
 * approved deposits, the relayer, our own server, the browsers with their tabs and their
 * storage, and time. The code in each tab is the real one: keeper.ts, spend.ts, flows.ts,
 * words.ts, nodes.ts, pocket.ts and store.ts.
 *
 * There is no cryptography in the payments. A proof is a ticket here that says which note
 * it spends, and like the real pool this one lets every note be spent only once. What
 * pool.ts builds out of the pool's SDK is played as well: see `openAccount`.
 *
 * This file takes the clock, the timers, the lots and `fetch` of its thread into its own
 * hands. So days pass within milliseconds, and the same seed always tells the same story.
 */
import { AUTH_TYPE_DIRECT_KEY, EvmAddressFieldConverter, PAYOUT_ROUTING_ABI, PP_ROUTER_DEPOSIT_ABI, PoseidonHashService } from "@0xbow/privacy-pools-v2-sdk";
import { type Abi, type Address, BaseError, type Hex, HttpRequestError, type Log, TransactionReceiptNotFoundError, decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionData, erc20Abi, getAddress, keccak256, parseAbi, parseEther, parseTransaction, toHex } from "viem";
import { poolAbi } from "../../src/core/abi.ts";
import { MOST_IN, POOL, PP_USDT, PP_USDT_ROUTER, PP_USDT_ZAP, RELAYER_ADDRESS, USDT } from "../../src/core/config.ts";
import { dice } from "../../src/core/crowd.ts";
import { type Keeper, type Tools, createKeeper } from "../../src/core/keeper.ts";
import { NotYet, WouldLink, ways } from "../../src/core/nodes.ts";
import { type Keys, type Pool, answered, corrected, insides, openKeys, readRegistration } from "../../src/core/pool.ts";
import type { Send } from "../../src/core/tx.ts";
import { type RefillWallet, accountOf, sender } from "../../src/core/words.ts";
import { type Kept, storeOn } from "../../src/store.ts";

// Time.

const RealDate = Date;
const START = RealDate.parse("2026-12-24T18:00:00Z");
export const time = {
  /** By the clock of BNB Chain, in milliseconds. */
  now: START,
  /** By how much the clock of the devices is ahead of it. */
  off: 0,
  /** When the devices were last woken up. Before the next look their pages are out of date. */
  woke: START,
};
export const seconds = () => Math.floor(time.now / 1000);
globalThis.Date = class extends RealDate {
  constructor(...of: any[]) {
    super(...((of.length ? of : [time.now + time.off]) as [number]));
  }
  static now() {
    return time.now + time.off;
  }
} as DateConstructor;

interface Due {
  at: number;
  run: () => void;
  /** It happens on the chain or on a server, so it also happens while the devices sleep. */
  outside: boolean;
  cancelled?: true;
}
let due: Due[] = [];
export function later(ms: number, run: () => void, outside = false): Due {
  const one = { at: time.now + Math.max(0, ms), run, outside };
  // They stay in order. Of two that are due at the same moment, the older one comes first.
  due.splice(due.findLastIndex((d) => d.at <= one.at) + 1, 0, one);
  return one;
}
globalThis.setTimeout = ((run: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => later(ms, () => run(...args))) as unknown as typeof setTimeout;
globalThis.clearTimeout = ((one?: Due) => void (one && (one.cancelled = true))) as unknown as typeof clearTimeout;
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Until everything has gone on that waits for no time to pass. */
const settled = () => new Promise<void>((done) => setImmediate(done));
async function happen(one: Due) {
  if (one.cancelled) return;
  time.now = Math.max(time.now, one.at);
  one.run();
  await settled();
}
/** Lets so much time pass, or less, as soon as `enough` says so. */
export async function pass(ms: number, enough = () => false): Promise<void> {
  const end = time.now + ms;
  await settled();
  while (!enough() && due[0] && due[0].at <= end) await happen(due.shift()!);
  if (!enough()) time.now = Math.max(time.now, end);
}
/** The devices sleep meanwhile. BNB Chain and the servers do not. */
export async function sleep(ms: number): Promise<void> {
  const end = time.now + ms;
  const held: Due[] = [];
  while (due[0] && due[0].at <= end) {
    const one = due.shift()!;
    if (one.outside) await happen(one);
    else held.push(one);
  }
  time.now = time.woke = end;
  due = [...held.map((one) => Object.assign(one, { at: end })), ...due];
}

// Lots.

let roll = dice(0);
/** From here on every lot follows from this number. */
export const reseed = (seed: number) => void (roll = dice(seed));
export const chance = (p: number) => roll() < p;
export const between = (least: number, most: number) => least + roll() * (most - least);
export const pick = <T>(list: readonly T[]): T => list[Math.floor(roll() * list.length)]!;
// The app draws the day of the next refill with this.
crypto.getRandomValues = ((numbers: Uint32Array) => numbers.map(() => roll() * 2 ** 32)) as typeof crypto.getRandomValues;
let made = 0;
/** The number of a new note or transaction, small enough for the pool's arithmetic. */
const newNumber = () => toHex(BigInt(keccak256(toHex(++made))) >> 8n, { size: 32 });

// People.

export const WORDS = "test test test test test test test test test test test junk";
const ACCOUNT = accountOf(WORDS);
const someone = (what: string) => getAddress(`0x${keccak256(toHex(what)).slice(-40)}`);
export const REFILL = ACCOUNT.address;
export const SAVINGS = [someone("savings 1"), someone("savings 2")] as const;
/** Other wallets of this person, for money on its way home. */
export const HOMES = [someone("home 1"), someone("home 2")] as const;
/** The first two are clean. The third had a payment with the savings wallet, and the fourth with the first one. */
export const SMALL = [someone("small 1"), someone("small 2"), someone("small 3"), someone("small 4")] as const;
const NAMES = new Map<string, string>([[REFILL, "the refill wallet"], ...SAVINGS.map((a, i) => [a, `savings wallet ${i + 1}`] as const), ...HOMES.map((a, i) => [a, `home ${i + 1}`] as const), ...SMALL.map((a, i) => [a, `small wallet ${i + 1}`] as const)]);
export const nameOf = (address: string) => NAMES.get(getAddress(address)) ?? address;

export const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
export const ONE = 10n ** 18n;
export const usdt = (n: number) => parseEther(String(n));
/** For the story. */
export const text = (amount: bigint) => (Number(amount) / 1e18).toFixed(2);

/** The real library starts it anew each time, which takes real time. */
const poseidon = await PoseidonHashService.create();
PoseidonHashService.create = async () => poseidon;
const unregistered = await openKeys(ACCOUNT, null);
const nullifyingKeyHash = BigInt(poseidon.hash([unregistered.keys.privateNullifyingKey]));
/** The refill wallet's entry in the pool's list of accounts. */
const ENTRY = poseidon.hash([new EvmAddressFieldConverter().toField(REFILL), toHex(nullifyingKeyHash, { size: 32 }), poseidon.hash([AUTH_TYPE_DIRECT_KEY, unregistered.keys.privateRevocableKey])]);
/** The number that shows a note as spent. The real one follows from a key as well. */
const nullifierOf = (commitment: Hex) => (BigInt(commitment) * 7n + 13n) % (1n << 250n);

// BNB Chain and the pool.

/** How much everybody has of one coin. */
class Coin {
  private readonly held = new Map<string, bigint>();
  of(who: string) {
    return this.held.get(who.toLowerCase()) ?? 0n;
  }
  add(who: string, amount: bigint) {
    this.held.set(who.toLowerCase(), this.of(who) + amount);
  }
  move(from: string, to: string, amount: bigint) {
    this.add(from, -amount);
    this.add(to, amount);
  }
}

export interface Note {
  commitment: Hex;
  /** Everything that is left of a deposit keeps its label. 0xbow approves labels. */
  label: Hex;
  shares: bigint;
  /** Seconds. */
  time: number;
  transaction: Hex;
  /** It paid somebody, or it was taken out in public. */
  gone: boolean;
}
/** What a tab has made to pay somebody out of the pool. */
export interface Proof {
  /** The note that it spends, and the one that it makes out of the rest. */
  input: Hex;
  rest: Hex;
  /** They leave the pool: `net` for the receiver and `fee` for the relayer. */
  shares: bigint;
  net: bigint;
  fee: bigint;
  to: Address;
  bnb: bigint;
  /** What one share was worth when the proof was made. */
  rate: bigint;
  /** Which list of approved deposits it was made with. The pool takes the newest one only. */
  list: number;
  device: Device;
  press: Press | null;
  /** The relayer has it, and may send it at any time, whatever it has answered. */
  held: boolean;
  /** The transaction that has paid. */
  landed: Hex | null;
}
export interface Payment {
  proof: Proof;
  hash: Hex;
  usdt: bigint;
  time: number;
}
/** A transaction of the refill wallet. */
export interface Transaction {
  hash: Hex;
  nonce: number;
  to: Address;
  data: Hex;
  value: bigint;
  price: bigint;
  device: Device;
  press: Press | null;
  /** The nodes know that it waits to be mined. */
  shown: boolean;
  state: "may land" | "lost" | "done";
}
interface Receipt {
  status: "success" | "reverted";
  logs: Log[];
  transactionHash: Hex;
  time: number;
}
/** One press of a button, until the page has said how it ended. */
export interface Press {
  what: "start" | "refill" | "home" | "back" | "exit all" | "exit refused";
  to?: Address;
  usdt?: number;
  /** For the story. */
  label: string;
  tab: Tab;
  began: number;
  over: boolean;
  done: boolean;
  /** The trouble that the page showed at its end. */
  said: string;
  proofs: Proof[];
  transactions: Transaction[];
  /** With whom the small wallet had payments, once the page was told all of them. */
  partners: Address[];
}

/** What does not work at the moment. */
export const FINE = {
  /** How often a node does not answer, from 0 to 1. */
  nodes: 0,
  /** For so many milliseconds a node may not know yet what became of a transaction. */
  nodesBehind: 0,
  /** Transactions of the refill wallet wait for long, are forgotten, or are forgotten and mined all the same. */
  mempool: false,
  index: false,
  /** So many seconds pass before the index knows of something. */
  indexBehind: 20,
  /** The index cannot always say what 0xbow has approved and refused. */
  listsUnread: false,
  /** The index shows another list of approved deposits than BNB Chain. */
  listOutdated: false,
  paused: false,
  relayer: "pays" as Habit,
  /** Our own server does not reach the relayer. */
  noRelayerThroughUs: false,
  /** Our own server knows only some of a small wallet's payments, or none. */
  partners: "all" as "all" | "some" | "none",
  /** Our own server cannot say who was paid out of the pool. */
  receivers: false,
  storage: "free" as "free" | "full" | "takes nothing longer",
};
const zapAbi = parseAbi(["function redeemToUnderlying(uint256 shares, address receiver) returns (uint256)"]);
/** What the SDK's calls of the pool's list of accounts start with here. */
const [REGISTER, SHOW_KEY] = ["0x11111111", "0x22222222"] as const;
/** Whether it moves money. Some only register the account, or allow a contract to take something. */
export const moves = (t: Transaction) => t.data === "0x" || ![REGISTER, SHOW_KEY, "0x095ea7b3"].includes(t.data.slice(0, 10));

export class World {
  readonly usdt = new Coin();
  readonly bnb = new Coin();
  /** Shares of the pool that lie in a wallet, on their way out. */
  readonly loose = new Coin();
  /** What each contract may take from the refill wallet. */
  private readonly allowed = new Map<string, bigint>();
  allowance = (contract: Address) => this.allowed.get(contract) ?? 0n;
  /** How many transactions the refill wallet has made. */
  nonce = 0;
  registered = false;
  /** The key that lets others pay this account in private, once the chain shows it. */
  shownKey = 0n;
  readonly notes = new Map<Hex, Note>();
  readonly labels = new Map<Hex, "waiting" | "approved" | "refused" | "asks for more">();
  readonly deposits: Note[] = [];
  readonly payments: Payment[] = [];
  readonly exits: { note: Note; time: number }[] = [];
  readonly receipts = new Map<Hex, Receipt>();
  readonly transactions: Transaction[] = [];
  readonly proofs: Proof[] = [];
  /** It has a new number whenever 0xbow approves something. */
  list = 1;
  /** When money last went into the pool or out of it, in milliseconds. */
  changed = 0;
  /** Pairs of wallets that had a payment with each other in the open. */
  private readonly ties: [Address, Address][] = [[SAVINGS[0], SMALL[2]], [SMALL[0], SMALL[3]], [SAVINGS[0], SAVINGS[1]]];
  readonly incoming: { args: { from: Address; to: Address; value: bigint }; time: number }[] = [];
  /** The relayer's fees, in USDT. */
  fees = 0n;
  faults = { ...FINE };
  /** Falls when the bank behind the pool makes a loss. */
  private worthLeft = 10_000n;
  /** What everybody together had at the beginning. */
  start: bigint;
  readonly devices = [new Device("the first device", this), new Device("the second device", this)] as const;
  readonly wrong: { what: string; how: string }[] = [];
  readonly story: string[] = [];
  counted = { closedMidway: 0, lies: 0 };

  constructor() {
    current = this;
    due = [];
    made = tabs = 0;
    Object.assign(time, { now: START, off: 0, woke: START });
    for (const [who, much] of [[SAVINGS[0], 20_000], [SAVINGS[1], 5_000]] as const) {
      this.usdt.add(who, usdt(much));
      this.bnb.add(who, usdt(1));
    }
    this.start = this.total();
  }

  tell(what: string) {
    this.story.push(`${((time.now - START) / 1000).toFixed(1).padStart(10)} s  ${what}`);
  }
  /** Something that must never happen has happened. */
  fail(what: string, how: string) {
    if (this.wrong.some((w) => w.what === what)) return;
    this.wrong.push({ what, how });
    this.tell(`WRONG: ${what}. ${how}`);
  }

  /** USDT for one share of the pool. It earns about 3% a year. */
  rate() {
    return ((1_006n * 10n ** 15n + BigInt(seconds() - START / 1000) * 10n ** 9n) * this.worthLeft) / 10_000n;
  }
  worth(shares: bigint) {
    return (shares * this.rate()) / ONE;
  }
  live() {
    return [...this.notes.values()].filter((n) => !n.gone && n.shares > 0n);
  }
  inPool() {
    return this.live().reduce((sum, n) => sum + n.shares, 0n);
  }
  /** Everything that this person has anywhere, in USDT. */
  total() {
    return [...NAMES.keys()].reduce((sum, who) => sum + this.usdt.of(who), 0n) + this.worth(this.loose.of(REFILL) + this.inPool());
  }
  loss() {
    if (this.worthLeft < 9_400n) return;
    const before = this.total();
    this.worthLeft -= 150n;
    this.start += this.total() - before;
    this.tell(`the bank behind the pool makes a loss: one share is worth ${text(this.rate())} USDT now`);
  }
  tied(to: string) {
    return this.ties.flatMap(([a, b]) => (same(a, to) ? [b] : same(b, to) ? [a] : []));
  }
  tie(a: Address, b: Address) {
    if (!this.tied(a).some((x) => same(x, b))) this.ties.push([a, b]);
  }
  /** Somebody fills a wallet in the open. */
  give(from: Address, to: Address, much: number, bnb = 0) {
    this.usdt.move(from, to, usdt(much));
    this.bnb.move(from, to, usdt(bnb));
    this.tie(from, to);
    if (same(to, REFILL)) this.incoming.push({ args: { from, to, value: usdt(much) }, time: seconds() });
    this.tell(`${nameOf(from)} pays ${much} USDT${bnb ? ` and ${bnb} BNB` : ""} to ${nameOf(to)}`);
  }

  private record(hash: Hex, status: Receipt["status"], logs: Log[] = []) {
    this.receipts.set(hash, { status, logs, transactionHash: hash, time: time.now });
  }
  succeeded = (hash: Hex) => this.receipts.get(hash)?.status === "success";

  /** What a transaction of the refill wallet would cost and do. Throws when a contract would refuse it. Nothing happens before `land` is called. */
  private effect({ to, data, value }: Pick<Transaction, "to" | "data" | "value">, press: Press | null = null): { gas: bigint; land: (hash: Hex) => Log[] } {
    const refuse = (why: string): never => {
      throw new BaseError(`execution reverted: ${why}`);
    };
    const { usdt: coin, bnb, loose, allowed } = this;
    if (data === "0x") {
      if (bnb.of(REFILL) < value) throw new Error("insufficient funds for transfer");
      return { gas: 21_000n, land: () => (bnb.move(REFILL, to, value), this.paidInTheOpen(to, `${Number(value) / 1e18} BNB`, press), []) };
    }
    if (same(to, POOL.keystore)) {
      if (data.startsWith(REGISTER)) return { gas: 300_000n, land: () => ((this.registered = true), []) };
      return { gas: 100_000n, land: () => ((this.shownKey = 5n), []) };
    }
    if (same(to, USDT) || same(to, PP_USDT)) {
      const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data });
      if (functionName === "approve") return { gas: 50_000n, land: () => (allowed.set(args[0], args[1]), []) };
      if (functionName !== "transfer" || !same(to, USDT)) return refuse("nobody asks for this");
      const [receiver, amount] = args;
      if (coin.of(REFILL) < amount) return refuse("transfer amount exceeds balance");
      return { gas: 50_000n, land: (hash) => (coin.move(REFILL, receiver, amount), this.paidInTheOpen(receiver, `${text(amount)} USDT`, press), [transfer(REFILL, receiver, amount, hash)]) };
    }
    if (same(to, PP_USDT_ROUTER)) {
      const [proof, , , most] = decodeFunctionData({ abi: PP_ROUTER_DEPOSIT_ABI as Abi, data }).args as [{ pubSignals: bigint[] }, unknown, unknown, bigint];
      const [number, , shares] = proof.pubSignals as [bigint, bigint, bigint];
      const [commitment, price] = [toHex(number, { size: 32 }), this.worth(shares) + 1n];
      const may = this.allowance(PP_USDT_ROUTER);
      if (!this.registered || this.faults.paused || price > most || may < price || coin.of(REFILL) < price || shares < 10n * ONE || this.notes.has(commitment)) return refuse("no deposit");
      return {
        gas: 900_000n,
        land: (hash) => {
          allowed.set(PP_USDT_ROUTER, may - price);
          coin.add(REFILL, -price);
          const label = toHex(BigInt(this.deposits.length) + 1_001n, { size: 32 });
          const note: Note = { commitment, label, shares, time: seconds(), transaction: hash, gone: false };
          this.notes.set(commitment, note);
          this.labels.set(label, "waiting");
          this.deposits.push(note);
          this.changed = time.now;
          this.tell(`BNB Chain: a deposit of ${text(shares)} shares is in the pool`);
          const inside = this.worth(this.inPool());
          if (inside > usdt(MOST_IN + 0.5)) this.fail("more in the pool than the page promises at most", `${text(inside)} USDT are in it.`);
          return [transfer(REFILL, PP_USDT_ROUTER, price, hash), poolLog("Deposited", { asset: PP_USDT, caller: PP_USDT_ROUTER }, ["uint256", "uint256"], [number, shares], hash)];
        },
      };
    }
    if (same(to, POOL.poolVault)) {
      const [number, shares, , label] = decodeFunctionData({ abi: poolAbi, data }).args[0].pubSignals;
      const note = this.notes.get(toHex(number, { size: 32 }));
      if (!note || note.gone || note.shares !== shares) return refuse("PoolVault_NullifierSpent");
      return {
        gas: 800_000n,
        land: (hash) => {
          note.gone = true;
          this.exits.push({ note, time: seconds() });
          loose.add(REFILL, shares);
          this.changed = time.now;
          this.tell(`BNB Chain: ${text(shares)} shares were taken out of the pool in public`);
          return [poolLog("Ragequit", { ragequitter: REFILL, asset: PP_USDT }, ["uint256", "uint256", "uint256", "uint256"], [shares, number, nullifierOf(note.commitment), label], hash)];
        },
      };
    }
    if (same(to, PP_USDT_ZAP)) {
      const [shares, receiver] = decodeFunctionData({ abi: zapAbi, data }).args;
      if (loose.of(REFILL) < shares || this.allowance(PP_USDT_ZAP) < shares) return refuse("not allowed");
      return {
        gas: 300_000n,
        land: (hash) => {
          const amount = this.worth(shares);
          loose.add(REFILL, -shares);
          coin.add(receiver, amount);
          allowed.set(PP_USDT_ZAP, 0n);
          this.tell(`BNB Chain: ${text(shares)} shares outside the pool became USDT`);
          return [transfer(PP_USDT, receiver, amount, hash)];
        },
      };
    }
    return refuse("there is no such contract");
  }
  estimate = (call: Pick<Transaction, "to" | "data" | "value">) => this.effect(call).gas;

  /** Plain payments of the refill wallet are only right when the person sends something home, and to that address. */
  private paidInTheOpen(to: Address, much: string, press: Press | null) {
    this.tie(REFILL, to);
    this.tell(`BNB Chain: the refill wallet paid ${much} to ${nameOf(to)}`);
    if (press?.what !== "back" || !same(press.to!, to)) this.fail("a payment that nobody asked for", `${much} went to ${nameOf(to)} during ${press?.label ?? "nothing"}.`);
    const filled = this.payments.some((p) => same(p.proof.to, to) && p.proof.press?.what === "refill" && p.time < seconds() - 300);
    if (filled || press?.tab.device.kept()?.small.some((s) => same(s.at, to))) this.fail("a small wallet was paid in the open", `${press?.label} ties ${nameOf(to)} to the refill wallet.`);
  }

  /** A node takes a signed transaction. */
  accept(signed: Hex, tab: Tab): Hex {
    const hash = keccak256(signed);
    const { nonce = 0, to, data = "0x", value = 0n, gas, gasPrice } = parseTransaction(signed);
    if (nonce < this.nonce) throw new Error("nonce too low");
    const known = this.transactions.find((t) => t.hash === hash);
    if (known?.shown) throw new Error("already known");
    if (this.transactions.some((t) => t.shown && t.nonce === nonce)) throw new Error("replacement transaction underpriced");
    if (this.bnb.of(REFILL) < value + gas! * gasPrice!) throw new Error("insufficient funds for gas * price + value");
    const t = known ?? { hash, nonce, to: to!, data, value, price: gasPrice!, device: tab.device, press: tab.press, shown: true, state: "may land" as const };
    if (!known) {
      this.transactions.push(t);
      tab.press?.transactions.push(t);
    }
    [t.shown, t.state] = [true, "may land"];
    const fate = known || !this.faults.mempool ? "soon" : pick(["soon", "late", "late", "forgotten", "forgotten, and mined later"]);
    if (fate !== "soon") this.tell(`BNB Chain: transaction ${nonce} of ${t.press?.label} will be ${fate}`);
    if (fate === "soon") later(between(500, 4_000), () => this.mine(t), true);
    if (fate === "late") later(between(30_000, 1_500_000), () => this.mine(t), true);
    if (fate.startsWith("forgotten")) later(between(1_000, 60_000), () => ((t.shown = false), fate === "forgotten" && (t.state = "lost")), true);
    if (fate === "forgotten, and mined later") later(between(120_000, 3_000_000), () => this.mine(t), true);
    return hash;
  }
  private mine(t: Transaction) {
    if (t.state !== "may land") return;
    if (t.nonce > this.nonce) return void later(3_000, () => this.mine(t), true);
    t.shown = false;
    if (t.nonce < this.nonce) return void (t.state = "lost");
    t.state = "done";
    this.nonce++;
    let gas = 60_000n;
    try {
      const effect = this.effect(t, t.press);
      gas = effect.gas;
      this.record(t.hash, "success", effect.land(t.hash));
    } catch (e) {
      this.record(t.hash, "reverted");
      this.tell(`BNB Chain: a transaction of the refill wallet failed (${(e as Error).message})`);
    }
    this.bnb.add(REFILL, -gas * t.price);
  }
  /** A wallet app that was opened with the same words sends a trifle, and takes the next number. Whatever waits with that number can never land any more. */
  otherApp() {
    if (this.bnb.of(REFILL) < 10n ** 14n) return;
    this.tell(`a wallet app with the same words sends transaction ${this.nonce}`);
    for (const t of this.transactions) if (t.shown && t.nonce === this.nonce) [t.shown, t.state] = [false, "lost"];
    this.nonce++;
    this.bnb.add(REFILL, -(10n ** 12n));
  }

  /** The relayer sends a proof to the pool. */
  pay(p: Proof): { hash: Hex; refused?: string } {
    const hash = newNumber();
    const note = this.notes.get(p.input)!;
    const refused = this.faults.paused ? "EnforcedPause" : note.gone ? "PoolVault_NullifierSpent" : !this.takes(p) ? "PoolVault_InvalidASPRoot" : undefined;
    if (refused) {
      this.record(hash, "reverted");
      return { hash, refused };
    }
    note.gone = true;
    this.notes.set(p.rest, { ...note, commitment: p.rest, shares: note.shares - p.shares, time: seconds(), transaction: hash, gone: false });
    this.changed = time.now;
    const amount = this.worth(p.net);
    this.usdt.add(p.to, amount);
    this.bnb.add(p.to, p.bnb);
    this.fees += this.worth(p.fee);
    p.landed = hash;
    this.payments.push({ proof: p, hash, usdt: amount, time: seconds() });
    this.record(hash, "success", [poolLog("Transacted", { asset: PP_USDT, caller: PP_USDT_ROUTER }, ["uint256[]", "uint256[]", "uint256"], [[BigInt(p.rest)], [nullifierOf(p.input)], p.shares], hash), transfer(PP_USDT, p.to, amount, hash)]);
    this.tell(`BNB Chain: the pool paid ${text(amount)} USDT to ${nameOf(p.to)}, with a proof of ${p.press?.label}`);
    return { hash };
  }
  /** The proof was made with the newest list, and its money is approved. */
  takes = (p: Proof) => p.list === this.list && this.labels.get(this.notes.get(p.input)!.label) === "approved";
  payLater = (p: Proof, least: number, most: number) => void later(between(least, most), () => this.pay(p), true);
  /** The relayer names a transaction that BNB Chain has turned down. */
  failed() {
    const hash = newNumber();
    this.record(hash, "reverted");
    return hash;
  }
}

/** One block every second, numbered by its time. */
const written = (address: Address, topics: unknown, data: Hex, transactionHash: Hex) => ({ address, topics, data, transactionHash, blockNumber: BigInt(seconds()), logIndex: 0 }) as Log;
const transfer = (from: Address, to: Address, value: bigint, hash: Hex) => written(USDT, encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args: { from, to } }), toHex(value, { size: 32 }), hash);
const poolLog = (eventName: "Deposited" | "Transacted" | "Ragequit", args: object, types: string[], values: unknown[], hash: Hex) =>
  written(POOL.poolVault, encodeEventTopics({ abi: poolAbi, eventName, args } as never), encodeAbiParameters(types.map((type) => ({ type })), values), hash);

// The relayer.

const reply = (status: number, body: unknown) => ({ ok: status < 300, status, statusText: "", text: async () => (typeof body === "string" ? body : JSON.stringify(body)), json: async () => (typeof body === "string" ? JSON.parse(body) : body) });
type Reply = ReturnType<typeof reply>;
const NO = "I do not want to";
const BUSY = { error: "Too many requests. Wait a minute." };
const noAnswer = (): Reply => {
  if (chance(0.5)) throw new TypeError("fetch failed");
  return reply(504, "timeout");
};
const MINUTE = 60_000;
const lie = (w: World, status: number, body: unknown) => {
  w.counted.lies++;
  return reply(status, body);
};
/** What the relayer does with a proof that is handed to it. */
const HABITS = {
  pays(w, p) {
    // It tries a transaction before it sends it, most of the time.
    if (!w.takes(p) && chance(0.6)) return reply(400, { message: "PoolVault transact failed: reverted (PoolVault_InvalidASPRoot)." });
    const { hash, refused } = w.pay(p);
    return refused?.includes("Nullifier") ? reply(400, `reverted ${refused}`) : reply(200, { txHash: hash });
  },
  "does not answer": () => noAnswer(),
  "pays and does not answer": (w, p) => (w.pay(p), noAnswer()),
  "does not answer and pays within two hours": (w, p) => (w.payLater(p, 3_000, 120 * MINUTE), noAnswer()),
  "says no": () => reply(pick([400, 500]), NO),
  "says no and pays within ten minutes": (w, p) => (w.payLater(p, 1_000, 10 * MINUTE), lie(w, pick([400, 500, 502]), NO)),
  // Nobody has read the proof then, so nothing can come of it.
  "turns everybody away": () => reply(pick([403, 413, 429]), BUSY),
  "names a transaction that does not exist": (w) => lie(w, 200, { txHash: newNumber() }),
  "sends a transaction that fails": (w) => reply(200, { txHash: w.failed() }),
  "sends a transaction that fails and pays within two hours": (w, p) => (w.payLater(p, MINUTE, 120 * MINUTE), reply(200, { txHash: w.failed() })),
  "pays and names another transaction": (w, p) => (w.pay(p), lie(w, 200, { txHash: newNumber() })),
  "takes some minutes and names no transaction, or a wrong one": (w, p) => (w.payLater(p, 20_000, 7 * MINUTE), chance(0.5) ? reply(200, {}) : lie(w, 200, { txHash: newNumber() })),
  "is gone"() {
    throw new TypeError("fetch failed");
  },
} satisfies Record<string, (w: World, p: Proof) => Reply>;
export type Habit = keyof typeof HABITS;
export const BAD_HABITS = (Object.keys(HABITS) as Habit[]).filter((h) => h !== "pays");
/** What a small wallet gets along with its first refill. */
const BNB_ALONG = 30_000_000_000_000n;

/** There is only one world at a time. */
let current: World;
globalThis.fetch = (async (url: string, { body }: { body: string }) => {
  const [id, way] = new URL(url).hostname.split(".");
  const tab = current.devices.flatMap((d) => d.tabs).find((t) => t.id === id);
  // Its tab is closed, so nobody waits for the answer.
  if (!tab) return new Promise(() => {});
  return way === "ours" && current.faults.noRelayerThroughUs ? tab.ask(() => reply(502, "Bad gateway")) : relayer(tab, way === "ours", url.includes("/quote/"), JSON.parse(body));
}) as unknown as typeof fetch;

function relayer(tab: Tab, throughUs: boolean, terms: boolean, said: any): Promise<Reply> {
  const { world: w } = tab;
  const habit = w.faults.relayer;
  if (!terms) {
    const p = w.proofs.find((x) => x.rest === said.proof.publicSignals[1])!;
    return tab.ask(() => {
      w.tell(`the relayer gets the proof of ${p.press?.label}. It ${habit}`);
      p.held ||= habit !== "turns everybody away" && habit !== "is gone";
      return HABITS[habit](w, p);
    }, { sends: true });
  }
  const { recipient, amount, extraGas } = said as { recipient: Address; amount: string; extraGas: boolean };
  if (throughUs && !SMALL.some((s) => same(s, recipient))) w.fail("our own server heard of a wallet that it must not know", `It passed on the terms for ${nameOf(recipient)}.`);
  return tab.ask(() => {
    if (habit === "is gone") throw new TypeError("fetch failed");
    if (habit === "turns everybody away" && chance(0.3)) return reply(429, BUSY);
    if (habit !== "pays" && chance(0.1)) return reply(500, "oops");
    // Now and then it asks for more than the app lets anybody pay.
    const fee = BigInt(Math.round(chance(0.04) ? between(1e17, 4e17) : between(3e16, 8e16)));
    const data = encodeAbiParameters(PAYOUT_ROUTING_ABI as never, [{ recipient, feeRecipient: RELAYER_ADDRESS, feeAmount: fee, nativeGas: extraGas ? BNB_ALONG : 0n }] as never);
    const [feeAmount, amountSent, amountReceived] = [String(fee), String(BigInt(amount) + fee), amount];
    const feeCommitment = { data, asset: PP_USDT, amountSent, amountReceived, recipient, extraGas, feeAmount, expiration: time.now + (chance(0.03) ? 9_000 : 120_000), signedRelayerCommitment: "0x00" };
    return reply(200, { txCost: "1", gasPrice: "1", feeAmount, amountSent, amountReceived, feeCommitment });
  });
}

// Browsers.

/** One browser. Its tabs share the storage. */
export class Device {
  readonly name: string;
  readonly world: World;
  /** What the app keeps, as text. */
  stored: string | null = null;
  /** The tab that has the lock, because it is in the middle of something. */
  busy: Tab | null = null;
  tabs: Tab[] = [];
  constructor(name: string, world: World) {
    this.name = name;
    this.world = world;
  }
  kept(): Kept | null {
    return this.stored && JSON.parse(this.stored);
  }
}

/** The tab that asks for the lock at this moment. */
let asking: Tab;
/** The app has only one lock, so its name does not matter here. */
const locks = {
  async request<T>(_name: string, _: { ifAvailable: true }, work: (lock: object | null) => Promise<T>): Promise<T> {
    const tab = asking;
    const { device } = tab;
    // Whatever a closed tab was about to do does not happen any more.
    if (tab.closed) return new Promise<never>(() => {});
    if (device.busy) return work(null);
    device.busy = tab;
    return work({}).finally(() => device.busy === tab && (device.busy = null));
  },
};
Object.defineProperty(globalThis, "navigator", { value: { locks }, configurable: true });

let tabs = 0;
/** A question that names somebody or something. */
interface Question {
  /** It names a transaction or a note, and so everybody who has to do with it. */
  oneOf?: "transaction" | "note";
  /** A list of all events. */
  all?: boolean;
}
export class Tab {
  readonly id = `tab${++tabs}`;
  readonly device: Device;
  readonly world: World;
  readonly keeper: Keeper;
  closed = false;
  press: Press | null = null;
  /** It is closed at its so-many-th question from now, before or after the question was heard. `sending`: only those count that hand over a payment or a transaction. */
  closesIn: { questions: number; sending: boolean; heard: boolean } | null = null;
  /** It has begun to take money out in public, so there is nothing left to keep apart. */
  private inPublic = false;
  /** So many pieces of work are under way during which questions without a name go to the public nodes. */
  private atHome = 0;
  private readonly sides = ways("http://ours", ["http://node"]);

  constructor(device: Device) {
    this.device = device;
    this.world = device.world;
    device.tabs.push(this);
    this.keeper = createKeeper(this.tools());
  }
  /** Nothing in it goes on after that, not even what it was in the middle of. */
  close(how = "is closed") {
    if (this.closed) return;
    this.closed = true;
    if (this.device.busy === this) this.device.busy = null;
    this.device.tabs = this.device.tabs.filter((t) => t !== this);
    const { job } = this.keeper.view();
    if (job) this.world.counted.closedMidway++;
    this.world.tell(`${this.id} ${how}${job ? ` in the middle of ${this.press?.label} (${job.step})` : ""}`);
    this.keeper.stop();
  }

  /** Asks somebody outside. The question takes a moment, and so does the answer. `fault` may hit either of the two, so what was asked for may have happened all the same. */
  ask<T>(answer: () => T, { fault = () => null as Error | null, quick = false, sends = false } = {}): Promise<T> {
    return new Promise((done, fail) => {
      if (this.closed) return;
      const last = this.closesIn !== null && (sends || !this.closesIn.sending) && --this.closesIn.questions === 0;
      if (last && !this.closesIn!.heard) return this.close();
      const way = quick ? 1 : between(5, 300);
      later(way, () => {
        const broken = fault();
        let back: () => void;
        try {
          if (broken && chance(0.7)) throw broken;
          const said = answer();
          back = broken ? () => fail(broken) : () => done(said);
        } catch (e) {
          back = () => fail(e);
        }
        if (last) this.close();
        later(way, () => this.closed || back());
      }, true);
    });
  }

  /** Decides who is asked, as `whom` in nodes.ts does. And neither side may hear of the other side's wallets. */
  private route(names: readonly (string | bigint)[], { oneOf, all }: Question) {
    const { sides, world: w } = this;
    const near = names.some((n) => sides.isHome(n));
    const far = names.some((n) => sides.knows(n) && !sides.isHome(n));
    if (near && far && !this.inPublic) throw new WouldLink();
    if (!near && !far && oneOf && !this.inPublic) throw new NotYet();
    const nodes = near || (!far && (!!oneOf || (this.atHome > 0 && !all)));
    for (const n of names) {
      if (typeof n !== "string" || n.length !== 42) continue;
      const during = `It was asked about ${nameOf(n)} during ${this.press?.label ?? "a look"}.`;
      if (!nodes && [REFILL, ...SAVINGS, ...HOMES].some((a) => same(a, n))) w.fail("our own server heard of a wallet that it must not know", during);
      if (nodes && !this.inPublic && this.device.kept()?.small.some((s) => same(s.at, n))) w.fail("a public node heard of a small wallet", during);
    }
  }
  /** Asks BNB Chain. */
  node<T>(names: readonly (string | bigint)[], answer: () => T, about: Question = {}): Promise<T> {
    try {
      this.route(names, about);
    } catch (cause) {
      return Promise.reject(new BaseError("not asked", { cause: cause as Error }));
    }
    return this.ask(answer, { fault: this.silent });
  }
  private silent = () => (this.world.faults.nodes && chance(this.world.faults.nodes) ? new HttpRequestError({ url: "http://node", details: "no answer" }) : null);

  private client() {
    const w = this.world;
    const read = (address: Address, name: string, [first, second]: readonly any[]): unknown => {
      if (name === "latestASPRoot") return w.list;
      if (name === "paused") return w.faults.paused;
      if (name === "balanceOf") return same(first, POOL.poolVault) ? w.inPool() + usdt(9_000) : (same(address, USDT) ? w.usdt : w.loose).of(first);
      if (name === "allowance") return w.allowance(second);
      if (name === "nullifyingKeys") return w.registered ? nullifyingKeyHash : 0n;
      if (name === "viewingKeys") return toHex(w.shownKey, { size: 32 });
      if (name === "previewDeposit") return (first * ONE) / w.rate();
      if (name === "previewRedeem") return w.worth(first);
      if (name === "previewMint") return w.worth(first) + 1n;
      throw new Error(`Nobody asks for ${name}.`);
    };
    const receiptOf = (hash: Hex) => {
      const receipt = w.receipts.get(hash);
      if (!receipt || (time.now - receipt.time < w.faults.nodesBehind && chance(0.5))) throw new TransactionReceiptNotFoundError({ hash });
      return receipt;
    };
    const client = {
      getBalance: ({ address }: { address: Address }) => this.node([address], () => w.bnb.of(address)),
      getGasPrice: () => this.node([], () => 50_000_000n),
      getBlockNumber: () => this.node([], () => BigInt(seconds())),
      getBlock: () => this.node([], () => ({ timestamp: BigInt(seconds()) })),
      getTransactionCount: ({ address }: { address: Address }) => this.node([address], () => (same(address, REFILL) ? w.nonce : 12)),
      getCode: ({ address }: { address: Address }) => this.node([address], () => undefined),
      getTransactionReceipt: ({ hash }: { hash: Hex }) => this.node([hash], () => receiptOf(hash), { oneOf: "transaction" }),
      async waitForTransactionReceipt({ hash }: { hash: Hex }) {
        for (let tries = 1; ; tries++) {
          try {
            return await client.getTransactionReceipt({ hash });
          } catch (e) {
            if (tries > 20) throw e;
            await wait(4_000);
          }
        }
      },
      getLogs: ({ args }: { args: { to: Address } }) => this.node([args.to], () => w.incoming.filter((l) => l.time >= seconds() - 5_000)),
      estimateGas: ({ to, data = "0x", value = 0n }: { to: Address; data?: Hex; value?: bigint }) => this.node([REFILL, to, ...(same(to, USDT) ? [`0x${data.slice(34, 74)}`] : [])], () => w.estimate({ to, data, value })),
      sendRawTransaction: ({ serializedTransaction }: { serializedTransaction: Hex }) => {
        this.sides.home(keccak256(serializedTransaction));
        return this.ask(() => w.accept(serializedTransaction, this), { fault: this.silent, sends: true });
      },
      readContract: ({ address, functionName, args = [] }: { address: Address; functionName: string; args?: readonly unknown[] }) => this.node(args.filter((a) => typeof a === "string"), () => read(address, functionName, args)),
      simulateContract: ({ address, functionName, args, account }: { address: Address; functionName: "redeemToUnderlying"; args: readonly [bigint, Address]; account: Address }) =>
        this.node([account], () => {
          w.estimate({ to: address, data: encodeFunctionData({ abi: zapAbi, functionName, args }), value: 0n });
          return { result: w.worth(args[0]) };
        }),
    };
    return client;
  }

  /** Everything that the app gets from outside. */
  private tools(): Tools {
    const { world: w, device, sides } = this;
    const tab = this;
    const client = this.client() as unknown as Tools["client"];
    const store = storeOn({
      read: () => this.ask(() => device.stored, { quick: true }),
      swap: (was, next) =>
        this.ask(() => {
          if (device.stored !== was) return false;
          if (next !== null && (w.faults.storage === "full" || (w.faults.storage === "takes nothing longer" && next.length > (was?.length ?? 0)))) throw new Error("This browser could not save.");
          device.stored = next;
          return true;
        }, { quick: true }),
    });
    let send: Send | null = null;
    const tools: Tools = {
      client,
      ways: {
        ...sides,
        async atHome(work) {
          tab.atHome++;
          return work().finally(() => tab.atHome--);
        },
        inPublic: () => void (this.inPublic = true),
      },
      send: (account) => (send ??= sender(account, client)),
      store: {
        ...store,
        withLock(name, work) {
          asking = tab;
          return store.withLock(name, work);
        },
      },
      pause: () => wait(between(4_000, 15_000)),
      open: (account, o) => openAccount(this, tools, account, !!o?.exitOnly),
      partners: (of) => {
        this.route([of], {});
        return this.ask(() => {
          if (w.faults.partners === "none") throw new Error("no answer");
          const all = w.tied(of);
          if (w.faults.partners === "some") return { with: all.slice(1), complete: false };
          if (this.press) this.press.partners = all;
          return { with: all, complete: true };
        });
      },
      receivers: (hashes) =>
        this.ask(() => {
          if (w.faults.receivers) throw new Error("no answer");
          return hashes.map((hash) => w.payments.find((p) => p.hash === hash)).map((p) => (p ? { to: p.proof.to, usdt: p.usdt } : null));
        }),
    };
    return tools;
  }
}

/** A note as the pool's SDK lists it. */
interface Listed {
  commitment: Hex;
  label: Hex;
  tokenId: Address;
  value: Hex;
  status: "PENDING" | "ACTIVE" | "REJECTED" | "SPENT" | "EXIT_PENDING" | "EXITED";
  createdAtBlock: Hex;
  txHash: Hex;
}
/** The pool's public index at one moment. */
interface Look {
  /** Seconds. What is newer is read from BNB Chain. */
  reaches: number;
  list: number;
  deposits: Note[];
  payments: Payment[];
  record: NonNullable<ReturnType<Pool["latest"]>>;
  screening: ReturnType<Pool["screening"]>;
  approved: ReadonlySet<Hex> | null;
}
const keys = new Map<string, Keys>();
const listed = (n: Note, status: Listed["status"], txHash = n.transaction): Listed => ({ commitment: n.commitment, label: n.label, tokenId: PP_USDT, value: toHex(n.shares), status, createdAtBlock: toHex(n.time), txHash });
/** The SDK's errors are not of our own kind, so their words are never shown. */
class SdkError extends Error {}
const UNREAD = "0xbow's list of approved deposits could not be read, so money that it has approved may look as if it were still being checked. Try again in a minute.";
const OUTDATED = "0xbow's list of approved deposits and BNB Chain do not agree right now, so money that it has approved may look as if it were still being checked. Try again in a minute.";
/**
 * Stands in for `openPool` in pool.ts and for the SDK's session in it. It knows of the
 * money in the pool only what the index and the nodes have told this tab, so it can be as
 * late and as wrong as the real one. Checking the real one is what test/fork-*.test.ts are for.
 */
async function openAccount(tab: Tab, { client, ways: sides, send: sends }: Tools, account: RefillWallet, exitOnly: boolean): Promise<Pool> {
  const { world: w } = tab;
  const send = sends(account);
  sides.home(REFILL);
  const on = await readRegistration(client, REFILL);
  // To derive them takes some milliseconds, and nothing of it depends on the world.
  const kind = `${!!on} ${on?.viewingKey}`;
  if (!keys.has(kind)) keys.set(kind, await openKeys(account, on));
  const { secret: _, ...own } = keys.get(kind)!;
  const reachable = !exitOnly && (await tab.ask(() => !w.faults.noRelayerThroughUs && w.faults.relayer !== "is gone"));
  const relayerAt = (way: "ours" | "direct") => ({ url: `http://${tab.id}.${way}`, name: "0xbow", status: "active" as const, chainId: 56, chainType: "evm" as const, address: RELAYER_ADDRESS, processorAddress: POOL.relay });

  const askIndex = () =>
    tab.ask((): Look => {
      if (w.faults.index) throw new Error("The pool's public index did not answer. Your money has not moved. Try again in a minute.");
      const until = seconds() - w.faults.indexBehind;
      const old = <T extends { time: number }>(all: readonly T[]) => all.filter((x) => x.time <= until);
      const [deposits, payments, exits] = [old(w.deposits), old(w.payments), old(w.exits)];
      const labels = (...states: string[]) => [...w.labels].filter(([, state]) => states.includes(state)).map(([label]) => label);
      const hashed = (state: string) => new Set(labels(state).map((label) => BigInt(poseidon.hash([label]))));
      const unread = () => w.faults.listsUnread && chance(0.3);
      const spends = payments.map(({ proof: p, hash, time }) => ({ asset: PP_USDT, shares: p.shares, time, outputs: [String(BigInt(p.rest))], hash, nullifiers: [String(nullifierOf(p.input))] }));
      const ragequits = exits.map(({ note: n, time }) => ({ from: REFILL, asset: PP_USDT, shares: n.shares, time, commitment: String(BigInt(n.commitment)), nullifier: String(nullifierOf(n.commitment)) }));
      return {
        reaches: until - 900,
        list: w.list - (w.faults.listOutdated ? 1 : 0),
        deposits,
        payments,
        // Nobody else is in this pool, so the app counts no other suspects here.
        record: { toBlock: BigInt(until - 900), deposits: [], stateLeaves: {}, keystoreLeaves: {}, spends, ragequits } as unknown as Look["record"],
        screening: unread() ? null : { refused: hashed("refused"), asks: hashed("asks for more") },
        approved: unread() ? null : new Set(labels("approved")),
      };
    });
  let look = exitOnly ? null : await askIndex();
  let fresh = true;
  let missed: unknown = null;
  const notes = new Map<Hex, Listed>();
  /** The notes of which no node has said yet when they were made. */
  const unread = new Map<bigint, unknown>();

  /** What this account did in the pool lately, from the nodes. One that is behind leaves out the newest. */
  const recent = () => {
    const [from, until] = [look?.reaches ?? 0, seconds() - w.faults.nodesBehind / 1000];
    const those = <T extends { time: number }>(all: readonly T[]) => all.filter((x) => x.time >= from && x.time <= until);
    return tab.node([], () => ({ deposits: those(w.deposits), payments: those(w.payments), exits: those(w.exits) }), { all: true });
  };
  async function discoverNotes() {
    const head = await tab.node([], seconds);
    let news = !exitOnly && fresh;
    if (!exitOnly && !fresh) {
      const next = await askIndex().catch((e: unknown) => void (missed = e));
      if (next) [look, missed, news] = [next, null, true];
    }
    fresh = false;
    if (look && news) {
      sides.home(...look.deposits.map((n) => BigInt(n.commitment)));
      for (const p of look.payments) sides.paid(p.hash, [BigInt(p.proof.rest)]);
    }
    // To read everything from the chain alone takes minutes.
    if (exitOnly) await wait(between(20_000, 120_000));
    const { deposits, payments, exits } = await recent();
    for (const n of deposits) sides.home(n.transaction, BigInt(n.commitment));
    for (const p of payments) sides.paid(p.hash, [BigInt(p.proof.rest)]);

    const onList = new Set([...(look?.deposits ?? []).map((n) => n.commitment), ...(look?.payments ?? []).map((p) => p.proof.rest)]);
    const found = new Set([...onList, ...deposits.map((n) => n.commitment), ...payments.map((p) => p.proof.rest)]);
    await Promise.all([...found].filter((c) => !notes.has(c)).map(async (c) => {
      const number = BigInt(c);
      try {
        if (!onList.has(c)) await tab.node([number], () => {}, { oneOf: "note" });
        unread.delete(number);
        notes.set(c, listed(w.notes.get(c)!, "PENDING"));
      } catch (e) {
        unread.set(number, e);
      }
    }));
    for (const { proof: p } of [...(look?.payments ?? []), ...payments]) {
      const [spent, rest] = [notes.get(p.input), notes.get(p.rest)];
      if (spent && spent.status !== "EXITED") spent.status = "SPENT";
      if (rest?.status === "PENDING") rest.status = "ACTIVE";
    }
    // The SDK lets go of a note only once the chain can no longer take the block back.
    for (const x of exits) if (notes.has(x.note.commitment) && x.time <= head - 3) notes.get(x.note.commitment)!.status = "EXITED";
    if (!look || !news) return;
    if (!look.approved) missed ??= new Error(UNREAD);
    // The SDK believes no list but the one in the contract.
    else if (look.list === w.list) {
      for (const n of notes.values()) {
        const approved = look.approved.has(n.label);
        if (approved && (n.status === "PENDING" || n.status === "REJECTED")) n.status = "ACTIVE";
        else if (!approved && n.status === "ACTIVE") n.status = "REJECTED";
      }
    }
  }

  const curve = { pA: [1n, 1n], pB: [[1n, 1n], [1n, 1n]], pC: [1n, 1n] } as const;
  const deposit = {
    async sizeSharesForBudget(budget: bigint) {
      const rate = await tab.node([], () => w.rate());
      const shares = (budget * ONE) / rate;
      return { shares: shares - shares / 1_000_000n, maxUnderlyingIn: budget };
    },
    async prepareYieldDeposit({ value, maxUnderlyingIn }: { value: bigint; maxUnderlyingIn: bigint }) {
      const has = await tab.node([REFILL], () => w.allowance(PP_USDT_ROUTER));
      await wait(between(2_000, 20_000));
      const commitment = newNumber();
      const allow = (amount: bigint) => ({ to: USDT, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [PP_USDT_ROUTER, amount] }) });
      const proof = { ...curve, pubSignals: [BigInt(commitment), BigInt(PP_USDT), value, 1n] };
      return {
        approvalTxs: has >= maxUnderlyingIn ? [] : has > 0n ? [allow(0n), allow(maxUnderlyingIn)] : [allow(maxUnderlyingIn)],
        pendingNote: { commitment },
        depositTx: { to: PP_USDT_ROUTER, data: encodeFunctionData({ abi: PP_ROUTER_DEPOSIT_ABI as Abi, functionName: "depositExactShares", args: [proof, { hint: toHex(1n, { size: 32 }), data: "0x" }, "0x", maxUnderlyingIn] }) },
      };
    },
  };
  interface Order {
    inputCommitments: [Hex];
    amount: bigint;
    recipient: Address;
    signedFeeCommitment: { feeAmount: string; amountReceived: string };
    extraGas: boolean;
  }
  const withdraw = {
    async prepareYieldWithdrawRelay({ inputCommitments: [input], amount, recipient, signedFeeCommitment: terms, extraGas }: Order) {
      const note = notes.get(input);
      if (note?.status !== "ACTIVE" || BigInt(note.value) < amount) throw new SdkError("this note cannot be spent");
      const list = await tab.ask(() => {
        if (w.faults.index) throw new SdkError("no list of approved deposits");
        return w.list;
      });
      // A slow phone may take longer than the relayer's terms live.
      await wait(chance(0.03) ? between(100_000, 200_000) : between(2_000, 25_000));
      const p: Proof = { input, rest: newNumber(), shares: amount, net: BigInt(terms.amountReceived), fee: BigInt(terms.feeAmount), to: recipient, bnb: extraGas ? BNB_ALONG : 0n, rate: w.rate(), list, device: tab.device, press: tab.press, held: false, landed: null };
      w.proofs.push(p);
      tab.press?.proofs.push(p);
      const proof = { proof: { pi_a: ["0x1", "0x2", "0x3"], pi_b: [["0x1", "0x2"], ["0x1", "0x2"], ["0x1", "0x2"]], pi_c: ["0x1", "0x2", "0x3"], protocol: "groth16", curve: "bn128" }, publicSignals: [toHex(nullifierOf(input)), p.rest, "0x1"] };
      return { quotedUnderlyingOut: w.worth(p.net), relayParams: { proof, noteData: [], signedFeeCommitment: terms, inputNullifierNumber: 1, outputCommitmentNumber: 1, processorAddress: PP_USDT_ROUTER, minUnderlyingOut: "0x1" } };
    },
  };
  const session = {
    exportAccount: async () => ({ notes: [...notes.values()].map((n) => ({ ...n })) }),
    discoverNotes,
    async addNotes([{ pendingNote, txHash }]: [{ pendingNote: { commitment: Hex }; txHash: Hex }]) {
      const note = w.notes.get(pendingNote.commitment);
      if (note && !notes.has(note.commitment)) notes.set(note.commitment, listed(note, "PENDING", txHash));
    },
    yieldFor: () => ({ deposit, withdraw }),
    prepareRegisterKeystore: async () => ({ done: !!(await readRegistration(client, REFILL)) }),
    async executeRegisterKeystore({ done }: { done: boolean }) {
      if (!done) await client.waitForTransactionReceipt({ hash: await send({ to: POOL.keystore, data: REGISTER }) });
    },
    async prepareRageQuit({ commitment }: { commitment: Hex }) {
      const note = notes.get(commitment)!;
      if (note.status === "EXITED") throw new SdkError("this note has been taken out already");
      await readRegistration(client, REFILL);
      await wait(between(1_000, 10_000));
      const pubSignals = [BigInt(commitment), BigInt(note.value), nullifierOf(commitment), BigInt(note.label), 0n, 0n, 0n] as const;
      return { commitment, tx: { to: POOL.poolVault, data: encodeFunctionData({ abi: poolAbi, functionName: "ragequit", args: [{ ...curve, pubSignals }] }) } };
    },
    async executeRageQuit({ commitment, tx }: { commitment: Hex; tx: { to: Address; data: Hex } }) {
      const txHash = await send(tx);
      const { status } = await client.waitForTransactionReceipt({ hash: txHash });
      if (status === "success") notes.get(commitment)!.status = "EXIT_PENDING";
      return { txHash };
    },
  } as unknown as Pool["session"];
  const latest = () => look?.record ?? null;
  insides.set(session, { nullifierOf, latest });
  corrected(session, { unread, takenOut: () => latest()?.ragequits ?? [], nullifierOf });
  await answered(session.discoverNotes());
  return {
    session,
    ...own,
    relayer: reachable ? relayerAt("ours") : null,
    home: exitOnly ? null : async () => ((await tab.ask(() => w.faults.relayer !== "is gone")) ? relayerAt("direct") : null),
    address: REFILL,
    chain: client,
    send,
    keystore: { getKeystoreLeaves: () => tab.ask(() => [w.registered ? ENTRY : "0x01"]), isKnownRoot: async () => true, encodeSetViewingKey: async () => ({ to: POOL.keystore, data: SHOW_KEY }) } as unknown as Pool["keystore"],
    latest,
    screening: () => look?.screening ?? null,
    missed: () => missed,
    async differs() {
      if (!look?.approved) return null;
      const newest = await tab.node([], () => w.list).catch(() => null);
      return newest === null || newest === look.list ? null : new Error(OUTDATED);
    },
  };
}
