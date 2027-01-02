/**
 * Runs the refill wallet: looks after its money while the page is open, and
 * carries out what the person asks for, one thing at a time. Money goes into the
 * pool or out of it only when a button is pressed. It draws nothing, so the
 * screens, the tests and the practice run all work with the same few commands.
 */
import { type Address, type Hex, type PublicClient, TransactionReceiptNotFoundError, encodeFunctionData, erc20Abi, formatEther, getAbiItem, getAddress, parseAbi, parseEther } from "viem";
import { NO_ANSWER, REFUSED, readable } from "../readable.ts";
import { Busy, Damaged, type Kept, type SentDeposit, type SentStep, type SmallWallet, type Store } from "../store.ts";
import { LEAST_IN, LINKED, LOST_AFTER, MOST_IN, POOL, PP_USDT, type Refill, UNREAD, USDT, ago } from "./config.ts";
import { type Deal, deal } from "./crowd.ts";
import { filled, withDay } from "./day.ts";
import { Gone, type PoolNote, type PoolNotes, type Step, deniedBefore, poolNotes, screened, sharesToUsdt, shield, takeOutInPublic } from "./flows.ts";
import { type Count, counts } from "./guess.ts";
import type { Ways } from "./nodes.ts";
import { COMPANY, IsContract, type Partners, type Pocket, assertPersonal, isPersonal, readAddress, readPocket } from "./pocket.ts";
import type { Payee } from "./payout.ts";
import { type Pool, answered, assertSealed, readRegistration, registerKeystore } from "./pool.ts";
import { type Attempt, type Payment, type SpendStage, assertKnown, assertReceiver, assertRuns, bearsOut, payOut, payments, settleAttempt } from "./spend.ts";
import { type Send, Unconfirmed, isNoFee } from "./tx.ts";
import { type Question, type RefillWallet, accountOf, fairPrice, makeWords, quiz, readWords } from "./words.ts";
import { NAME } from "../name.ts";

export interface Tools {
  /** Reads through `ways`. */
  client: PublicClient;
  ways: Ways;
  store: Store;
  open(account: RefillWallet, o?: { exitOnly?: boolean }): Promise<Pool>;
  send(account: RefillWallet): Send;
  /** Between two transactions. */
  pause(): Promise<void>;
  /** The most that may be in the pool, in USDT. Below `MOST_IN` it is a test, and money only goes into contracts that we know. */
  most?: number;
  /** Whom a small wallet had payments with. Asks our own server when it is left out. */
  partners?(of: Address): Promise<Partners>;
  /** Who got each payment out of the pool, everybody's. Asks our own server when it is left out. */
  receivers?(hashes: readonly Hex[]): Promise<(Payee | null)[]>;
}

interface Steps {
  start: "open" | "register" | Step;
  refill: "open" | "check" | SpendStage;
  home: "open" | SpendStage;
  back: "open" | "pay" | Step;
  exit: "open" | "read" | Step;
}
/** "look" is the last step of each: it is done, and the screen does not show it yet. */
export type Job = { [W in keyof Steps]: { what: W; step: Steps[W] | "look" } }[keyof Steps];
export interface View {
  /** Of the refill wallet. Null when this browser keeps none. */
  address: Address | null;
  /** This browser keeps something that cannot be read any more. */
  damaged: boolean;
  /** The one in use is the last. */
  small: SmallWallet[];
  /** What the small wallet in use holds. */
  holds: { usdt: bigint; bnb: bigint } | null;
  /** What sits in the refill wallet itself and not in the pool. */
  loose: { usdt: bigint; bnb: bigint; shares: bigint } | null;
  /** Null until it has been read. */
  pool: PoolNotes | null;
  /** Nobody may say how long the money in there has waited: 0xbow's list is unread, old or not the one on BNB Chain, or this device's clock is wrong. */
  doubt: boolean;
  /** False when what stands on the chain can lead to this account's payments one day, because another app has made it. Null until it has been read. */
  sealed: boolean | null;
  /** Everything that left the pool, oldest first. Null when it could not be read in full. */
  payments: Payment[] | null;
  /** The last look could not read them. */
  unread: boolean;
  /** For the next refill. Null as long as anything it depends on is unknown. */
  counts: Record<Refill, Count> | null;
  /** USDT for one share of the pool, with 18 decimals. */
  rate: bigint | null;
  /** A deposit that nobody has seen land yet. */
  sent: SentDeposit | null;
  /** Any other step of the refill wallet that nobody has seen land yet. */
  step: SentStep | null;
  /** A payment that was begun and has not shown up yet. Without `outputs` nothing of it has left this device, so it holds up no other. */
  open: Attempt | null;
  job: Job | null;
  /** What a command ran into stays until it was read or the next command starts. What a look ran into goes with the next good look. */
  trouble: string | null;
  by: "command" | "look" | null;
  /** The most that may be in the pool for one person, in USDT. */
  most: number;
}

/** Every command reports in the view. The ones that answer with a boolean say whether it is done. */
export interface Keeper {
  view(): View;
  /** Calls back after every change, until the returned function is called. */
  watch(fn: () => void): () => void;
  /** Twelve new words. They are kept nowhere until `keep` gets them. */
  make(): string;
  /** Three of them to be found on the paper they were written on. */
  quiz(words: string): Question[];
  keep(words: string): Promise<boolean>;
  /** The words again, for somebody who wants them on paper. */
  words(): Promise<string | null>;
  forget(): Promise<boolean>;
  /** What a small wallet gives away. `filledBy`: the wallet that filled it until now. */
  check(at: string, filledBy?: string): Promise<Pocket>;
  use(at: string, filledBy?: string): Promise<boolean>;
  /** Draws the day for the next refill of the small wallet in use, out of the days after `from`, in seconds. One that has not come yet stays. The page asks for it by itself, so it neither shows an error nor takes one away. */
  plan(from: number): Promise<boolean>;
  /** Puts what is in the refill wallet into the pool. */
  start(): Promise<boolean>;
  /**
   * `anyway`: also when the small wallet's history could not be read. `shown`: the
   * open payment that was on the screen when the button was pressed. If that one has
   * gone through meanwhile, nothing more is paid.
   */
  refill(usdt: Refill, anyway?: boolean, shown?: Attempt | null): Promise<boolean>;
  /** Out of the pool to any other wallet, in private. `sure`: the person says that it is no small wallet, for when this browser cannot tell. `shown` as above. */
  home(to: string, usdt: number, sure?: boolean, shown?: Attempt | null): Promise<boolean>;
  /** What never went into the pool goes back, for everyone to see. `sure` as above. */
  back(to: string, sure?: boolean): Promise<boolean>;
  /** Out of the pool into the refill wallet, for everyone to see. After a refill this shows whose small wallet it was. */
  exit(which: "refused" | "all"): Promise<boolean>;
  look(): Promise<void>;
  /** The trouble has been read. */
  hush(): void;
  stop(): void;
}

