import { type ReactNode, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Address, type Hex, erc20Abi, formatEther, formatUnits, parseEther } from "viem";
import type { NestFile } from "../core/backup.ts";
import { type Buy, type PublicDeposit, moveChecks } from "../core/checks.ts";
import { ASSETS, ASSET_IDS, type AssetId, BUCKETS, type Bucket, POOL, PP_USDT, USDT, factory, isOpen } from "../core/config.ts";
import { type Balances, type SignedOrder, nestBalances } from "../core/exit.ts";
import { poolNotes, screened } from "../core/flows.ts";
import { type Due, type Plan, SHAPES, describe, due, progress } from "../core/plan.ts";
import { type Pool, interestEarned, readRegistration } from "../core/pool.ts";
import { type Prices, median30, readPrices } from "../core/prices.ts";
import { fetchPublicRecord } from "../core/record.ts";
import { type Attempt, boughtInto, partsFor, reach } from "../core/spend.ts";
import { type Entry, lookAfter, now } from "../moves.ts";
import type { Flight, Scene, SceneState } from "../scene/scene.ts";
import { type AccountStore, type SentDeposit, accountStore, activeNest, backupProven, nests, openOrder } from "../store.ts";
import { chain, nestChain, readable, tokenBalance } from "../wallet.ts";
import type { Who } from "./App.tsx";
import { Nest } from "./Nest.tsx";
import { Open } from "./Open.tsx";
import { GAS_BNB, PutIn } from "./PutIn.tsx";
import { TakeOut } from "./TakeOut.tsx";
import { Name, amount, atLeast, money, short } from "./bits.tsx";

/** What the next move depends on. Read first. */
interface Core {
  usdt: bigint;
  bnb: bigint;
  /** Pool shares that sit in the wallet: a deposit taken back only halfway. */
  loose: bigint;
  /** USDT that one pool share is worth, scaled by 1e18. */
  rate: bigint;
  notes: Awaited<ReturnType<typeof poolNotes>>;
  registered: boolean;
  /** Everything the pool holds, in shares. */
  poolShares: bigint;
  nest: Balances | null;
  /** The nest that `nest` and `bought` are about. */
  of: Address | null;
}
/** From sources that can be slow or silent. Null: not read. */
interface Extra {
  deposits: PublicDeposit[] | null;
  prices: Prices | null;
  medians: Partial<Record<AssetId, bigint | null>>;
  /** Every purchase of this account into the nest in use, also those made on another device. */
  bought: Buy[] | null;
  /** USDT earned in the pool so far. */
  earned: bigint | null;
}
export type Holdings = Core & Extra;
/** New readings over old ones. What was read about another nest says nothing about this one. */
const over = (h: Holdings, core: Core): Holdings => ({ ...h, ...core, bought: h.of === core.of ? h.bought : null });
/** What is under way, as this device wrote it down. `broken`: entries that could not be read. */
export interface Kept {
  nest: NestFile | null;
  proven: boolean;
  attempt: Attempt | null;
  order: SignedOrder | null;
  deposit: SentDeposit | null;
  plan: Plan | null;
  planLost: boolean;
  broken: { what: Entry | "nest"; text: string }[];
}
export interface SheetProps extends Who {
  pool: Pool;
  store: AccountStore;
  held: Holdings;
  kept: Kept;
  planDue: Due | null;
  /** The open move has taken nothing from the pool so far, so it may be tried again. */
  unspent: boolean;
  /** A deposit that went out and is not confirmed yet. */
  sent: Hex | null;
  /** Reads this device's notes again. */
  reread: () => void;
  /** Opens the account again from the chain alone. Null when it is open that way. */
  deep: (() => void) | null;
  refresh: () => Promise<void>;
  onClose: () => void;
  /** Closes the sheet, lets the bird fly, and shows the new balances with a line about what happened. */
  finish: (flight: Flight | null, note: ReactNode) => Promise<void>;
}

