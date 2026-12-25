import type { PublicDeposit, Ragequit, Spend } from "./record.ts";

/**
 * How many other people could have sent all the refills of one small wallet,
 * worked out from the public record that an attacker reads too.
 *
 * Some payments give their sender away: they empty a deposit exactly, or their
 * rest was taken back in public. Who sent the others nobody can see. So they are
 * dealt out at random, many times, to wallets that had the money at that moment.
 * After each deal it is counted who would still have had enough for this small
 * wallet. All its refills count together, because its address ties them.
 * scripts/attack.ts runs the same code.
 */

/** One payment out of the pool, in pool shares. */
export interface Paid {
  time: number;
  shares: bigint;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const byTime = (a: { time: number }, b: { time: number }) => a.time - b.time;
const bySize = (a: { shares: bigint }, b: { shares: bigint }) => (a.shares < b.shares ? -1 : a.shares > b.shares ? 1 : 0);
const size = (x: bigint) => (x < 0n ? -x : x);
function perWallet(l: readonly PublicDeposit[]) {
  const all = new Map<string, PublicDeposit[]>();
  for (const d of l) all.set(d.from.toLowerCase(), [...(all.get(d.from.toLowerCase()) ?? []), d]);
  return all;
}

/** 0xbow's own app leaves about 0.0004 shares behind when somebody takes everything out. */
const DUST = [2n * 10n ** 14n, 6n * 10n ** 14n] as const;
const EXACT = 10n ** 12n;
const BIG = 9_000n * 10n ** 18n;
/** Whether payments of `out` in all empty deposits of `into`. In a sum of small amounts, any other difference would often be chance. */
const empties = (into: bigint, out: bigint) => size(into - out) <= EXACT || (into - out >= DUST[0] && into - out <= DUST[1]) || (into > BIG && size(into - out) * 20_000n <= into);
/** Two wallets that empty into one large payment, to 5 parts in a million, belong to one person. */
const together = (a: PublicDeposit, b: PublicDeposit, out: bigint) => out > BIG && a.shares * 10n > out && b.shares * 10n > out && size(a.shares + b.shares - out) * 200_000n <= out;

/** Further than this from `n` no sum counts as the same, by either rule above. */
const near = (n: bigint) => (n / 20_000n > DUST[1] ? n / 20_000n : DUST[1]);
/** The first two of a list that fit and add up to about `sum`. `sorted`: the same list by size, so that not every pair has to be tried. */
function firstTwo<T extends { shares: bigint }>(l: readonly T[], sorted: readonly T[], sum: bigint, fit: (a: T, b: T) => boolean): readonly [T, T] | undefined {
  const place = new Map(l.map((x, i) => [x, i]));
  for (const [i, a] of l.entries()) {
    const [least, most] = [sum - near(sum) - a.shares, sum + near(sum) - a.shares];
    let [lo, hi] = [0, sorted.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid]!.shares < least) lo = mid + 1;
      else hi = mid;
    }
    let first = l.length;
    for (; lo < sorted.length && sorted[lo]!.shares <= most; lo++) {
      const j = place.get(sorted[lo]!)!;
      if (j > i && j < first && fit(a, sorted[lo]!)) first = j;
    }
    if (first < l.length) return [a, l[first]!];
  }
  return undefined;
}