const ONE = 10n ** 18n;
const CENT = 10n ** 16n;
const NONE: PoolNotes = { ready: [], waiting: [], refused: [] };
export const EMPTY: View = { address: null, damaged: false, small: [], holds: null, loose: null, pool: null, doubt: false, sealed: null, payments: null, unread: false, counts: null, rate: null, sent: null, step: null, open: null, job: null, trouble: null, by: null, most: MOST_IN };

/** Something was handed over, and nobody can say yet what became of it. */
class Pending extends Error {
  readonly of: "deposit" | "step" | "payment";
  constructor(of: Pending["of"], text: string) {
    super(text);
    this.of = of;
  }
}

/** Registering, allowing and depositing took 1.4 million gas in December 2026. Each transaction asks for half as much again. */
const GAS_TO_START = 3_500_000n;
/** Covers two plain sends. */
const GAS_TO_SEND = 200_000n;
/** Public nodes hand out no longer lists. This is a little more than half an hour. */
const LOG_BLOCKS = 5_000n;

const rateAbi = parseAbi(["function previewRedeem(uint256) view returns (uint256)"]);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const seconds = () => Math.floor(Date.now() / 1000);
/** To the cent, and without cents when there are none. */
const sum = (usdt: bigint) => Number(formatEther(usdt)).toFixed(2).replace(".00", "");
const inPool = (n: PoolNotes) => [...n.ready, ...n.waiting, ...n.refused];
const total = (n: PoolNotes) => inPool(n).reduce((s, x) => s + x.shares, 0n);
const unique = (l: Address[]) => l.filter((a, i) => l.findIndex((b) => same(a, b)) === i);
const isSmall = (k: Kept, a: Address) => k.small.some((s) => same(s.at, a));
/** The big wallets: whoever filled the refill wallet or a small one, and where money went home to. */
const big = (k: Kept) => unique([...k.payers, ...k.small.flatMap((s) => (s.big ? [s.big] : [])), ...(k.homes ?? [])]).filter((a) => !isSmall(k, a));
const isBig = (k: Kept, a: Address) => big(k).some((b) => same(a, b));