export const sum = (l: { shares: bigint }[]) => l.reduce((s, n) => s + n.shares, 0n);
export const worth = (shares: bigint, rate: bigint) => (shares * rate) / 10n ** 18n;
/** USDT to have in the wallet for a deposit: a little above today's price, which rises with interest. */
export const needed = (b: Bucket, rate: bigint) => (worth(parseEther(String(b)), rate) * 10_003n) / 10_000n;
const smallest = (rate: bigint) => needed(BUCKETS[0], rate);
/** Less than this is rounding, not money. */
export const DUST = 10n ** 15n;
/** Notes that no deposit of yours made are change from a purchase. While the index is silent, any cleared note might be. */
export const isChange = (n: { commitment: string }, deposits: PublicDeposit[] | null) => !deposits?.some((d) => d.commitment !== undefined && BigInt(d.commitment) === BigInt(n.commitment));
export const checksFor = (h: Holdings, me: string, shares: bigint) =>
  moveChecks({ deposits: h.deposits, me, asset: PP_USDT, shares, usual: BUCKETS.map((b) => parseEther(String(b))), poolShares: h.poolShares, earlier: h.bought, parts: partsFor(h.notes.ready, shares), now: now() });

/** In dollars, or null when it has no usable price. */
export function dollars(id: AssetId | "usdt", n: bigint, prices: Prices | null): number | null {
  const price = id === "usdt" ? prices?.usdt : prices?.asset[id];
  return n === 0n ? 0 : !price ? null : Number(formatUnits(n, id === "usdt" ? 18 : ASSETS[id].decimals)) * Number(formatUnits(price, 8));
}
/** The assets that are in the nest and more than a rounding error, largest first. */
export function inNest(h: Pick<Holdings, "nest" | "prices">): { id: AssetId | "usdt"; n: bigint; usd: number | null }[] {
  if (!h.nest) return [];
  const all = [...ASSET_IDS.map((id) => ({ id: id as AssetId | "usdt", n: h.nest!.asset[id] })), { id: "usdt" as const, n: h.nest.usdt }];
  return all
    .map((x) => ({ ...x, usd: dollars(x.id, x.n, h.prices) }))
    .filter((x) => x.n > 0n && (x.usd === null || x.usd >= 0.01))
    .sort((a, b) => (b.usd ?? Infinity) - (a.usd ?? Infinity));
}

/**
 * The chain knows every purchase, whatever this device remembers. Without it the
 * device's own list will do for a nest that nothing has reached or left yet.
 */
async function earlierBuys(pool: Pool, store: AccountStore, nest: Address, inside: Balances): Promise<Buy[] | null> {
  try {
    return await boughtInto({ session: pool.session, client: chain, nest });
  } catch (e) {
    console.warn(e);
    if (inside.usdt > 0n || ASSET_IDS.some((a) => inside.asset[a] > 0n)) return null;
    try {
      return (await nestChain.getCode({ address: nest })) ? null : store.buysInto(nest);
    } catch {
      return null;
    }
  }
}

/** The mist on screen is the outcome of the privacy checks: 1 thin, 3 thick. An unread check counts as thin. */
export function mistFor(h: Holdings, me: string): 1 | 2 | 3 {
  const good = checksFor(h, me, parseEther(String(BUCKETS[0]))).filter((c) => c.verdict === "good").length;
  return good === 3 ? 3 : good === 2 ? 2 : 1;
}
/** The same outcome in words, under the pool's amount. */
const CROWD = { 1: "easy to guess", 2: "partly hidden", 3: "good crowd" };