/** Payments that empty these deposits exactly, so everyone can tell whose they were. */
export interface Match {
  deposits: readonly PublicDeposit[];
  spends: readonly Spend[];
}
export function matches(deposits: readonly PublicDeposit[], spends: readonly Spend[], asset: string): Match[] {
  const into = deposits.filter((d) => !d.takenBack && same(d.asset, asset)).sort(byTime);
  const out = spends.filter((s) => same(s.asset, asset)).sort(byTime);
  const [intoBySize, outBySize] = [[...into].sort(bySize), [...out].sort(bySize)];
  const found: Match[] = [];
  const done = new Set<PublicDeposit | Spend>();
  const add = (d: readonly PublicDeposit[], s: readonly Spend[]) => {
    found.push({ deposits: d, spends: s });
    for (const x of [...d, ...s]) done.add(x);
  };

  // One payment, one deposit. The closest pairs first.
  const one = into.flatMap((d) => out.filter((s) => s.time >= d.time && empties(d.shares, s.shares)).map((s) => ({ d, s, off: Number(size(d.shares - s.shares)) / Number(d.shares) })));
  for (const { d, s } of one.sort((a, b) => a.off - b.off)) if (!done.has(d) && !done.has(s)) add([d], [s]);
  // Two payments, one deposit.
  for (const d of into) {
    if (done.has(d)) continue;
    const could = (s: Spend) => !done.has(s) && s.time >= d.time && s.shares < d.shares;
    const two = firstTwo(out.filter(could), outBySize.filter(could), d.shares, (a, b) => empties(d.shares, a.shares + b.shares));
    if (two) add([d], two);
  }
  // One payment, two to five deposits of a wallet, or two large ones of two wallets.
  for (const s of out) {
    if (done.has(s)) continue;
    const could = (d: PublicDeposit) => !done.has(d) && d.time <= s.time && d.shares < s.shares;
    const there = into.filter(could);
    let some: readonly PublicDeposit[] | undefined;
    // Among very many deposits of one wallet the search takes minutes, and a sum that fits is often chance. So the newest ones only.
    for (const theirs of perWallet(there).values()) if ((some = addsUp(theirs.slice(-20), s.shares, 5))) break;
    if (!some && s.shares > BIG) some = firstTwo(there, intoBySize.filter(could), s.shares, (a, b) => together(a, b, s.shares));
    if (some) add(some, [s]);
  }
  return found;
}
/** How long people waited whose payments empty a deposit exactly, in seconds. */
const waits = (known: readonly Match[]) => known.flatMap((m) => m.spends.map((s) => s.time - Math.max(...m.deposits.filter((d) => d.time <= s.time).map((d) => d.time))));
/** Two to `most` of these deposits that one payment empties together. */
function addsUp(l: readonly PublicDeposit[], total: bigint, most: number): PublicDeposit[] | undefined {
  const go = (from: number, chosen: PublicDeposit[], left: bigint): PublicDeposit[] | undefined => {
    if (chosen.length > 1 && empties(total - left, total)) return chosen;
    if (chosen.length === most || left < 0n) return undefined;
    for (let i = from; i < l.length; i++) {
      const found = go(i + 1, [...chosen, l[i]!], left - l[i]!.shares);
      if (found) return found;
    }
    return undefined;
  };
  return go(0, [], total);
}

