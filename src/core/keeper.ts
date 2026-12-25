/**
 * Runs the refill wallet: looks after its money while the page is open, and
 * carries out what the person asks for, one thing at a time. Money goes into the
 * pool or out of it only when a button is pressed. It draws nothing, so the
 * screens, the tests and the practice run all work with the same few commands.
 */
import { type Address, type Hex, type PublicClient, encodeFunctionData, erc20Abi, getAbiItem, getAddress, parseAbi, parseEther } from "viem";
import { readable } from "../readable.ts";
import type { Kept, SentDeposit, SmallWallet, Store } from "../store.ts";
import { LEAST_IN, LINKED, LOST_AFTER, MOST_IN, POOL, PP_USDT, type Refill, UNREAD, USDT } from "./config.ts";
import { type Deal, deal } from "./crowd.ts";
import { filled, withDay } from "./day.ts";
import { type PoolNotes, type Step, poolNotes, screened, sharesToUsdt, shield, takeOutInPublic } from "./flows.ts";
import { type Count, counts } from "./guess.ts";
import type { Ways } from "./nodes.ts";
import { COMPANY, type Partners, type Pocket, assertPersonal, isPersonal, readAddress, readPocket } from "./pocket.ts";
import type { Payee } from "./payout.ts";
import { type Pool, answered, assertSealed, readRegistration, registerKeystore } from "./pool.ts";
import { type Attempt, type Payment, type SpendStage, assertReceiver, payOut, payments, settleAttempt } from "./spend.ts";
import { type Send, Unconfirmed } from "./tx.ts";
import { type Question, type RefillWallet, accountOf, makeWords, quiz, readWords } from "./words.ts";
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
  /** A payment that was begun and has not shown up yet. Without `outputs` nothing of it has left this device, so it holds up no other. */
  open: Attempt | null;
  job: Job | null;
  /** What a command ran into stays until it was read or the next command starts. What a look ran into goes with the next good look. */
  trouble: string | null;
  by: "command" | "look" | null;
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
const NONE: PoolNotes = { ready: [], waiting: [], refused: [] };
export const EMPTY: View = { address: null, damaged: false, small: [], holds: null, loose: null, pool: null, sealed: null, payments: null, unread: false, counts: null, rate: null, sent: null, open: null, job: null, trouble: null, by: null };

