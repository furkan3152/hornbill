/**
 * Tells the user how easy it would be to guess that a move out of the pool was
 * theirs, from the same public data an observer has. Fixed rules, no scores.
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
}

export interface Check {
  id: "crowd" | "gap" | "amount";
  verdict: Verdict;
  text: string;
}

/** How many other wallets put in exactly this many shares. */
export function sameAmount(deposits: PublicDeposit[], me: string, asset: string, shares: bigint) {
  return new Set(deposits.filter((d) => d.shares === shares && d.asset.toLowerCase() === asset.toLowerCase() && d.from.toLowerCase() !== me.toLowerCase()).map((d) => d.from.toLowerCase())).size;
}

export const ENOUGH_OTHERS = 10;
export const ENOUGH_SINCE = 3;

export function moveChecks(o: { deposits: PublicDeposit[] | null; me: string; asset: string; shares: bigint; usual: readonly bigint[] }): Check[] {
  if (!o.deposits)
    return (["crowd", "gap", "amount"] as const).map((id) => ({ id, verdict: "unknown", text: "The pool's public index did not answer, so this could not be checked." }));
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const pool = o.deposits.filter((d) => same(d.asset, o.asset));
  const mine = pool.filter((d) => same(d.from, o.me));
  const others = pool.filter((d) => !same(d.from, o.me));
  const people = (l: PublicDeposit[]) => new Set(l.map((d) => d.from.toLowerCase())).size;

  const crowd = people(others.filter((d) => d.shares >= o.shares));
  const last = Math.max(...mine.map((d) => d.time));
  const since = people(others.filter((d) => d.time > last));
  const copiesMine = mine.some((d) => d.shares === o.shares);
  /** Everyone else who could be a Hornbill user, going by the amount. */
  const flock = people(others.filter((d) => d.shares >= o.shares && o.usual.includes(d.shares)));
  const twins = people(others.filter((d) => d.shares === o.shares));
  const wallets = (n: number) => (n === 1 ? "1 other wallet" : `${n} other wallets`);
  return [
    {
      id: "crowd",
      verdict: crowd >= ENOUGH_OTHERS ? "good" : "weak",
      text: `${wallets(crowd)} put in at least this much. At best, a watcher has to choose between you and them.`,
    },
    mine.length === 0
      ? { id: "gap", verdict: "unknown", text: "Your deposit is not in the public index yet." }
      : {
          id: "gap",
          verdict: since >= ENOUGH_SINCE ? "good" : "weak",
          text: since >= ENOUGH_SINCE ? `${wallets(since)} deposited after you.` : `Only ${wallets(since)} deposited after you. Waiting makes the timing harder to match.`,
        },
    mine.length === 0
      ? { id: "amount", verdict: "unknown", text: "Without your deposit in the index, the amounts cannot be compared." }
      : copiesMine && twins < ENOUGH_SINCE
      ? { id: "amount", verdict: "weak", text: "This is exactly what you put in, and few others used this amount. Moving a smaller part is harder to match." }
      : flock < ENOUGH_SINCE
      ? { id: "amount", verdict: "weak", text: `Only ${wallets(flock)} put in one of Hornbill's fixed amounts of this size. A watcher who knows Hornbill would look at you first.` }
      : { id: "amount", verdict: "good", text: copiesMine ? `${wallets(twins)} put in this exact amount too.` : "This amount differs from what you put in." },
  ];
}
