/**
 * Tells the user how easy it would be to guess that a move out of the pool was
 * theirs, from the same public data an observer has. Fixed rules, no scores.
 * Every number is an upper bound: it counts wallets whose money may be long gone.
 * A check that cannot be read says so; it never passes by default.
 */
export type Verdict = "good" | "weak" | "unknown";

export interface PublicDeposit {
  from: string;
  asset: string;
  shares: bigint;
  time: number;
  /** The note this deposit made. A note of yours that no deposit made is change from a purchase. */
  commitment?: string;
  /** Taken back in public, so it paid for nothing. */
  takenBack?: boolean;
}

/** One purchase, in pool shares, and when it was made. */
export interface Buy {
  time: number;
  shares: bigint;
  /** How many deposits it spent at once, which everyone can see. Missing: not known. */
  parts?: number;
}

export interface Check {
  id: "crowd" | "gap" | "amount";
  verdict: Verdict;
  text: string;
}

export const ENOUGH_OTHERS = 10;
export const ENOUGH_SINCE = 3;
/** Older deposits have mostly left the pool, so they do not make a crowd. */
const RECENT = 30 * 86_400;
/** A deposit up to this many times the purchase counts as similar in size. */
const SIMILAR = 4n;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const people = (l: { from: string }[]) => new Set(l.map((d) => d.from.toLowerCase()));
/** Deposits that could still have paid for something. */
const standing = (deposits: PublicDeposit[], asset: string) => deposits.filter((d) => !d.takenBack && same(d.asset, asset));

const sum = (l: bigint[]) => l.reduce((s, x) => s + x, 0n);

/** How many other wallets put in exactly this many shares and did not take them back. */
export function sameAmount(deposits: PublicDeposit[], me: string, asset: string, shares: bigint) {
  return people(standing(deposits, asset).filter((d) => d.shares === shares && !same(d.from, me))).size;
}

/**
 * Other wallets that could have paid for all these buys. Buys into one nest are
 * linked by its address, so a wallet has to have put in enough before each one,
 * and one that spent two deposits needs two that cover it together.
 */
export function linkedWallets(deposits: PublicDeposit[], me: string, asset: string, buys: readonly Buy[]): Set<string> {
  const by = new Map<string, PublicDeposit[]>();
  for (const d of standing(deposits, asset)) {
    const who = d.from.toLowerCase();
    if (!same(who, me)) by.set(who, [...(by.get(who) ?? []), d]);
  }
  const order = [...buys].sort((a, b) => a.time - b.time);
  const able = [...by].filter(([, theirs]) => {
    let spent = 0n;
    return order.every((b) => {
      const until = theirs.filter((d) => d.time <= b.time).map((d) => d.shares);
      const largest = until.sort((x, y) => (x < y ? 1 : -1)).slice(0, b.parts);
      return (spent += b.shares) <= sum(until) && largest.length >= (b.parts ?? 0) && sum(largest) >= b.shares;
    });
  });
  return new Set(able.map(([who]) => who));
}
export const linkedCrowd = (...a: Parameters<typeof linkedWallets>) => linkedWallets(...a).size;

/** Everything one purchase could have been paid with: each deposit, or each two of one wallet. */
function payments(l: PublicDeposit[], parts: number) {
  const single = l.map((d) => ({ from: d.from, time: d.time, shares: d.shares, of: [d.shares] }));
  if (parts < 2) return single;
  return single.flatMap((a, i) => single.slice(i + 1).filter((b) => same(a.from, b.from)).map((b) => ({ from: a.from, time: Math.max(a.time, b.time), shares: a.shares + b.shares, of: [a.shares, b.shares] })));
}

export interface Move {
  /** Null when the public record could not be read. */
  deposits: PublicDeposit[] | null;
  me: string;
  asset: string;
  shares: bigint;
  /** The fixed amounts Hornbill offers. */
  usual: readonly bigint[];
  /** What the pool holds now, in shares: `balanceOf(poolVault)` of the asset. Null when unread. */
  poolShares: bigint | null;
  /** How many deposits this purchase spends: 1 or 2. */
  parts: number;
  /** Every purchase already made into the same nest. Null when they could not be read. */
  earlier: readonly Buy[] | null;
  /** Seconds. */
  now: number;
}