/** Something was handed over, and nobody can say yet what became of it. */
class Pending extends Error {
  readonly of: "deposit" | "payment";
  constructor(of: "deposit" | "payment", text: string) {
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
const total = (n: PoolNotes) => [...n.ready, ...n.waiting, ...n.refused].reduce((s, x) => s + x.shares, 0n);
const unique = (l: Address[]) => l.filter((a, i) => l.findIndex((b) => same(a, b)) === i);
const isSmall = (k: Kept, a: Address) => k.small.some((s) => same(s.at, a));
/** The big wallets: whoever filled the refill wallet or a small one, and where money went home to. */
const big = (k: Kept) => unique([...k.payers, ...k.small.flatMap((s) => (s.big ? [s.big] : [])), ...(k.homes ?? [])]).filter((a) => !isSmall(k, a));
const isBig = (k: Kept, a: Address) => big(k).some((b) => same(a, b));

export function createKeeper({ client, ways, store, open, send, pause, partners, receivers }: Tools): Keeper {
  let view = EMPTY;
  const watchers = new Set<() => void>();
  const patch = (p: Partial<View>) => {
    view = { ...view, ...p };
    for (const fn of watchers) fn();
  };
  /** What the last command could not wait for. */
  let pending: Pending["of"] | null = null;
  const say = (by: "command" | "look", e: unknown) => {
    const text = readable(e);
    if (by === "command") pending = e instanceof Pending ? e.of : null;
    // A look moves nothing anyway, and it may come right after a way out that has worked.
    patch({ trouble: by === "look" ? text.replace(" Your money has not moved.", "") : text, by });
  };
  const quiet = (by: "command" | "look") => {
    if (view.trouble && (by === "command" || view.by === "look")) patch({ trouble: null, by: null });
  };

  /** Now it is known what became of the last deposit or payment. A command had said that nobody knows. */
  const known = (of: Pending["of"]) => {
    if (view.by === "command" && pending === of) quiet("command");
  };

  /** Changes with the words, so that a look that is still under way for older ones writes nothing. */
  let life = 0;
  let opened: Pool | null = null;
  /** Read from the chain alone, which takes minutes. */
  let rescue: Pool | null = null;
  let mine: { words: string; account: RefillWallet } | null = null;
  /** Making an account out of words takes a phone a noticeable moment. */
  const account = (words: string) => (mine?.words === words ? mine : (mine = { words, account: accountOf(words) })).account;
  const reset = () => {
    life++;
    [opened, rescue, mine, dealt, seenUsdt, misses] = [null, null, null, null, 0n, 0];
    payees.clear();
  };
  /** Who got which payment, as far as this page has heard. */
  const payees = new Map<Hex, Payee>();

  /** Says on which side everything belongs that is kept, before anybody is asked about any of it. */
  function mark(k: Kept) {
    const { attempt: a, deposit: d } = k;
    ways.home(account(k.words).address, ...big(k), ...(d ? [d.hash, d.commitment] : []));
    ways.away(...k.small.map((s) => s.at));
    if (a) (a.home ? ways.home : ways.away)(a.to, ...(a.outputs ?? []), ...(a.txHash ? [a.txHash] : []));
  }

  /** The payment that everything else has to wait for. */
  const openIn = ({ attempt: a }: Kept) => (a && !a.turnedAway ? a : null);

  /** Changes what is kept of this wallet, starting from what is stored now: another tab may have written since. False when it is no longer kept. */
  const update = async ({ words }: Kept, change: (k: Kept) => Kept): Promise<boolean> => {
    const now = await store.change((k) => (k?.words === words ? change(k) : k));
    if (now?.words !== words) return false;
    mark(now);
    patch({ small: now.small, sent: now.deposit ?? null, open: openIn(now) });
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
  const without = <K extends "deposit" | "attempt">(k: Kept, key: K): Kept => {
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

  /** What became of a deposit that was sent. Null when nothing is under way any more. */
  async function settleDeposit(k: Kept): Promise<SentDeposit | "failed" | null> {
    const sent = (await latest(k))?.deposit;
    if (!sent) return null;
    const { address } = account(k.words);
    // First the count, then the receipt: a transaction that landed in between is found.
    const made = await client.getTransactionCount({ address });
    const receipt = await client.getTransactionReceipt({ hash: sent.hash }).catch(() => null);
    if (!receipt && made <= sent.count) return sent;
    await update(k, (k) => (k.deposit?.hash === sent.hash ? without(k, "deposit") : k));
    return receipt?.status === "reverted" ? "failed" : null;
  }

  /** After a while it seems lost. What is sent then has the same number, or finds no money left, so only one of the two goes through. */
  const assertLanded = (sent: SentDeposit | "failed" | null) => {
    if (sent && sent !== "failed" && seconds() - sent.at < LOST_AFTER) throw new Pending("deposit", "Your deposit is on its way, but BNB Chain has not confirmed it yet. Give it a moment.");
  };

  const settled = new Map<Hex, "done" | "lost">();
  /** What became of a payment that was handed over. */
  async function settlePayment(k: Kept, pool: Pool): Promise<{ attempt: Attempt; state: "open" | "unspent" | "done" | "lost" } | null> {
    const attempt = (await latest(k))?.attempt;
    if (!attempt) return null;
    const state = await settleAttempt({ session: pool.session, client, attempt });
    if (state === "done" || state === "lost") {
      settled.set(attempt.input, state);
      // Until everything that left the pool has been read again, the screen cannot say that this one arrived. So nobody may pay meanwhile.
      patch({ payments: null, counts: null });
      await update(k, (k) => (k.attempt?.input === attempt.input ? without(k, "attempt") : k));
    }
    return { attempt, state };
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
  const need = async (): Promise<Kept> => {
    const k = await store.kept();
    if (!k) throw new Error("This browser keeps no refill wallet. Open it with your 12 words.");
    return k;
  };
  /** An address that money may go to. */
  function target(k: Kept, typed: string): Address {
    const to = readAddress(typed);
    if (same(to, account(k.words).address)) throw new Error("This is your refill wallet. Choose another address.");
    assertReceiver(to);
    return to;
  }
  /** An address that may be this person's small wallet. */
  function small(k: Kept, typed: string): Address {
    const at = target(k, typed);
    if (isBig(k, at)) throw new Error("This is your savings wallet. Take a new address for the small one, from a wallet app of its own.");
    return at;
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

  let read = "";
  async function lookNow(): Promise<void> {
    const before = life;
    const now = await store.kept().then((k) => ({ k }), (e: unknown) => ({ e }));
    // Another wallet has been opened or this one forgotten meanwhile.
    if (before !== life) return lookNow();
    if ("e" in now) {
      patch({ ...EMPTY, damaged: true });
      throw now.e;
    }
    const { k } = now;
    const { trouble, by } = view;
    if (!k) return patch({ ...EMPTY, trouble, by });
    if (mine && mine.words !== k.words) reset();
    const my = life;
    const gone = () => my !== life;
    const me = account(k.words);
    const { address } = me;
    mark(k);
    if (view.address !== address) patch({ ...EMPTY, address, trouble, by });
    patch({ damaged: false, small: k.small, sent: k.deposit ?? null, open: openIn(k) });

    const [loose, registered] = await Promise.all([balances(address), readRegistration(client, address)]);
    if (gone()) return;
    patch({ loose });
    const end = k.deposit && (await settleDeposit(k));
    if (end === "failed" && pending === "deposit") say("command", new Error("The deposit failed on BNB Chain. Your money is still in your refill wallet."));
    else if (!end) known("deposit");
    await notePayers(k, loose.usdt);
    const at = k.small.at(-1)?.at;
    const [holds, rate] = await Promise.all([at ? Promise.all([balance(USDT, at), client.getBalance({ address: at })]).then(([usdt, bnb]) => ({ usdt, bnb })) : null, readRate()]);
    if (gone()) return;
    patch({ holds, rate });
    if (!registered) return patch({ pool: NONE, sealed: true, payments: [] });

    const fresh = !opened;
    const pool = await session(me);
    if (!fresh) await answered(pool.session.discoverNotes());
    const notes = await screened(await notesOf(pool), pool.screening());
    if (gone()) return;
    patch({ pool: notes, sealed: pool.sealed });
    await settlePayment(k, pool);
    const missed = pool.missed();
    if (missed) throw missed;
    // A payment changes the notes, so the list is read again only after one.
    const state = JSON.stringify((await pool.session.exportAccount()).notes.map((n) => [n.commitment, n.status]));
    if (state === read && view.payments) return;
    const paid = await payments(pool.session, client, receivers, payees).catch(() => null);
    if (gone()) return;
    read = paid ? state : "";
    // Whoever else got something may be a small wallet that was filled on another device.
    ways.away(...receiversOf(paid).filter((a) => !ways.isHome(a)));
    patch({ payments: paid, unread: !paid });
    if (paid && !view.open) known("payment");
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let failed = false;
  const began = Date.now();
  /** Waiting for money or for the chain takes seconds, waiting for the pool's approval minutes. */
  const delay = () => {
    if (failed || view.sent || view.open?.outputs || (view.pool && !view.payments)) return 10_000;
    if (view.pool?.waiting.length) return 60_000;
    if (view.pool?.ready.length) return 300_000;
    return Date.now() - began < 900_000 ? 5_000 : 30_000;
  };
  let looking: Promise<void> | null = null;
  /** The look under way has begun to read, so it knows nothing of what a command did after that. */
  let reading = false;
  const look = () =>
    (looking ??= (async () => {
      clearTimeout(timer);
      try {
        await inTurn(() => ((reading = true), lookNow()));
        await recount();
        failed = false;
        quiet("look");
      } catch (e) {
        failed = true;
        // The words of a command are worth more than another "did not answer".
        if (view.by !== "command") say("look", e);
      } finally {
        looking = null;
        reading = false;
        if (!stopped && view.address) timer = setTimeout(look, delay());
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

  const LANDED = "Your last payment went through after all, so nothing was sent now. Look at your small wallet before you go on.";
  /** `home`: money for the big wallet, and no refill. */
  async function pay(k: Kept, pool: Pool, shown: Attempt | null, { to, usdt, gas, home }: { to: Address; usdt: number; gas: boolean; home?: true }, step: (s: SpendStage) => void) {
    const last = await settlePayment(k, pool);
    if (last?.state === "done" || (!last && shown && settled.get(shown.input) !== "lost")) throw new Error(LANDED);
    if (last?.state === "open") throw new Pending("payment", `Your last payment is still open: it was handed over, and BNB Chain does not show yet what became of it. ${NAME} keeps looking. Nothing else was sent.`);
    const result = await payOut({
      session: pool.session,
      client,
      relayer: reached(home ? await pool.home!() : pool.relayer),
      to,
      usdt: parseEther(String(usdt)),
      gas,
      home,
      onStage: step,
      repeats: last?.state === "unspent" ? last.attempt : undefined,
      save: async (attempt) => void (attempt ? await insist(update(k, (k) => ({ ...k, attempt }))) : await update(k, (k) => without(k, "attempt"))),
    });
    if (result.state === "open") throw new Pending("payment", `The payment was handed over, but it has not shown up on BNB Chain yet. ${NAME} keeps looking. If it does not come, try the same one again: only one of the two can go through.`);
    payees.set(result.txHash, { to, usdt: result.received });
  }
  /** Before any money moves there: it is no contract, and this browser still knows it after a crash. */
  const remember = async (k: Kept, to: Address) => {
    ways.home(to);
    await assertPersonal(client, to);
    await insist(update(k, (k) => ({ ...k, homes: unique([...(k.homes ?? []), to]) })));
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
        patch({ ...EMPTY, address: account(words).address });
        ways.home(view.address!);
      }),
    words: async () => (await store.kept())?.words ?? null,
    forget: () =>
      plainly(async () => {
        const free = (idle: boolean) => {
          if (!idle) throw new Error(`Something is still on its way. ${NAME} needs the words until it has arrived.`);
        };
        free(!view.job);
        await store.withLock("wallet", () => store.change((k) => (free(!k || (!k.deposit && !openIn(k)?.outputs)), null)));
        clearTimeout(timer);
        reset();
        patch(EMPTY);
      }),
    async check(typed, filledBy) {
      const k = await need();
      const at = small(k, typed);
      ways.away(at);
      return readPocket(client, at, [...own(k, at), ...(filledBy?.trim() ? [readAddress(filledBy)] : [])], partners);
    },
    use: (typed, filledBy) =>
      plainly(async () => {
        await update(await need(), (k) => {
          const at = small(k, typed);
          const old = k.small.find((s) => same(s.at, at));
          const filled = filledBy?.trim() ? readAddress(filledBy) : old?.big;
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

    start: () =>
      run("start", async (k, step) => {
        const me = account(k.words);
        assertLanded(await settleDeposit(k));
        const [has, price, rate, registered] = await Promise.all([balances(me.address), client.getGasPrice(), readRate(), readRegistration(client, me.address)]);
        if (has.usdt < parseEther(String(LEAST_IN))) throw new Error(`The refill wallet needs at least ${LEAST_IN} USDT to start. Send a little more to it from your savings wallet.`);
        if (has.bnb < price * GAS_TO_START) throw new Error("The refill wallet has too little BNB for the network fees. Send 0.001 BNB to it from your savings wallet, never from a small one. Then try again.");
        const pool = await relayed(me, "relayer");
        await assertSealed(pool);
        const inside = registered ? (total(await notesOf(pool)) * rate) / ONE : 0n;
        const room = parseEther(String(MOST_IN)) - inside;
        if (room < parseEther(String(LEAST_IN))) throw new Error(`${NAME} puts at most ${MOST_IN} USDT into the pool for you while it is this young. What is above that can go back to your savings wallet.`);
        await ways.atHome(async () => {
          step("register");
          await registerKeystore(pool, pause);
          if (!registered) await pause();
          await shield(pool, has.usdt < room ? has.usdt : room, {
            onStep: step,
            pause,
            onSent: (hash, count, commitment) => insist(update(k, (k) => ({ ...k, deposit: { hash, count, commitment, at: seconds() } }))),
          }).catch(async (e) => {
            throw e instanceof Unconfirmed && (await latest(k))?.deposit ? new Pending("deposit", e.message) : e;
          });
        });
        await update(k, (k) => without(k, "deposit"));
      }),

    refill: (usdt, anyway, shown = view.open) =>
      run("refill", async (k, step) => {
        const at = k.small.at(-1)?.at;
        if (!at) throw new Error("Choose a small wallet first.");
        step("check");
        const { link, by, needsGas } = await readPocket(client, at, own(k, at), partners);
        if (link === "linked") {
          const whom = same(by!, account(k.words).address) ? "your refill wallet" : isSmall(k, by!) ? `your older small wallet ${short(by!)}` : `your wallet ${short(by!)}`;
          throw new Error(`This small wallet and ${whom} had a payment with each other, so everyone can see that they belong together. Nothing was sent. ${LINKED}`);
        }
        if (link === "unknown" && !anyway) throw new Error(UNREAD);
        await pay(k, await relayed(account(k.words), "relayer"), shown, { to: at, usdt, gas: needsGas }, step);
      }),

    home: (typed, usdt, sure, shown = view.open) =>
      run("home", async (k, step) => {
        const to = atHome(k, typed, sure);
        const pool = await relayed(account(k.words), "home");
        await remember(k, to);
        await ways.atHome(() => pay(k, pool, shown, { to, usdt, gas: false, home: true }, step));
      }),

    back: (typed, sure) =>
      run("back", async (k, step) => {
        const me = account(k.words);
        const to = atHome(k, typed, sure);
        assertLanded(await settleDeposit(k));
        await remember(k, to);
        const out = send(me);
        const loose = (await balances(me.address)).shares;
        if (loose > 0n) await ways.atHome(() => sharesToUsdt({ chain: client, address: me.address, send: out }, loose, step));
        step("pay");
        const [has, price, registered] = await Promise.all([balances(me.address), client.getGasPrice(), readRegistration(client, me.address)]);
        if (has.usdt > 0n) await out({ to: USDT, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, has.usdt] }) });
        const empty = async () => {
          const pool = await session(me);
          await pool.session.discoverNotes();
          return total(await notesOf(pool)) === 0n;
        };
        // As long as the pool holds money, or nobody can say so, the BNB may be needed to get it out.
        if (registered && !(await empty().catch(() => false))) return;
        const rest = has.bnb - price * GAS_TO_SEND;
        if (rest > 0n) await out({ to, value: rest });
      }),

    exit: (which) => {
      const shown = view.pool?.refused.map((n) => n.commitment) ?? [];
      return run("exit", async (k, step) => {
        const me = account(k.words);
        const read = async (pool: Pool) => ({ pool, found: await notesOf(pool) });
        const { pool, found } = await session(me).then(read).catch(async () => {
          // The nodes hear of every note then, but this way out shows them on the chain anyway.
          ways.inPublic();
          step("read");
          return read((rescue ??= await open(me, { exitOnly: true })));
        });
        const all = [...found.ready, ...found.waiting, ...found.refused];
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
          if (loose > 0n) await sharesToUsdt(pool, loose, step);
          for (const n of notes) {
            await takeOutInPublic(pool, n.commitment, step);
            left.add(n.commitment);
          }
        });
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