type Sheets = "in" | "nest" | "out";
/** What to do next, in one sentence, and which button does it. */
function nextStep(h: Holdings, k: Kept, planDue: Due | null, pool: Pool): [string, Sheets | null] {
  const { notes, usdt, rate, loose } = h;
  const mine = notes.ready.length + notes.waiting.length + notes.refused.length;
  const holds = inNest(h).length > 0;
  const lost = k.broken[0];
  if (lost) return [lost.text, lost.what === "deposit" ? "in" : "nest"];
  if (k.nest && !h.nest) return ["Looking into your vault.", null];
  if (loose > DUST) return ["A deposit left the pool, but the last step is missing: it is in your wallet as ppUSDT, not USDT.", "out"];
  if (k.attempt) return ["Your last move out of the pool is not confirmed yet. Nothing else leaves until it is.", k.attempt.kind === "buy" ? "nest" : "out"];
  if (k.order) return ["Your vault’s last order is still open. It goes through or runs out within minutes.", "out"];
  if (k.deposit) return ["Your deposit was sent and is not confirmed yet.", null];
  if (!pool.relayer) return mine > 0 ? ["This account was opened to take money home. Take out returns it in public.", "out"] : ["There is nothing of yours in the pool.", null];
  if (!isOpen() && mine === 0 && !holds) return ["Hornbill is not open yet. Please do not put money in.", null];
  if (k.planLost) return [describe({ kind: "unreadable" }, { plan: null, now: now(), usdt: null }).line, "nest"];
  if (planDue && planDue.kind !== "done" && planDue.kind !== "ended") {
    const usd = k.plan ? worth(parseEther(String(k.plan.spec.size)), rate) : null;
    return [describe(planDue, { plan: k.plan, now: now(), usdt: usd }).line, planDue.kind === "wait" || planDue.kind === "short" || planDue.kind === "closed" ? null : "nest"];
  }
  const enough = reach(notes.ready) >= parseEther(String(BUCKETS[0]));
  if (enough && !factory()) return ["The pool has cleared your deposit. The vault is not on BNB Chain yet, so it stays here and earns interest.", null];
  if (enough) return [holds ? "There is cleared money in the pool. Buy more, or let it earn interest." : "The pool has cleared your deposit. You can buy with it now, or wait until more people have joined.", "nest"];
  if (notes.refused.length > 0) return ["The pool did not accept a deposit. You can take it back, in public.", "out"];
  if (notes.waiting.some((n) => n.asks)) return ["The pool asks for more proof about a deposit. See privacypools.com, or take it back, in public.", "out"];
  if (notes.waiting.some((n) => overdue(n, h.deposits))) return ["The pool is taking longer than the 7 days it promises. You can wait, or take the deposit back, in public.", "out"];
  if (notes.waiting.length > 0) return [k.nest && k.proven ? "The pool is checking your deposit. Often within an hour, 7 days at most. Nothing is lost if you close this." : "The pool is checking your deposit. Meanwhile, build your vault.", k.nest && k.proven ? null : "nest"];
  if (notes.ready.length > 0 && !holds) return ["What is left in the pool is too little for a purchase. It keeps earning interest.", null];
  if (holds) return ["Your savings are in the vault.", null];
  if (usdt >= smallest(rate) && h.bnb < GAS_BNB) return ["Your wallet needs a little BNB for network fees before you can put in. 0.001 BNB is enough.", null];
  if (usdt >= smallest(rate)) return ["Your USDT sits in your wallet, where anyone can count it.", "in"];
  return [`Send at least ${atLeast(smallest(rate))} USDT on BNB Chain to your wallet, plus 0.001 BNB for fees. Press your address above to copy it.`, null];
}

/** Longer than the pool says a check can take. */
const overdue = (n: { commitment: string }, deposits: PublicDeposit[] | null) => {
  const d = deposits?.find((x) => x.commitment !== undefined && BigInt(x.commitment) === BigInt(n.commitment));
  return d !== undefined && now() - d.time > 7 * 86_400;
};