export function moveChecks({ deposits, me, asset, shares, usual, parts, poolShares, earlier, now }: Move): Check[] {
  if (!deposits || poolShares === null || shares <= 0n)
    return (["crowd", "gap", "amount"] as const).map((id) => ({ id, verdict: "unknown", text: "The pool's public record could not be read, so this was not checked." }));
  const pool = standing(deposits, asset);
  const mine = pool.filter((d) => same(d.from, me));
  const others = payments(pool.filter((d) => !same(d.from, me)), parts);
  /** Notes this large that the pool can still hold besides yours. */
  const room = Math.max(0, Number(poolShares / shares) - 1);
  const most = (l: Iterable<string>) => Math.min(room, [...l].length);
  const wallets = (n: number) => (n === 0 ? "No other wallet" : n === 1 ? "At most 1 other wallet" : `At most ${n} other wallets`);
  const lower = (s: string) => s[0]!.toLowerCase() + s.slice(1);

  const linked = linkedWallets(deposits, me, asset, [...(earlier ?? []), { time: now, shares, parts }]);
  const recent = people(others.filter((d) => linked.has(d.from.toLowerCase()) && d.time > now - RECENT && d.time <= now && d.shares >= shares && d.shares <= shares * SIMILAR));
  const crowd = most(linked);
  const fresh = most(recent);

  const since = most(people(others.filter((d) => d.shares >= shares && d.time > Math.max(...mine.map((m) => m.time)))));

  const total = shares + sum((earlier ?? []).map((b) => b.shares));
  const copiesMine = [...mine, ...payments(mine, parts)].some((d) => d.shares === shares || d.shares === total);
  const lately = others.filter((d) => d.time > now - RECENT && d.time <= now);
  const twins = most(people(lately.filter((d) => d.shares === shares)));
  /** Everyone else who could be a Hornbill user, going by the amount. */
  const flock = most(people(lately.filter((d) => d.shares >= shares && d.of.every((s) => usual.includes(s)))));

  return [
    earlier === null
      ? { id: "crowd", verdict: "unknown", text: "Your earlier buys into this vault could not be read, so this was not checked." }
      : {
          id: "crowd",
          verdict: fresh >= ENOUGH_OTHERS ? "good" : "weak",
          text: `${parts > 1 ? "This spends two deposits. " : ""}${wallets(crowd)} could have paid for ${earlier.length > 0 ? "all your buys into this vault" : "this"}.${crowd > 0 ? ` ${fresh > 0 ? `At most ${fresh}` : "None"} of them put in a similar amount in the last 30 days.` : ""}`,
        },
    mine.length === 0
      ? { id: "gap", verdict: "unknown", text: "Your deposit is not in the public record yet." }
      : {
          id: "gap",
          verdict: since >= ENOUGH_SINCE ? "good" : "weak",
          text: `${wallets(since)} put in this much or more after you.${since >= ENOUGH_SINCE ? "" : " Waiting makes the timing harder to match."}`,
        },
    mine.length === 0
      ? { id: "amount", verdict: "unknown", text: "Your deposit is not in the public record yet, so the amounts cannot be compared." }
      : copiesMine && twins < ENOUGH_SINCE
        ? { id: "amount", verdict: "weak", text: "This matches what you put in, and few others used this amount lately. A smaller part is harder to match." }
        : flock < ENOUGH_SINCE
          ? { id: "amount", verdict: "weak", text: `${wallets(flock)} lately put in one of Hornbill's amounts this large. Someone who knows Hornbill would look at you first.` }
          : earlier === null
            ? { id: "amount", verdict: "unknown", text: "Your earlier buys into this vault could not be read, so the amounts cannot be compared." }
            : { id: "amount", verdict: "good", text: copiesMine ? `${wallets(twins)} put in this exact amount in the last 30 days.` : `This is not what you put in, and ${lower(wallets(flock))} lately used one of Hornbill's amounts this large.` },
  ];
}