export function createKeeper({ client, ways, store, open, send, pause, partners, receivers, most = MOST_IN }: Tools): Keeper {
  const NOTHING: View = { ...EMPTY, most };
  let view = NOTHING;
  const watchers = new Set<() => void>();
  const patch = (p: Partial<View>) => {
    view = { ...view, ...p };
    for (const fn of watchers) fn();
  };
  /** What the last command could not wait for. "tab": another one was busy. */
  let pending: Pending["of"] | "tab" | null = null;
  const say = (by: "command" | "look", e: unknown) => {
    const text = readable(e);
    if (by === "command") pending = e instanceof Pending ? e.of : e instanceof Busy ? "tab" : null;
    // A look moves nothing, so the chain can have refused nothing. And it may come right after a way out that has worked.
    patch({ trouble: by === "look" ? text.replace(" Your money has not moved.", "").replace(REFUSED, NO_ANSWER) : text, by });
  };
  const quiet = (by: "command" | "look") => {
    if (view.trouble && (by === "command" || view.by === "look")) patch({ trouble: null, by: null });
  };

  /** Now it is known what became of the last one. A command had said that nobody knows. */
  const known = (of: NonNullable<typeof pending>) => {
    if (view.by === "command" && pending === of) quiet("command");
  };

  /** Changes with the words, so that a look that is still under way for older ones writes nothing. */
  let life = 0;
  let opened: Pool | null = null;
  /** Read from the chain alone, which takes minutes. */
  let rescue: Pool | null = null;
  /** What had been spent when the screen last showed what is in the pool. Null while it has not. */
  let shown: ReadonlySet<string> | null = null;
  let mine: { words: string; account: RefillWallet } | null = null;
  /** Making an account out of words takes a phone a noticeable moment. */
  const account = (words: string) => (mine?.words === words ? mine : (mine = { words, account: accountOf(words) })).account;
  const reset = () => {
    life++;
    [opened, rescue, mine, dealt, seenUsdt, misses, passed, shown] = [null, null, null, null, 0n, 0, null, null];
    payees.clear();
    tried.deposit.clear();
    tried.step.clear();
  };
  /** Who got which payment, as far as this page has heard. */
  const payees = new Map<Hex, Payee>();

  /** Every deposit and step that this page has seen written down. One that was sent again has the same number, and then either of the two may land. */
  const tried = { deposit: new Map<Hex, SentStep>(), step: new Map<Hex, SentStep>() };

  /** Says on which side everything belongs that is kept, before anybody is asked about any of it. */
  function mark(k: Kept) {
    const { attempt: a, deposit: d, step: s } = k;
    if (d) tried.deposit.set(d.hash, d);
    if (s) tried.step.set(s.hash, s);
    ways.home(account(k.words).address, ...big(k), ...(d ? [d.hash, d.commitment] : []), ...(s ? [s.hash] : []));
    ways.away(...k.small.map((s) => s.at));
    if (a) (a.home ? ways.home : ways.away)(a.to, ...(a.outputs ?? []), ...(a.txHash ? [a.txHash] : []));
  }

  /** The payment that everything else has to wait for. */
  const openIn = ({ attempt: a }: Kept) => (a && !a.turnedAway ? a : null);

  const stands = (k: Kept) => {
    const open = openIn(k);
    // Another tab has struck out what was open here. Nobody may pay until it is read what became of it.
    const over = view.open?.outputs && open?.input !== view.open.input;
    // The first deposit is no longer on its way. Until the pool has been read, nobody can say that nothing is in there.
    const landed = view.sent && !k.deposit && view.pool && !inPool(view.pool).length;
    return { small: k.small, sent: k.deposit ?? null, step: k.step ?? null, open, ...(over && { payments: null, counts: null }), ...(landed && { pool: null }) };
  };

  /** Changes what is kept of this wallet, starting from what is stored now: another tab may have written since. False when it is no longer kept. */
  const update = async ({ words }: Kept, change: (k: Kept) => Kept): Promise<boolean> => {
    const now = await store.change((k) => (k?.words === words ? change(k) : k));
    if (now?.words !== words) return false;
    mark(now);
    patch(stands(now));
    return true;
  };
  /** For what has to stand there before any money moves. */
  const insist = async (written: Promise<boolean>) => {
    if (!(await written)) throw new Error("This browser no longer keeps this refill wallet, so nothing was sent. Open it again with your 12 words.");
  };
  /** What is kept of this wallet now. */
  const latest = async ({ words }: Kept) => {
    const now = await store.kept();
    return now?.words === words ? now : null;
  };
  const without = <K extends "deposit" | "step" | "attempt">(k: Kept, key: K): Kept => {
    const { [key]: _, ...rest } = k;
    return rest as Kept;
  };

  let turn: Promise<unknown> = Promise.resolve();
  /** One after the other: two at once would read and spend the same notes. */
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const mine = turn.then(work);
    turn = mine.catch(() => {});
    return mine;
  };

  const balance = (token: Address, of: Address) => client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [of] });
  async function balances(address: Address) {
    const [usdt, shares, bnb] = await Promise.all([balance(USDT, address), balance(PP_USDT, address), client.getBalance({ address })]);
    return { usdt, bnb, shares };
  }
  /** The worth of one share, never of a whole deposit: that number would name it. */
  const readRate = () => client.readContract({ address: PP_USDT, abi: rateAbi, functionName: "previewRedeem", args: [ONE] });
  const session = async (of: RefillWallet) => (opened ??= await open(of));
  const reached = <T>(relayer: T | null): T => {
    if (!relayer) throw new Error("The relayer did not answer, so nothing was sent. Try again in a minute. What you have in the pool can still be taken out in public.");
    return relayer;
  };
  /** For everything that the relayer has to pay out, sooner or later. Without it the money still shows, and can leave in public. */
  async function relayed(of: RefillWallet, way: "relayer" | "home"): Promise<Pool> {
    if (opened && !opened[way]) opened = null;
    const pool = await session(of);
    reached(pool[way]);
    return pool;
  }
  /** Taken out in public by this page. The SDK lets go of such a note only once the chain can no longer take the block back. */
  const left = new Set<Hex>();
  async function notesOf(pool: Pool): Promise<PoolNotes> {
    const { ready, waiting, refused } = await poolNotes(pool.session);
    const [r, w, x] = [ready, waiting, refused].map((l) => l.filter((n) => !left.has(n.commitment)));
    return { ready: r!, waiting: w!, refused: x! };
  }

  const spentIn = async (pool: Pool): Promise<ReadonlySet<string>> => new Set((await pool.session.exportAccount()).notes.flatMap((n) => (n.status === "SPENT" ? [n.commitment] : [])));

  /** What the chain made of it, or of an earlier try with the same number. Null when it knows none of them, undefined when nobody says so. */
  async function resultOf(key: "deposit" | "step", sent: SentStep): Promise<"done" | "failed" | null | undefined> {
    let none: null | undefined = null;
    for (const one of [sent, ...[...tried[key].values()].filter((t) => t.count === sent.count && t.hash !== sent.hash)]) {
      const receipt = await client.getTransactionReceipt({ hash: one.hash }).catch((e) => (e instanceof TransactionReceiptNotFoundError ? null : undefined));
      if (receipt === undefined) none = undefined;
      if (!receipt) continue;
      if (receipt.status === "reverted") return "failed";
      if (key === "step" && one.commitment) left.add(one.commitment);
      return "done";
    }
    return none;
  }
  /** What became of something that this wallet has sent: itself as long as nobody knows, null when there is nothing. "replaced": another one took its number. */
  async function settle(k: Kept, key: "deposit" | "step"): Promise<SentStep | "done" | "failed" | "replaced" | null> {
    const sent = (await latest(k))?.[key];
    if (!sent) return null;
    const { address } = account(k.words);
    // First the count, then the receipt: a transaction that landed in between is found.
    const made = await client.getTransactionCount({ address });
    const result = await resultOf(key, sent);
    if (!result && made <= sent.count) return sent;
    await update(k, (k) => (k[key]?.hash === sent.hash ? without(k, key) : k));
    return result ?? "replaced";
  }
  /** The same for the page. When a command could not wait for it, the page has to say that another one took its place, and may not say so when that is not certain. */
  async function ended(k: Kept, key: "deposit" | "step"): ReturnType<typeof settle> {
    const sent = (await latest(k))?.[key];
    const end = await settle(k, key);
    if (!sent || end !== "replaced" || pending !== key) return end;
    // A node that is a little behind may know the new count and not the receipt yet.
    await pause();
    const result = await resultOf(key, sent);
    if (result !== null) return result ?? null;
    // Another tab that is at work has taken the number itself, and says what comes of it.
    return store.withLock("wallet", async () => end).catch(() => null);
  }

  /** Says no more than is certain: it may have been the same step, sent before this page was opened. */
  const replaced = (what: string) => new Error(`Another transaction of your refill wallet has gone through in place of your ${what}. Look at your balances before you go on.`);
  const isOpen = (s: Awaited<ReturnType<typeof settle>>) => s !== null && typeof s === "object";

  /** Before this wallet sends anything else. After a while the last one seems lost: what is sent then has the same number, so only one of the two goes through. Says whether there is such a one. */
  async function assertLanded(k: Kept): Promise<boolean> {
    let lost = false;
    for (const key of ["deposit", "step"] as const) {
      const sent = await settle(k, key);
      if (!isOpen(sent)) continue;
      lost = true;
      if (ago(sent.at, seconds()) < LOST_AFTER) throw new Pending(key, key === "deposit" ? "Your deposit is on its way, but BNB Chain has not confirmed it yet. Give it a moment." : "BNB Chain has not confirmed your last step yet. Give it a moment.");
    }
    // From here on this command takes the number itself, so that is no news.
    if (lost) pending = null;
    return lost;
  }
  /** One step of the refill wallet. When nobody sees it land it is written down, so that nothing else goes out and the words stay until it is known what became of it. */
  const written = async <T>(k: Kept, work: Promise<T>, commitment?: () => Hex | undefined): Promise<T> => {
    try {
      return await work;
    } catch (e) {
      if (!(e instanceof Unconfirmed) || e.count === undefined) throw e;
      const step: SentStep = { hash: e.hash, count: e.count, at: seconds(), ...(commitment?.() && { commitment: commitment() }) };
      await update(k, (k) => ({ ...k, step }));
      throw new Pending("step", e.message);
    }
  };
  /** Another tab or device may have moved it, or a step of this one that seemed lost. What the page says about it would no longer be true. */
  const assertThere = (has: bigint, was: bigint | undefined) => {
    if (has < (was ?? 0n)) throw new Error("Money has left your refill wallet since this page last looked, so nothing was sent now. Look at your balances before you go on.");
  };
  /** Says about the money what is true when a part of it has moved already. */
  const partly = (e: unknown, truth: string) => new Error(readable(e).replace(/ Your money (has not moved|is still in the pool)\./, ` ${truth}`), { cause: e });

  /** Two payments can follow one another with the same note. */
  const nameOf = (a: Attempt) => [a.input, a.to.toLowerCase(), a.usdt].join();
  const settled = new Map<string, "done" | "lost">();
  /** Whether a pool may be called empty. The public list alone says what is spent, so the payments have to bear it out. One that is only for taking out in public has read BNB Chain itself. */
  const believed = async (pool: Pool) => !pool.home || !!view.payments || (await bearsOut(pool.session).catch(() => false));

  /** One that can never go through any more, until the screen can say what did. `pressed`: a button was, and nothing came of it. */
  let passed: { attempt: Attempt; pressed: boolean } | null = null;
  /** What became of a payment that was handed over. */
  async function settlePayment(k: Kept, pool: Pool, pressed = false): Promise<{ attempt: Attempt; state: "open" | "unspent" | "done" | "lost" } | null> {
    const attempt = (await latest(k))?.attempt;
    if (!attempt) return null;
    // Without `outputs` no proof of it has left this device.
    const state = attempt.outputs ? await settleAttempt({ session: pool.session, client, attempt }) : "unspent";
    if (state === "done" || state === "lost") {
      settled.set(nameOf(attempt), state);
      if (state === "lost" && !attempt.turnedAway) passed = { attempt, pressed };
      // Whoever turned it away has sent it all the same.
      if (state === "done" && attempt.turnedAway && !pressed) say("command", landed(k, attempt, ""));
      // Until everything that left the pool has been read again, the screen cannot say that this one arrived. So nobody may pay meanwhile.
      patch({ payments: null, counts: null });
      await update(k, (k) => (k.attempt?.input === attempt.input ? without(k, "attempt") : k));
    }
    return { attempt, state };
  }

  /** Of two payments with the same note only one goes through. When it was not the last one, the person has to hear which. */
  function sayPassed(paid: Payment[], notes: readonly { commitment: Hex; status: string }[]) {
    if (!passed) return;
    const { attempt: a, pressed } = passed;
    passed = null;
    const other = paid.find((p) => p.spent?.some((n) => same(n, a.input)));
    const taken = !other && notes.some((n) => n.status === "EXITED" && same(n.commitment, a.input));
    // Without a receiver it was no payment, and the same one once more has simply arrived.
    if (!taken && (!other?.to || (same(other.to, a.to) && sum(other.usdt) === sum(BigInt(a.usdt))))) return;
    const why = taken ? "Its money was taken out of the pool in public meanwhile." : `Another one did: ${sum(other!.usdt)} USDT to ${short(other!.to!)}.`;
    say("command", new Error(`${pressed ? "Nothing was sent now. " : ""}Your last payment, ${sum(BigInt(a.usdt))} USDT to ${short(a.to)}, did not go through. ${why}`));
  }

  let seenUsdt = 0n;
  let misses = 0;
  /** Keeps the names of the wallets that filled this one. Public nodes forget such lists within the hour. */
  async function notePayers(k: Kept, usdt: bigint) {
    const { address } = account(k.words);
    const more = usdt - seenUsdt;
    if (more <= 0n) return void (seenUsdt = usdt);
    const my = life;
    const complete = await ways
      .atHome(async () => {
        const toBlock = await client.getBlockNumber({ cacheTime: 0 });
        const logs = await client.getLogs({ address: USDT, event: getAbiItem({ abi: erc20Abi, name: "Transfer" }), args: { to: address }, fromBlock: toBlock > LOG_BLOCKS ? toBlock - LOG_BLOCKS + 1n : 0n, toBlock });
        const known = (await latest(k))?.payers ?? [];
        // One that got money in private belongs to the other side, and is among this person's wallets already.
        const from = unique(logs.filter((l) => (l.args.value ?? 0n) >= ONE).map((l) => getAddress(l.args.from!))).filter((a) => !ways.knows(a) && !known.some((b) => same(a, b)));
        const people = await Promise.all(
          from.map(async (a) => {
            const [made, code] = await Promise.all([client.getTransactionCount({ address: a }), client.getCode({ address: a })]);
            // A company that filled the refill wallet has also filled thousands of strangers, so it ties nothing.
            return made < COMPANY && isPersonal(code) ? [a] : [];
          }),
        );
        if (people.flat().length) await update(k, (k) => ({ ...k, payers: unique([...k.payers, ...people.flat()]) }));
        return logs.reduce((sum, l) => sum + (l.args.value ?? 0n), 0n) >= more;
      })
      // It only sharpens a check that also asks the person.
      .catch(() => false);
    // A node may be behind the one that told the balance, so the next look asks again. Not for ever: older money stands in no list.
    if (my === life && (complete || ++misses === 3)) [seenUsdt, misses] = [usdt, 0];
  }

  /** Everybody who got money out of the pool from this person, on any device. */
  const receiversOf = (paid: Payment[] | null) => (paid ?? []).flatMap((p) => (p.to ? [p.to] : []));
  /** Every wallet that is known to be this person's, apart from this one. */
  const own = (k: Kept, at: Address) => unique([account(k.words).address, ...big(k), ...k.small.map((s) => s.at), ...receiversOf(view.payments)]).filter((a) => !same(a, at));
  /** What is on the screen and open in the pool belongs to one wallet, and must not act for another one that has taken its place in the storage. */
  const assertSame = (k: Kept | null) => {
    if (k && mine && mine.words !== k.words) throw new Error("Another refill wallet has been opened in this browser meanwhile, perhaps in another tab, so nothing was done.");
  };
  const need = async (): Promise<Kept> => {
    const k = await store.kept();
    if (!k) throw new Error("This browser keeps no refill wallet. Open it with your 12 words.");
    assertSame(k);
    return k;
  };
  /** An address that money may go to. */
  function target(k: Kept, typed: string): Address {
    const to = readAddress(typed);
    if (same(to, account(k.words).address)) throw new Error("This is your refill wallet. Choose another address.");
    assertReceiver(to);
    return to;
  }
  /** The savings wallet, as somebody named it. */
  function savings(k: Kept, at: Address, typed: string | undefined): Address | undefined {
    if (!typed?.trim()) return;
    if (same(readAddress(typed), at)) throw new Error("This is the small wallet itself. Paste the address of your savings wallet.");
    // Every question about the small wallet names the contracts, so with one of them as the savings wallet each would look like one about both.
    return target(k, typed);
  }
  /** An address that may be this person's small wallet. */
  function small(k: Kept, typed: string): Address {
    const at = target(k, typed);
    if (isBig(k, at)) throw new Error("This is your savings wallet. Take a new address for the small one, from a wallet app of its own.");
    return at;
  }
  /** The public nodes have heard of it together with the refill wallet, also when nothing was sent there in the end. */
  function assertNew(at: Address) {
    if (ways.isHome(at)) throw new Error("You have named this address as a way home. Take a new one for the small wallet, from a wallet app of its own.");
  }
  /** An address that money may go home to. */
  function atHome(k: Kept, typed: string, sure = false): Address {
    const to = target(k, typed);
    const ties = "Money that goes home there would tie it to your savings wallet. Nothing was sent.";
    if (isSmall(k, to)) throw new Error(`This is one of your small wallets. ${ties}`);
    if (sure || isBig(k, to)) return to;
    if (!view.payments) throw new Error(`Your earlier payments could not be read, so this may be one of your small wallets. ${ties}`);
    if (receiversOf(view.payments).some((a) => same(a, to))) throw new Error(`The pool has paid this address for you before, so it may be one of your small wallets. ${ties}`);
    return to;
  }

  let dealt: { key: string; deal: Deal } | null = null;
  /** Counts the people that the next refill could be from. Runs beside everything else: it takes a phone some seconds. */
  async function recount() {
    const my = life;
    const { address, pool, payments, small, rate } = view;
    const record = opened?.latest();
    if (!address || !pool || !payments || !record || !rate) return patch({ counts: null });
    const at = small.at(-1)?.at;
    const paid = payments.filter((p) => at && p.to && same(p.to, at)).map(({ time, shares }) => ({ time, shares }));
    const key = [record.deposits.length, record.spends.length, record.ragequits.length, at, paid.length].join();
    if (dealt?.key !== key) {
      const fresh = await deal({ ...record, asset: PP_USDT, own: paid });
      if (my !== life) return;
      dealt = { key, deal: fresh };
    }
    const poolShares = await balance(PP_USDT, POOL.poolVault);
    const inside = [...pool.ready, ...pool.waiting];
    const since = Math.max(0, ...inside.map((n) => n.since));
    const put = [...inside, ...payments].reduce((s, x) => s + x.shares, 0n);
    if (my === life && dealt) patch({ counts: counts(dealt.deal, { rate, now: seconds(), paid, me: address, poolShares, since, put, has: inside }) });
  }

  /** When the screen last got what is in the pool, in seconds. */
  let seen = 0;
  let read = "";
  /** What was in the pool, and which of it had left, when the payments were last read. */
  let moves = "";
  async function lookNow(): Promise<void> {
    const before = life;
    const now = await store.kept().then((k) => ({ k }), (e: unknown) => ({ e }));
    // Another wallet has been opened or this one forgotten meanwhile.
    if (before !== life) return lookNow();
    if ("e" in now) {
      patch({ ...NOTHING, damaged: now.e instanceof Damaged });
      throw now.e;
    }
    const { k } = now;
    const { trouble, by } = view;
    if (!k) return patch({ ...NOTHING, trouble, by });
    if (mine && mine.words !== k.words) reset();
    const my = life;
    const gone = () => my !== life;
    const me = account(k.words);
    const { address } = me;
    mark(k);
    if (view.address !== address) patch({ ...NOTHING, address, trouble, by });
    // A page that was asleep still shows what it read before.
    patch({ damaged: false, ...stands(k), ...(view.pool && ago(seen, seconds()) > LOST_AFTER && { doubt: true }) });

    const step = await ended(k, "step");
    if (gone()) return;
    if (step === "failed" && pending === "step") say("command", new Error("Your last step failed on BNB Chain. Look at your balances, then try again."));
    else if (step === "replaced" && pending === "step") say("command", replaced("last step"));
    else if (!isOpen(step)) known("step");
    const [loose, registered] = await Promise.all([balances(address), readRegistration(client, address)]);
    if (gone()) return;
    patch({ loose });
    if (registered) entered = address;
    else if (entered === address) throw new Error("BNB Chain did not answer. Your money has not moved. Try again in a minute.");
    const end = await ended(k, "deposit");
    if (gone()) return;
    // When two were sent, the one that failed says nothing about the money.
    if (end === "failed" && pending === "deposit") say("command", new Error(`The deposit failed on BNB Chain. ${loose.usdt >= parseEther(String(LEAST_IN)) ? "Your money is still in your refill wallet." : "Look at your balances before you go on."}`));
    else if (end === "replaced" && pending === "deposit") say("command", replaced("deposit"));
    else if (!isOpen(end)) known("deposit");
    await notePayers(k, loose.usdt);
    const at = k.small.at(-1)?.at;
    const [holds, rate] = await Promise.all([at ? Promise.all([balance(USDT, at), client.getBalance({ address: at })]).then(([usdt, bnb]) => ({ usdt, bnb })) : null, readRate()]);
    if (gone()) return;
    patch({ holds, rate });
    if (!registered) return patch({ pool: NONE, doubt: false, sealed: true, payments: [] });

    const fresh = !opened;
    const pool = await session(me);
    if (!fresh) await answered(pool.session.discoverNotes());
    const lists = pool.screening();
    const notes = await screened(await notesOf(pool), lists);
    const denied = lists?.refused.size ? await deniedBefore(pool.session, lists, notes.refused) : [];
    // Known before the notes are shown, or the page would call an approval late for a moment. Undefined: nobody could say.
    const off = pool.missed() ?? (notes.waiting.length ? await pool.differs().catch((e: unknown) => e) : null);
    // A deposit of this page has the time of this device's clock, and its note that of BNB Chain.
    const ahead = notes.waiting.some((n) => [...tried.deposit.values()].some((d) => d.commitment === n.commitment && d.at - n.time > LOST_AFTER));
    if (gone()) return;
    const spent = await spentIn(pool);
    // Nobody may pay on what was counted before a payment that this page did not see.
    const more = [...spent].some((n) => !shown?.has(n));
    shown = spent;
    seen = seconds();
    patch({ pool: denied.length ? { ...notes, denied } : notes, doubt: off !== null || ahead, sealed: pool.sealed, ...(more && { payments: null, counts: null }) });
    await settlePayment(k, pool);
    // That may have looked at the notes once more.
    const missed = off ?? pool.missed();
    if (gone()) return;
    if (missed) throw missed;
    // A payment changes the notes, so the list is read again only after one.
    const all = (await pool.session.exportAccount()).notes;
    const state = JSON.stringify(all.map((n) => [n.commitment, n.status]));
    if (state === read && view.payments) return view.open ? undefined : known("payment");
    const paid = await payments(pool.session, client, receivers, payees).catch(() => null);
    // When nothing is left in there, nobody has to know who was paid to say so.
    const empty = !paid && !inPool(notes).length && (await bearsOut(pool.session).catch(() => false));
    if (gone()) return;
    read = paid ? state : "";
    // Whoever else got something may be a small wallet that was filled on another device.
    ways.away(...receiversOf(paid).filter((a) => !ways.isHome(a)));
    patch({ payments: paid, unread: !paid && !empty });
    if (!paid) return;
    if (!view.open) known("payment");
    // Something has left the pool or come in, so whatever the other tab was doing is done. An approval is not its doing.
    const went = JSON.stringify(all.map((n) => [n.commitment, n.status === "SPENT" || n.status === "EXITED"]));
    if (moves && moves !== went) known("tab");
    moves = went;
    sayPassed(paid, all);
  }

  /** This wallet has been seen to have an account in the pool. That never ends, so a node that denies it later is wrong. */
  let entered: Address | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let failed = false;
  /** Looks in a row that could not see everything. */
  let blind = 0;
  const began = Date.now();
  /** Waiting for money or for the chain takes seconds, waiting for the pool's approval minutes. */
  const delay = () => {
    // Whoever does not answer for a while gets asked less: each network has only so many questions a day, and the way out needs some.
    if (blind) return blind <= 4 ? 10_000 : blind <= 10 ? 30_000 : blind <= 17 ? 60_000 : 300_000;
    const under = [view.sent, view.step, view.open?.outputs ? view.open : null].flatMap((s) => (s ? [ago(s.at, seconds())] : []));
    if (under.length) return Math.min(...under) < 3600 ? 10_000 : 60_000;
    if (view.pool?.waiting.length) return Date.now() / 1000 - Math.max(...view.pool.waiting.map((n) => n.since)) < 3600 ? 60_000 : 300_000;
    if (view.pool?.ready.length) return 300_000;
    const open = Date.now() - began;
    return open < 900_000 ? 5_000 : open < 7_200_000 ? 30_000 : 120_000;
  };
  let looking: Promise<void> | null = null;
  /** The look under way has begun to read, so it knows nothing of what a command did after that. */
  let reading = false;
  const look = () =>
    (looking ??= (async () => {
      clearTimeout(timer);
      const old = view.pool;
      try {
        await inTurn(() => ((reading = true), lookNow()));
        await recount();
        failed = false;
        quiet("look");
      } catch (e) {
        failed = true;
        // What stands there is from an earlier look.
        if (old && view.pool === old) patch({ doubt: true });
        // The words of a command are worth more than another "did not answer".
        if (view.by !== "command") say("look", e);
      } finally {
        looking = null;
        reading = false;
        blind = failed || (view.pool && !view.payments) ? blind + 1 : 0;
        // Somebody may let this page read its storage after all.
        if (!stopped && (view.address || (failed && !view.damaged))) timer = setTimeout(look, delay());
      }
    })());
  /** Sees whatever has happened up to now. */
  const lookAfresh = async () => {
    if (reading) await looking;
    await look();
  };

  /** Runs one command. Nothing else starts meanwhile, in this tab or in another. */
  async function run<W extends keyof Steps>(what: W, work: (k: Kept, step: (s: Steps[W]) => void) => Promise<void>): Promise<boolean> {
    if (view.job) return false;
    quiet("command");
    const step = (s: Steps[W] | "open" | "look") => patch({ job: { what, step: s } as Job });
    step("open");
    let done = false;
    try {
      await inTurn(() => store.withLock("wallet", async () => work(await need(), step)));
      done = true;
      // Nothing can be pressed until the screen shows what has changed: a second press would pay again.
      step("look");
    } catch (e) {
      say("command", e);
      patch({ job: null });
    }
    await lookAfresh();
    if (done) patch({ job: null });
    return done;
  }

  const landed = (k: Kept, a: Attempt, now = ", so nothing was sent now") => new Error(`Your last payment went through after all${now}. Look at ${a.home ? "the wallet that it went to" : same(a.to, k.small.at(-1)?.at ?? a.to) ? "your small wallet" : `your older small wallet ${short(a.to)}`} before you go on.`);
  /** `home`: money for the big wallet, and no refill. `hoped`: the payment that the screen still called open. `was`: what had been spent as far as it knew. */
  async function pay(k: Kept, pool: Pool, hoped: Attempt | null, was: typeof shown, { to, usdt, gas, home }: { to: Address; usdt: number; gas: boolean; home?: true }, step: (s: SpendStage) => void) {
    const last = await settlePayment(k, pool, true);
    if (last?.state === "done") throw landed(k, last.attempt);
    const before = !last && hoped ? settled.get(nameOf(hoped)) : undefined;
    if (before === "done") throw landed(k, hoped!);
    // Another one may have taken its place, so whoever pressed the button has to see first what has changed.
    if (last?.state === "lost" || (!last && hoped && !before)) throw new Error("Your last payment has ended meanwhile, perhaps in another tab, so nothing was sent now. Look at your balances before you go on.");
    const at = (notes: PoolNote[] | undefined) => !!notes?.some((n) => same(n.commitment, last!.attempt.input));
    /** The pool takes no proof that was made with an older list, so nothing of it can still go through, and its deposit cannot pay now. */
    const dead = last?.state === "open" && !!last.attempt.turnedAway && (at(view.pool?.refused) || at(view.pool?.waiting));
    if (dead) await insist(update(k, (k) => (k.attempt?.turnedAway && same(k.attempt.input, last.attempt.input) ? without(k, "attempt") : k)));
    // The page does not show one that was turned away, so these words have to stay by themselves.
    else if (last?.state === "open" && last.attempt.turnedAway) throw new Error("Your last payment was turned away, and it could not be read just now what became of its money. Nothing was sent now. Try again in a minute.");
    else if (last?.state === "open" && at(view.pool?.refused)) throw new Pending("payment", "0xbow has refused the deposit that your last payment came from, and that payment is still open. Take the refused deposit out in public first. Nothing was sent now.");
    else if (last?.state === "open") throw new Pending("payment", `Your last payment is still open: it was handed over, and BNB Chain does not show yet what became of it. ${NAME} keeps looking. Nothing else was sent.`);
    let input: Hex | undefined;
    const result = await payOut({
      session: pool.session,
      client,
      relayer: reached(home ? await pool.home!() : pool.relayer),
      to,
      usdt: parseEther(String(usdt)),
      gas,
      home,
      still: async () => {
        // Another tab or device may have paid since, and this page looks only every few minutes.
        if (was && [...(await spentIn(pool))].some((n) => !was.has(n))) throw new Error("A payment has left the pool since this page last looked, from another tab or another device. So nothing was sent now. Look at your balances before you go on.");
      },
      onStage: step,
      repeats: last?.state === "unspent" ? last.attempt : undefined,
      save: async (attempt) => {
        input = attempt?.input ?? input;
        await (attempt ? insist(update(k, (k) => ({ ...k, attempt }))) : update(k, (k) => without(k, "attempt")));
      },
    }).catch(async (e) => {
      // The SDK makes no proof from a list that is not the one in the contract, and does not say why.
      const why = /^The proof could not be made/.test(e.message) && (await pool.differs().catch(() => null)) ? new Error("0xbow's list of approved deposits and BNB Chain do not agree right now, so no proof can be made and nothing was sent. Your money is still in the pool. Try again in a minute.") : e;
      // The one before it is still open. What is said here goes when that one arrives.
      throw view.open?.outputs ? new Pending("payment", readable(why)) : why;
    });
    if (result.state === "open" && result.attempt.failed) throw new Pending("payment", "The payment was handed over, but it failed on BNB Chain, so nothing was paid. Your money is still in the pool. Try it again later, or pay another address instead. Only one of the two can go through.");
    if (result.state === "open") throw new Pending("payment", `The payment was handed over, but it has not shown up on BNB Chain yet. ${NAME} keeps looking. If it does not come, try the same one again: only one of the two can go through.`);
    payees.set(result.txHash, { to, usdt: result.received });
    // The page knows of this one, so no later command may take it for one of another tab. But what was counted before it is out of date.
    if (shown && input) shown = new Set([...shown, input]);
    patch({ payments: null, counts: null });
  }
  /** Before any money moves there: it is no contract, and this browser still knows it after a crash. It is written down first, because the public nodes hear of it with the question. */
  const remember = async (k: Kept, to: Address) => {
    const known = isBig(k, to);
    await insist(update(k, (k) => ({ ...k, homes: unique([...(k.homes ?? []), to]) })));
    try {
      await assertPersonal(client, to);
    } catch (e) {
      if (e instanceof IsContract && !known) await update(k, (k) => ({ ...k, homes: k.homes?.filter((a) => !same(a, to)) }));
      throw e;
    }
  };

  const plainly = async (fn: () => Promise<void>): Promise<boolean> => {
    quiet("command");
    try {
      await fn();
      return true;
    } catch (e) {
      say("command", e);
      return false;
    }
  };

  return {
    view: () => view,
    watch(fn) {
      watchers.add(fn);
      return () => void watchers.delete(fn);
    },
    make: makeWords,
    quiz,
    keep: (typed) =>
      plainly(async () => {
        const words = readWords(typed);
        // Only the words bring a damaged entry back, and here they are.
        await store.change((old) => (old?.words === words ? old : { words, small: [], payers: [] }), { broken: view.damaged });
        reset();
        patch({ ...NOTHING, address: account(words).address });
        ways.home(view.address!);
      }),
    async words() {
      const k = await store.kept();
      try {
        assertSame(k);
      } catch (e) {
        return say("command", e), null;
      }
      return k?.words ?? null;
    },
    forget: () =>
      plainly(async () => {
        const free = (idle: boolean) => {
          if (!idle) throw new Error(`Something is still on its way. ${NAME} needs the words until it has arrived.`);
        };
        free(!view.job);
        await store.withLock("wallet", () => store.change((k) => (assertSame(k), free(!k || (!k.deposit && !k.step && !openIn(k)?.outputs)), null)));
        clearTimeout(timer);
        reset();
        patch(NOTHING);
      }),
    async check(typed, filledBy) {
      const k = await need();
      const at = small(k, typed);
      if (ways.isHome(at)) await assertPersonal(client, at);
      assertNew(at);
      ways.away(at);
      const theirs = savings(k, at, filledBy);
      const pocket = await readPocket(client, at, [...own(k, at), ...(theirs ? [theirs] : [])], partners);
      if (pocket.never) throw new Error(pocket.never);
      return pocket;
    },
    use: (typed, filledBy) =>
      plainly(async () => {
        await update(await need(), (k) => {
          const at = small(k, typed);
          assertNew(at);
          const old = k.small.find((s) => same(s.at, at));
          const filled = savings(k, at, filledBy) ?? old?.big;
          return { ...k, small: [...k.small.filter((s) => s !== old), { at, since: old?.since ?? seconds(), ...(filled && { big: filled }), ...(old?.day && { day: old.day }) }] };
        });
        patch({ holds: null, counts: null });
      }),
    async plan(from) {
      try {
        const first = !filled(view.payments, view.small, seconds());
        await update(await need(), (k) => ({ ...k, small: [...k.small.slice(0, -1), ...k.small.slice(-1).map((s) => withDay(s, from, seconds(), first))] }));
        return true;
      } catch {
        return false;
      }
    },

    start: () => {
      const was = view.loose;
      return run("start", async (k, step) => {
        const me = account(k.words);
        await assertLanded(k);
        const [has, price, rate, registered] = await Promise.all([balances(me.address), client.getGasPrice(), readRate(), readRegistration(client, me.address)]);
        assertThere(has.usdt, was?.usdt);
        if (has.usdt < parseEther(String(LEAST_IN))) throw new Error(`The refill wallet needs at least ${LEAST_IN} USDT to start. Send a little more to it from your savings wallet.`);
        const missing = fairPrice(price) * GAS_TO_START - has.bnb;
        if (missing > 0n) throw new Error(`The refill wallet has too little BNB for the network fees. Send ${Number((missing + 10n ** 15n - 1n) / 10n ** 15n) / 1000} BNB to it from your savings wallet, never from a small one. Then try again.`);
        if (most < MOST_IN) await ways.atHome(() => assertKnown(client, "Nothing was sent. Your money is still in your refill wallet."));
        const pool = await relayed(me, "relayer");
        await assertSealed(pool);
        await assertRuns(client, "Nothing was sent. Your money is still in your refill wallet.");
        // Another tab or device may have put something in since the last look.
        if (registered) await answered(pool.session.discoverNotes());
        const inside = registered ? (total(await notesOf(pool)) * rate) / ONE : 0n;
        const room = parseEther(String(most)) - inside;
        if (room < parseEther(String(LEAST_IN))) throw new Error(`${NAME} puts at most ${most} USDT into the pool for you while it is this young. What is above that can go back to your savings wallet.`);
        await ways.atHome(async () => {
          step("register");
          await written(k, registerKeystore(pool, pause));
          if (!registered) await pause();
          const older = (await latest(k))?.deposit;
          let mine: SentDeposit | null = null;
          await written(
            k,
            shield(pool, has.usdt < room ? has.usdt : room, {
              onStep: step,
              pause,
              onSent: (hash, count, commitment) => {
                const deposit = (mine = { hash, count, commitment, at: seconds() });
                return insist(update(k, (k) => ({ ...k, deposit })));
              },
            }).catch(async (e) => {
              if (e instanceof Unconfirmed && mine) throw new Pending("deposit", e.message);
              // The chain has not even taken it, so it is not on its way.
              if (isNoFee(e) && mine) await update(k, (k) => (k.deposit?.hash === mine!.hash ? { ...without(k, "deposit"), ...(older && { deposit: older }) } : k));
              throw e;
            }),
          );
        });
        await update(k, (k) => without(without(k, "deposit"), "step"));
      });
    },

    refill(usdt, anyway, hoped = view.open) {
      const was = shown;
      return run("refill", async (k, step) => {
        const at = k.small.at(-1)?.at;
        if (!at) throw new Error("Choose a small wallet first.");
        step("check");
        const { link, by, needsGas } = await readPocket(client, at, own(k, at), partners);
        if (link === "linked") {
          const whom = same(by!, account(k.words).address) ? "your refill wallet" : isSmall(k, by!) ? `your older small wallet ${short(by!)}` : `your wallet ${short(by!)}`;
          throw new Error(`This small wallet and ${whom} had a payment with each other, so everyone can see that they belong together. Nothing was sent. ${LINKED}`);
        }
        if (link === "unknown" && !anyway) throw new Error(UNREAD);
        await pay(k, await relayed(account(k.words), "relayer"), hoped, was, { to: at, usdt, gas: needsGas }, step);
      });
    },

    home(typed, usdt, sure, hoped = view.open) {
      const was = shown;
      return run("home", async (k, step) => {
        const to = atHome(k, typed, sure);
        const pool = await relayed(account(k.words), "home");
        await remember(k, to);
        await ways.atHome(() => pay(k, pool, hoped, was, { to, usdt, gas: false, home: true }, step));
      });
    },

    back: (typed, sure) => {
      const was = view.loose;
      return run("back", async (k, step) => {
        const me = account(k.words);
        const to = atHome(k, typed, sure);
        await assertLanded(k);
        const { usdt, shares: loose } = await balances(me.address);
        assertThere(usdt + loose, was ? was.usdt + was.shares : 0n);
        await remember(k, to);
        const out: Send = (tx) => written(k, send(me)(tx));
        let stuck: Error | null = null;
        // The USDT that is there goes home also when this does not work.
        if (loose > 0n) {
          await ways
            .atHome(() => sharesToUsdt({ chain: client, address: me.address, send: out }, loose, step))
            .catch((e) => {
              if (e instanceof Pending) throw e;
              stuck = e;
            });
        }
        step("pay");
        const [has, price, registered] = await Promise.all([balances(me.address), client.getGasPrice(), readRegistration(client, me.address)]);
        assertThere(has.usdt, was?.usdt);
        // Next to shares that are stuck, less than a cent is not worth a payment of its own.
        const sends = has.usdt >= (stuck ? CENT : 1n);
        if (sends) await out({ to: USDT, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, has.usdt] }) });
        if (stuck) throw isNoFee(stuck) ? stuck : new Error(`${sends ? "A part of your money" : "Your money"} lies in your refill wallet as ppUSDT and could not be turned into USDT.${sends ? " The USDT has been sent." : ""} Try again later.`, { cause: stuck });
        const empty = async () => {
          const pool = rescue ?? (await session(me));
          await pool.session.discoverNotes();
          return total(await notesOf(pool)) === 0n && (await believed(pool));
        };
        /** Whoever wanted only the BNB back has to hear that it is still here. */
        const only = has.bnb > 0n && has.usdt < CENT;
        // As long as the pool holds money, or nobody can say so, the BNB may be needed to get it out.
        if ((registered || entered === me.address) && !(await empty().catch(() => false))) {
          if (only) throw new Error("The BNB stays in your refill wallet for now. The pool may still hold money of yours, and getting that out needs BNB. Try again in a few minutes.");
          return;
        }
        const rest = has.bnb - price * GAS_TO_SEND;
        if (rest > 0n) await out({ to, value: rest });
        else if (only) throw new Error("The BNB that is left is too little to send, so it stays in your refill wallet.");
        await update(k, (k) => without(k, "step"));
      });
    },

    exit: (which) => {
      const shown = view.pool?.refused.map((n) => n.commitment) ?? [];
      return run("exit", async (k, step) => {
        const me = account(k.words);
        const lost = await assertLanded(k);
        const read = async (pool: Pool) => ({ pool, found: await notesOf(pool) });
        const { pool, found } = await session(me).then(read).then(async (r) => {
          // The public list alone says what is spent. When nothing is left by its word and it does not fit the payments, BNB Chain is asked.
          if (inPool(r.found).length === 0 && !(await believed(r.pool))) throw new Error("The pool's public index cannot be right.");
          return r;
        }).catch(async () => {
          // The nodes hear of every note then, but this way out shows them on the chain anyway.
          ways.inPublic();
          step("read");
          const older = rescue;
          if (!older) return read((rescue = await open(me, { exitOnly: true })));
          // It may have been open for hours, and a node may no longer say what came in since.
          if (!(await older.session.discoverNotes().then(() => true, () => false))) rescue = await open(me, { exitOnly: true }).catch(() => older);
          return read(rescue!);
        });
        const all = inPool(found);
        const lists = pool.screening();
        // Without the pool's own lists the screen is the last to know what was refused.
        const refused = async () => (lists ? (await screened(found, lists)).refused : all.filter((n) => shown.includes(n.commitment)));
        const notes = which === "all" ? all : await refused();
        const loose = (await balances(me.address)).shares;
        if (notes.length === 0 && loose === 0n) throw new Error("There is nothing in the pool to take out.");
        // Money that a payment left over names that payment.
        if (notes.some((n) => !ways.isHome(n.commitment))) ways.inPublic();
        // Every sum below names what was put in.
        await ways.atHome(async () => {
          let [out, gone, stays, last]: [boolean, unknown, unknown, unknown] = [false, null, null, null];
          // One that cannot leave holds up no other, and all of them come first: what has left the pool is safe, whatever the last step does.
          for (const n of notes) {
            let gotOut = false;
            const took = takeOutInPublic(pool, n.commitment, step, () => {
              left.add(n.commitment);
              out = gotOut = true;
            });
            try {
              await written(k, took, () => (gotOut ? undefined : n.commitment));
              left.add(n.commitment);
              out = true;
            } catch (e) {
              if (e instanceof Pending) throw e;
              if (gotOut) last = e;
              else if (e instanceof Gone) gone = e;
              else stays ??= e;
              if (isNoFee(e)) break;
            }
          }
          const truth = out ? "A part of your money is out already and lies in your refill wallet." : lost ? "But your last step may still go through, so look at your refill wallet before you go on." : null;
          if (isNoFee(stays)) throw stays;
          const rest = (await balances(me.address)).shares;
          if (rest > 0n) await written(k, sharesToUsdt(pool, rest, step)).catch((e) => Promise.reject(e instanceof Pending ? e : (last ?? e)));
          if (stays) throw truth ? partly(stays, truth) : stays;
          // What a payment left over is not taken out by itself: that would show whose payment it was.
          const isNew = ({ commitment }: PoolNote) => !notes.some((n) => n.commitment === commitment);
          if (gone && which === "all" && inPool(await notesOf(pool)).some(isNew)) throw new Error(`Another payment has gone out meanwhile, perhaps from another device. What it left is still in the pool.${out ? " The rest of your money is out already and lies in your refill wallet." : ""}`);
          if (gone && !out && rest === 0n) throw gone;
        });
        await update(k, (k) => without(k, "step"));
      });
    },

    look: lookAfresh,
    hush: () => quiet("command"),
    stop() {
      stopped = true;
      clearTimeout(timer);
      watchers.clear();
    },
  };
}