/** This device's notes. One that cannot be read stops only what depends on it, and says so. */
function readKept(store: AccountStore): Kept {
  const k: Kept = { nest: null, proven: false, attempt: null, order: null, deposit: null, plan: null, planLost: false, broken: [] };
  const look = (what: Entry | "nest", f: () => void) => {
    try {
      f();
    } catch (e) {
      k.broken.push({ what, text: readable(e) });
    }
  };
  look("nest", () => {
    k.nest = activeNest();
    k.proven = k.nest !== null && backupProven(k.nest);
  });
  look("move", () => (k.attempt = store.attempt.get()));
  look("deposit", () => (k.deposit = store.deposit.get()));
  look("order", () => k.nest && (k.order = openOrder(k.nest.nest).get()));
  try {
    k.plan = store.plan.get();
  } catch {
    k.planLost = true;
  }
  return k;
}

export function Account({ address, provider, scene, setOwn, onLeave, onNest }: Who & { onNest: () => void; scene: RefObject<Scene | null>; setOwn: (s: Omit<SceneState, "flock">) => void; onLeave: () => void }) {
  const [pool, setPool] = useState<Pool | null>(null);
  const [deep, setDeep] = useState(false);
  const store = useMemo(() => pool && accountStore(pool.keys.viewingPrivateKey as Hex), [pool]);
  if (!pool || !store) return <Open address={address} provider={provider} onOpen={setPool} onClose={onLeave} onNest={onNest} deep={deep} />;
  return <Home address={address} provider={provider} scene={scene} setOwn={setOwn} pool={pool} store={store} onNest={onNest} deep={pool.relayer ? () => { setDeep(true); setPool(null); } : null} />;
}