/** The same numbers for the same record, so the answer does not flicker. */
export function dice(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Row {
  time: number;
  amount: number;
}
/** How far below zero a person would have been at the worst moment, after these payments and `more` of them. All lists are in order of time. */
function short(into: readonly Row[], out: readonly Row[], more: readonly Row[] = []): number {
  let [has, worst, i, j, k] = [0, 0, 0, 0, 0];
  while (j < out.length || k < more.length) {
    const p = k === more.length || (j < out.length && out[j]!.time <= more[k]!.time) ? out[j++]! : more[k++]!;
    while (i < into.length && into[i]!.time <= p.time) has += into[i++]!.amount;
    has -= p.amount;
    if (has < worst) worst = has;
  }
  return -worst;
}
// Plain numbers are quick, and a rounding of a billionth decides nothing here.
const row = (x: { time: number; shares: bigint }): Row => ({ time: x.time, amount: Number(x.shares) / 1e18 });

const RUNS = 5;
/** Steps to a history that fits, and then between one that is counted and the next. */
const SETTLE = 60_000;
const APART = 500;
const EACH = 40;
/** What it costs, in shares, to say that a payment that empties a deposit exactly was somebody else's after all. */
const GIVEN_UP = 150;
/** A history may be this many shares short in all, next to the best one. */
const FITS = 25;
const HAIR = 1e-6;

/** Who could have made which payments. Dealing takes a moment, asking it afterwards is quick. */
export interface Deal {
  /** Each entry is one person: a wallet, or two that belong together. */
  people: readonly (readonly string[])[];
  /** What each of them put in, and the part that did not visibly leave. */
  into: readonly (readonly Row[])[];
  still: readonly (readonly Row[])[];
  /** What each of them has certainly paid or taken back. */
  sure: readonly (readonly Row[])[];
  /** For each history that fits the record, everything each of them took out. */
  histories: readonly (readonly (readonly Row[])[])[];
  /** One of the payments asked about has a sender that everyone can see. */
  named: boolean;
  /** How long those waited who visibly took everything out again, in seconds. */
  waits: readonly number[];
}
export interface PublicMoves {
  deposits: readonly PublicDeposit[];
  spends: readonly Spend[];
  ragequits: readonly Ragequit[];
  asset: string;
  /** The payments into this small wallet that are in the record already. They are the question, so nobody else is dealt them. */
  own: readonly Paid[];
}
/** Below this a payment only covers a relayer's fee: money that changed hands inside the pool. */
const PAID_OUT = 10n ** 18n;
export async function deal({ deposits, spends, ragequits, asset, own }: PublicMoves): Promise<Deal> {
  const asked = new Set<Spend>();
  for (const p of own) {
    const s = spends.find((x) => !asked.has(x) && same(x.asset, asset) && x.shares === p.shares && Math.abs(x.time - p.time) < 2);
    if (s) asked.add(s);
  }
  // Whoever takes back what a payment left over has made that payment. A deposit taken back whole is out already.
  const whole = new Set(deposits.map((d) => d.commitment));
  const back = ragequits.filter((r) => same(r.asset, asset) && !whole.has(r.commitment));
  const payer = new Map<Spend, string>();
  for (const r of back) for (const s of spends) if (s.shares >= PAID_OUT && s.outputs.includes(r.commitment)) payer.set(s, r.from);
  const known = matches(deposits, spends.filter((s) => !asked.has(s) && !payer.has(s)), asset);
  const gone = new Set(known.flatMap((m) => m.deposits));
  const wallets = perWallet(deposits.filter((d) => !d.takenBack && same(d.asset, asset)));
  const person = new Map([...wallets.keys()].map((w) => [w, [w]]));
  for (const { deposits: [a, b] } of known) {
    const [one, two] = [person.get(a!.from.toLowerCase())!, person.get((b ?? a)!.from.toLowerCase())!];
    if (one === two) continue;
    one.push(...two);
    for (const w of two) person.set(w, one);
  }
  const who = [...new Set(person.values())];

  const theirs = who.map((p) => p.flatMap((w) => wallets.get(w)!).sort(byTime));
  const into = theirs.map((l) => l.map(row));
  const still = theirs.map((l) => l.filter((d) => !gone.has(d)).map(row));
  const others = spends.filter((s) => same(s.asset, asset) && !asked.has(s) && s.shares > 0n);
  const personOf = (wallet?: string) => who.indexOf(person.get(wallet?.toLowerCase() ?? "")!);
  // What was taken back in public is one more thing that its owner took out.
  const moves = [...others.map((s) => ({ ...s, by: personOf(payer.get(s)), like: personOf(known.find((m) => m.spends.includes(s))?.deposits[0]!.from) })), ...back.map((r) => ({ ...r, by: personOf(r.from), like: -1 })).filter((r) => r.by >= 0)].sort(byTime);
  const pay = moves.map(row);
  const fixed = moves.map((m) => m.by >= 0);
  const owner = moves.map((m) => (m.by >= 0 ? m.by : m.like));
  const sure = who.map((_, w) => pay.filter((_, j) => fixed[j] && owner[j] === w));
  const found = { people: who, into, still, sure, named: [...asked].some((s) => payer.has(s)), waits: waits(known) };
  if (moves.length === 0 || who.length === 0) return { ...found, histories: [who.map(() => [])] };
  const all = who.map((_, w) => w);
  // Whoever had put in enough by then. One payment out of two wallets that are not known to belong together leaves nobody.
  const able = pay.map((p) => {
    const l = all.filter((w) => into[w]!.reduce((s, d) => s + (d.time <= p.time ? d.amount : 0), 0) + HAIR >= p.amount);
    return l.length > 0 ? l : all;
  });
  const cost = (j: number, w: number) => (owner[j]! >= 0 && owner[j] !== w ? GIVEN_UP : 0);

  const drawn: { short: number; made: Row[][] }[] = [];
  for (let run = 1; run <= RUNS; run++) {
    // The page stays alive between two runs.
    await new Promise((go) => setTimeout(go));
    const roll = dice(run);
    const any = <T>(l: readonly T[]) => l[Math.floor(roll() * l.length)]!;
    const out: number[][] = who.map(() => []);
    const by = pay.map((_, j) => (owner[j]! >= 0 ? owner[j]! : any(able[j]!)));
    by.forEach((w, j) => out[w]!.push(j));
    const lack = who.map((_, w) => short(into[w]!, out[w]!.map((j) => pay[j]!)));
    const swap = (l: readonly number[], away: number, add: number) => {
      const next = l.filter((x) => x !== away);
      if (add < 0) return next;
      const at = next.findIndex((x) => x > add);
      next.splice(at < 0 ? next.length : at, 0, add);
      return next;
    };
    const step = (heat: number) => {
      // Another sender for one payment, or two payments change places.
      const j = Math.floor(roll() * pay.length);
      const i = roll() < 0.4 ? Math.floor(roll() * pay.length) : -1;
      if (fixed[j] || (i >= 0 && fixed[i])) return;
      const a = by[j]!;
      const b = i < 0 ? (owner[j]! >= 0 && roll() < 0.5 ? owner[j]! : any(able[j]!)) : by[i]!;
      if (a === b) return;
      const [nextA, nextB] = [swap(out[a]!, j, i), swap(out[b]!, i, j)];
      const [la, lb] = [short(into[a]!, nextA.map((j) => pay[j]!)), short(into[b]!, nextB.map((j) => pay[j]!))];
      const more = la + lb - lack[a]! - lack[b]! + cost(j, b) - cost(j, a) + (i < 0 ? 0 : cost(i, a) - cost(i, b));
      if (more > 0 && roll() >= Math.exp(-more / heat)) return;
      [out[a], out[b], lack[a], lack[b], by[j]] = [nextA, nextB, la, lb, b];
      if (i >= 0) by[i] = a;
    };
    const [hot, cold] = [800, 0.3];
    for (let k = 0; k < SETTLE; k++) step(hot * (cold / hot) ** (k / SETTLE));
    for (let n = 0; n < EACH; n++) {
      for (let k = 0; k < APART; k++) step(cold);
      drawn.push({ short: lack.reduce((a, b) => a + b, 0), made: out.map((l) => l.map((j) => pay[j]!)) });
    }
  }
  const best = Math.min(...drawn.map((h) => h.short));
  return { ...found, histories: drawn.filter((h) => h.short <= best + FITS).map((h) => h.made) };
}

/** Who could have made all these payments, for somebody who only crosses out what is plain to see, and for each history. */
export function suspects({ people, into, still, sure, histories }: Deal, paid: readonly Paid[]) {
  const asked = [...paid].sort(byTime).map(row);
  // Overcoat pays each refill out of one note, and the chain shows how many a payment spent. So one deposit alone has to be large enough. Whoever joined notes inside the pool is left out as well, for nobody can see that.
  const large = still.map((l) => asked.every((p) => l.some((d) => d.time <= p.time && d.amount + HAIR >= p.amount)));
  const could = (had: Deal["into"], made: (w: number) => readonly Row[]) => people.filter((_, w) => large[w] && short(had[w]!, made(w), asked) < HAIR);
  return { possible: could(still, (w) => sure[w]!), histories: histories.map((h) => could(into, (w) => h[w]!)) };
}

export interface Crowd {
  /** Of the likely ones, those who put money in after you did. Most people pay soon after that, so whoever came in last is suspected first. */
  after: number;
  /** About this many other people. An attacker who takes the trouble works with this one, so the app does too. */
  likely: number;
  /** At most this many, for somebody who only crosses out what is plain to see. */
  most: number;
}
/**
 * `paid`: every payment into the small wallet, the next one included. `me`: the
 * address this account put its money in from; it is not one of the others.
 * `poolShares`: what the pool holds now. `since`: when this account last put
 * money in, if the public record may not show it yet.
 */
export function crowd(d: Deal, { paid, me, poolShares, since = 0 }: { paid: readonly Paid[]; me: string; poolShares: bigint; since?: number }): Crowd {
  if (d.named) return { after: 0, likely: 0, most: 0 };
  const { possible, histories } = suspects(d, paid);
  const mine = (p: readonly string[]) => p.some((w) => same(w, me));
  const last = paid.reduce((a, b) => (b.time >= a.time ? b : a));
  const start = Math.max(since, ...d.people.flatMap((p, w) => (mine(p) ? d.into[w]!.map((r) => r.time) : [])));
  const later = new Set(d.people.filter((_, w) => start > 0 && d.into[w]!.some((r) => r.time > start && r.time <= last.time)));
  const others = (l: Deal["people"]) => l.filter((p) => !mine(p));
  const middle = (l: number[]) => l.sort((a, b) => a - b)[Math.floor(l.length / 2)] ?? 0;
  // Whoever makes the last payment still has that much in the pool, and the pool holds no more than it holds.
  const room = last.shares > 0n ? Math.max(0, Number(poolShares / last.shares) - 1) : 0;
  const most = Math.min(others(possible).length, room);
  const likely = Math.min(most, middle(histories.map((h) => others(h).length)));
  const after = Math.min(likely, middle(histories.map((h) => others(h).filter((p) => later.has(p)).length)));
  return { after, likely, most };
}