function Home({ address, provider, scene, setOwn, pool, store, onNest, deep }: Who & { onNest: () => void; deep: (() => void) | null; scene: RefObject<Scene | null>; setOwn: (s: Omit<SceneState, "flock">) => void; pool: Pool; store: AccountStore }) {
  const [latest, setHeld] = useState<Holdings | null>(null);
  const [kept, setKept] = useState<Kept>(() => readKept(store));
  const [sheet, setSheet] = useState<Sheets | null>(null);
  const [note, setNote] = useState<ReactNode>(null);
  const [trouble, setTrouble] = useState(false);
  const [unspent, setUnspent] = useState(false);
  const moving = useRef(false);
  /** A move has just ended and the new balances are not in yet. */
  const [settling, setSettling] = useState(false);
  const nest = kept.nest?.nest ?? null;
  /** The nest in use can change while a reading is on its way. */
  const using = useRef(nest);
  using.current = nest;
  const held = useMemo<Holdings | null>(() => latest && (latest.of === nest ? latest : { ...latest, nest: null, bought: null, of: nest }), [latest, nest]);
  const reread = useCallback(() => setKept(readKept(store)), [store]);

  const read = useCallback(async (): Promise<Core> => {
    await pool.session.discoverNotes();
    const [usdt, bnb, loose, rate, notes, registered, poolShares, inside] = await Promise.all([
      tokenBalance(USDT, address),
      chain.getBalance({ address }),
      tokenBalance(PP_USDT, address),
      pool.session.yieldFor(PP_USDT)!.router.quote(10n ** 18n).then((q) => q.underlyingNeeded),
      poolNotes(pool.session).then(screened),
      readRegistration(chain, address),
      chain.readContract({ address: PP_USDT, abi: erc20Abi, functionName: "balanceOf", args: [POOL.poolVault] }),
      nest ? nestBalances(nestChain, nest) : null,
    ]);
    return { usdt, bnb, loose, rate, notes, registered: registered !== null, poolShares, nest: inside, of: nest };
  }, [pool, address, nest]);
  /** A service that stops answering does not wipe the record or the interest; an old price is not kept. */
  const readExtra = useCallback(async (core: Core) => {
    const plan = readKept(store).plan;
    const watched = plan?.spec.dip ? (Object.keys(SHAPES[plan.spec.shape]) as AssetId[]).filter((a) => a !== "sgov") : [];
    const [deposits, prices, earned, bought, medians] = await Promise.all([
      fetchPublicRecord().then((r) => r.deposits, () => null),
      readPrices(chain).catch(() => null),
      interestEarned(pool.session).catch(() => null),
      nest ? earlierBuys(pool, store, nest, core.nest!) : [],
      Promise.all(watched.map(async (a) => [a, await median30(chain, a)] as const)),
    ]);
    if (using.current !== core.of) return;
    setHeld((h) => ({ ...core, ...h, deposits: deposits ?? h?.deposits ?? null, prices, bought, medians: Object.fromEntries(medians), earned: earned ?? h?.earned ?? null }));
  }, [pool, store, nest]);
  const refresh = useCallback(async () => {
    if (moving.current) return;
    try {
      const news = await lookAfter({ pool, store, nest: kept.nest });
      const core = await read();
      if (moving.current || using.current !== core.of) return;
      reread();
      setUnspent(news.unspent);
      if (news.line) setNote(news.line);
      setHeld((h) => h && over(h, core));
      setTrouble(false);
      await readExtra(core);
    } catch (e) {
      console.error(e);
      setTrouble(true);
    }
  }, [pool, store, kept.nest?.nest, read, readExtra, reread]);
  useEffect(() => {
    void refresh();
    const t = setInterval(() => document.visibilityState === "visible" && void refresh(), 60_000);
    return () => clearInterval(t);
  }, [refresh]);

  const planDue = useMemo(() => (held && kept.plan ? due(kept.plan, { now: now(), notes: held.notes.ready.map((n) => n.shares), prices: held.prices, median30: held.medians }) : null), [held, kept.plan]);
  const holds = held ? inNest(held) : [];
  useEffect(() => {
    if (!held) return;
    const mine = held.notes.ready.length + held.notes.waiting.length + held.notes.refused.length;
    const showPlan = kept.plan && !kept.plan.ended;
    setOwn({ mine, home: held.usdt >= smallest(held.rate) || (mine === 0 && holds.length === 0), nest: holds.length > 0 ? "full" : nest ? "open" : "bare", mist: mistFor(held, address), ...(showPlan && { figs: progress(kept.plan!).perches.map((p) => ({ kind: p.asset, state: p.state })) }) });
  }, [held, kept, nest, setOwn, address]);

  // The next step has changed, so a line about the last one is out of date.
  const step = held && nextStep(held, kept, planDue, pool)[0];
  const before = useRef(step);
  const mine = useRef(false);
  useEffect(() => {
    if (before.current === step) return;
    before.current = step;
    if (mine.current) mine.current = false;
    else setNote(null);
  }, [step]);

  const finish = async (flight: Flight | null, line: ReactNode) => {
    moving.current = true;
    setSettling(true);
    setSheet(null);
    setNote(line);
    try {
      const [core] = await Promise.all([read(), flight && scene.current?.fly(flight)]);
      const next = readKept(store);
      // The move itself changes the next step; its own line stays.
      mine.current = held !== null && nextStep({ ...held, ...core }, next, null, pool)[0] !== step;
      setKept(next);
      setHeld((h) => h && over(h, core));
      void readExtra(core);
    } catch (e) {
      console.error(e);
      reread();
      setTrouble(true);
    } finally {
      moving.current = false;
      setSettling(false);
    }
  };

  if (!held)
    return trouble ? (
      <p className="hud-note" role="alert">The pool could not be read. Your money is still there. <button className="link" onClick={() => void refresh()}>Try again</button> <button className="link" onClick={onNest}>Open my vault</button></p>
    ) : (
      <p className="busy hud-note" role="status">Reading your balances</p>
    );

  const { notes, rate } = held;
  const shares = sum(notes.ready) + sum(notes.waiting) + sum(notes.refused);
  const inPool = worth(shares, rate);
  const nestUsd = (nest && !held.nest) || holds.some((x) => x.usd === null) ? null : holds.reduce((s, x) => s + x.usd!, 0);
  const [line, next] = nextStep(held, kept, planDue, pool);
  const props: SheetProps = { address, provider, pool, store, held, kept, planDue, sent: kept.deposit?.hash ?? null, unspent, reread, deep, refresh, onClose: () => { setSheet(null); reread(); }, finish };
  const hint = (f: Flight) => ({ onPointerEnter: () => scene.current?.hint(f), onPointerLeave: () => scene.current?.hint(null), onFocus: () => scene.current?.hint(f), onBlur: () => scene.current?.hint(null) });
  const nestLine = !factory() ? "not open yet" : notes.ready.length > 0 ? `${amount(worth(sum(notes.ready), rate))} USDT ready` : notes.waiting.length > 0 ? "being checked" : "buy, plan, swap";
  const more = nests().filter((n) => n.nest !== nest).length;
  const names = holds.map((x) => (x.id === "usdt" ? "USDT" : ASSETS[x.id].name));
  return (
    <>
      <div className="spots" aria-hidden="true">
        <button tabIndex={-1} title="Put in" disabled={settling} onClick={() => setSheet("in")} />
        <button tabIndex={-1} title="Vault" disabled={settling} onClick={() => setSheet("nest")} />
      </div>
      <header className="bar">
        <span className="wordmark"><Name /></span>
        <button className="chip" title="Copy your address" onClick={() => void navigator.clipboard.writeText(address).then(() => setNote("Your address is copied."), () => {})}>{short(address)}</button>
      </header>
      <section className="hud" aria-label="Your savings">
        <p className="total"><strong>{nestUsd === null ? `${amount(inPool)} USDT` : money(nestUsd + Number(formatEther(inPool)))}</strong> <span>{nestUsd === null ? "in the pool, plus your vault" : "saved"}</span></p>
        <dl className="places">
          <div><dt>Wallet</dt><dd>{amount(held.usdt)} <small>USDT</small></dd><dd className="who-sees">anyone can see</dd></div>
          <div><dt>Pool</dt><dd>{amount(inPool)} <small>USDT</small></dd><dd className="who-sees">{inPool > 0n ? CROWD[mistFor(held, address)] : "nothing yet"}</dd></div>
          <div><dt>Vault</dt><dd>{!nest ? "–" : !held.nest ? "–" : nestUsd === null ? "no price now" : money(nestUsd)}</dd><dd className="who-sees">{!nest ? "no vault file here" : !held.nest ? "looking inside" : names.length === 0 ? "empty" : names.length > 2 ? `${names.length} kinds of savings` : names.join(" and ")}{more > 0 && `, ${more} more ${more === 1 ? "vault" : "vaults"} here`}</dd></div>
        </dl>
        {held.earned !== null && held.earned > 0n && <p className="earned">{amount(held.earned, 4)} USDT interest earned</p>}
        <p className="line" role="status">{note ?? line}{note && <button className="link" onClick={() => setNote(null)}>OK</button>}</p>
        {trouble && <p className="line" role="alert">The last update failed, so these numbers may be old. <button className="link" onClick={() => void refresh()}>Try again</button></p>}
      </section>
      <nav className="plank" aria-label="Actions">
        <button className={next === "in" ? "next" : ""} {...hint("in")} disabled={settling} onClick={() => setSheet("in")}>Put in<small>into the pool</small></button>
        <button className={next === "nest" ? "next" : ""} {...hint("nest")} disabled={settling} onClick={() => setSheet("nest")}>Vault<small>{nestLine}</small></button>
        <button className={next === "out" ? "next" : ""} {...hint("out")} disabled={settling} onClick={() => setSheet("out")}>Take out<small>any time</small></button>
      </nav>
      {sheet === "in" && <PutIn {...props} />}
      {sheet === "nest" && <Nest {...props} />}
      {sheet === "out" && <TakeOut {...props} />}
    </>
  );
}
