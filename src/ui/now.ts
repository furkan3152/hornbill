import type { Address, Hex } from "viem";
import { FAR, LEAST_IN, LINKED, LOST_AFTER, MOST_IN, REFILLS, type Refill, ago, firstRefill, mostHome } from "../core/config.ts";
import { filled, startOf, stays } from "../core/day.ts";
import type { View } from "../core/keeper.ts";
import { NAME } from "../name.ts";
import { CENT, DUST, SAYS, amount, cents, current, inside, outside, same, short, when } from "./bits.tsx";

const ONE = 10n ** 18n;
const DAY = 86_400;
/** How many stand before somebody at this place on the list of suspects. */
export const before = (place: number) => (place === 2 ? "1 other" : `${place - 1} others`);
/** Where 0xbow answers whoever has a question about a deposit, as its own pages say. */
const WRITE = "support@0xbow.io";
const date = (at: number) => new Date(at * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long" });

/** What a button does. */
export type Act = "pay" | "anyway" | "retry" | "instead" | "pass" | "remind" | "small" | "fill" | "again" | "on" | "see" | "out" | "back" | "refused";
/** Money that is somewhere else, and what can be done about it. */
export interface Aside {
  text: string;
  sum?: bigint;
  act?: Act;
  tx?: Hex;
}
/** What the refill screen says, and what comes next. */
export interface Now {
  title: string;
  text?: string;
  /** The transaction that it is about. */
  tx?: Hex;
  /** The next step: the one button. None while there is nothing to do but wait. */
  next?: Act;
  /** Possible, but not what the page advises. */
  plain?: boolean;
  also: Act[];
  asides: Aside[];
}
export interface Moment {
  size: Refill;
  now: number;
  play?: boolean;
  /** On the test network. */
  test?: boolean;
  /** The payment that has just come in. `home`: it was no refill. */
  came?: { usdt: number; home?: boolean; /** Its place on the list of suspects, when it was paid against the warning. */ easy?: number } | null;
  skipping?: boolean;
  /** Until the page knows how a refill ended. */
  paying?: boolean;
  /** Everything has just been taken out of the pool here, so it goes home next and not in again. */
  taken?: boolean;
}

/** The payment that everything else has to wait for. One that was begun and never handed over is none: whoever closed the page then starts anew. */
export const underWay = (v: View) => (v.open?.outputs ? v.open : null);
/** Such a one, when it was for an older small wallet. The next payment spends the same note, so it takes the place of this one. */
export const passedOver = (v: View) => {
  const [open, at] = [underWay(v), current(v)];
  return open && !open.home && at && !same(open.to, at) ? open : null;
};
/** Whether 0xbow has refused the deposit that such a one comes from. */
const stuck = (v: View) => !!v.pool?.refused.some((n) => same(n.commitment, underWay(v)?.input ?? ""));
/** The one that this page is about until it shows up, or is tried again as it was. */
export const awaited = (v: View) => (passedOver(v) ? null : underWay(v));

/** Nothing of theirs has been in yet, so the page is the one for paying in. Money that 0xbow has refused once is no reason to begin anew, nor is some that has only come halfway out. */
export const toFill = (v: View) => v.sealed !== false && !inside(v).length && !v.sent && v.payments?.length === 0 && outside(v) - v.loose!.usdt <= CENT && !(v.pool?.denied && v.loose!.usdt >= BigInt(LEAST_IN) * ONE);

/** Whether the pool has paid such a sum to another address than this one. Equal sums can tie the two together. */
export const gaveElsewhere = (v: View, usdt: number, at: Address | null = current(v) ?? null) => (v.payments ?? []).some((p) => !(at && p.to && same(p.to, at)) && p.usdt > BigInt(usdt) * ONE - CENT && p.usdt < BigInt(usdt) * ONE + CENT);
/** The sum that is chosen before anybody has chosen one: the usual one, or else one that no other address got. */
export function firstSize(v: View, at?: Address | null): Refill {
  const [notes, rate] = [v.pool ? [...v.pool.ready, ...v.pool.waiting] : [], v.rate ?? ONE];
  const fresh = REFILLS.filter((r) => r <= mostHome(notes, rate) && !gaveElsewhere(v, r, at));
  const usual = fresh.filter((r) => r <= 20);
  // One that hides already comes before a larger one that does not.
  return usual.filter((r) => (v.counts?.[r]?.place ?? 0) >= FAR).at(-1) ?? usual.at(-1) ?? fresh[0] ?? firstRefill(notes, rate);
}

/** Everything the refill screen goes by. */
export function read(v: View, { size, now, skipping = false, paying = false }: Moment) {
  const c = v.counts?.[size];
  const { ready, waiting } = v.pool!;
  const rate = v.rate ?? ONE;
  /** What one refill can bring at the most, in whole USDT. */
  const reach = mostHome(ready, rate);
  /** Too close to the top of the list of suspects. */
  const high = !!c && c.place < FAR;
  /** The next smaller refill that would hide, or that there is money for. */
  const smaller = REFILLS.filter((r) => r < size && r <= reach && (size > reach || (v.counts?.[r].place ?? 0) >= FAR)).at(-1);
  const at = current(v);
  /** The day drawn for this small wallet. */
  const { day = 0 } = v.small.at(-1)!;
  const paid = (v.payments ?? []).some((p) => at && p.to && same(p.to, at));
  /** There is an older small wallet to pay from. */
  const meanwhile = !paid && filled(v.payments, v.small, now);
  /** It has not come yet. It counts for the first refill of a small wallet: whoever comes in later could not have sent that one, so waiting helps the others no more. */
  const early = !paid && day > now;
  const going = v.job?.what === "refill" || paying;
  const busy = !!v.job || skipping || paying;
  /** Nothing to refill from, and nothing on its way there. */
  const empty = !inside(v).length && !v.sent;
  /** From when on a day can be drawn for this refill. Null when nobody can say. */
  const from = !c || size > reach || (high && smaller) ? null : startOf(c.enough, now);
  /** The day may have been drawn for a smaller refill. Then it is too early for this one, and it stays. */
  const draw = from !== null && !paid && !busy && (early ? from < day && !stays(day, from, now, !meanwhile) : high || !day);
  return {
    c, reach, high, smaller, day, paid, meanwhile, early, going, busy, empty, from, draw,
    /** All refills of one small wallet belong together, and people who come in now no longer hide this one. */
    spent: high && paid && size <= reach,
    /** The day is one that may be named. */
    named: early && from !== null && from < day,
    /** What is in the pool and not refused, in USDT. */
    worth: usdtOf([...ready, ...waiting], rate),
    /** How many days to skip in the practice run. */
    days: early ? Math.ceil((day - now) / DAY) : 7,
    /** Whether the refill can be paid, after a warning when it is `high` or `early`. Never before a day was drawn. */
    payable: !busy && !!c && size <= reach && !draw && (paid || high || !!day),
  };
}
const usdtOf = (notes: readonly { shares: bigint }[], rate: bigint) => (notes.reduce((s, n) => s + n.shares, 0n) * rate) / ONE;

/**
 * One title, one step. Money that can be paid out always comes first. What lies
 * somewhere else gets a line of its own, and the whole page only when there is
 * nothing to refill from.
 */
export function sayNow(v: View, m: Moment): Now {
  const { size, now, came, skipping, play } = m;
  const { c, reach, high, smaller, day, paid, meanwhile, early, going, empty, spent, from, draw, named, days } = read(v, m);
  const { ready, waiting, refused } = v.pool!;
  const rate = v.rate ?? ONE;
  const loose = v.loose!.usdt;
  const say = (title: string, text?: string, next?: Act, also: Act[] = [], plain = false): Now => ({ title, text, next, plain, also: [...also, ...(paid || (came && !came.home) ? (["see"] as const) : []), "out" as const].filter((a) => a !== next), asides: [] });

  if (skipping) return say("Days go by");
  if (going) return say("On its way", v.job ? `${SAYS[v.job.step]}…` : "");
  if (came?.home) return say(`${came.usdt} USDT are out`, "They have arrived at the address you gave.", "on");
  if (came) {
    const last = v.payments?.at(-1);
    // What left the pool for it, less what arrived, to the nearest cent.
    const mine = !!last?.to && same(last.to, current(v) ?? "");
    // Another page of this browser may have taken a new one meanwhile.
    const older = !mine && v.small.find((w) => last?.to && same(w.at, last.to));
    const fee = mine ? (last.shares * rate) / ONE - last.usdt + CENT / 2n : 0n;
    return say(`${came.usdt} USDT arrived`, `${came.easy ? `Whoever looks one step back finds the pool. But whoever looks closely gets to you ${came.easy === 1 ? "at once: nobody else" : `soon: only ${before(came.easy)}`} would be suspected before you.` : "Whoever looks one step back now finds the pool, not your savings."}${fee >= CENT ? ` The fee was ${cents(fee)} USDT.` : ""}${older ? ` It went to your older small wallet ${short(older.at)}.` : ""}`, "see", [play ? "pass" : "on"]);
  }
  if (v.trouble?.endsWith(LINKED)) return say("Tied to your other wallets", undefined, "small");
  // Until this deposit is out, nobody knows whether the payment can still go through, so no other can begin.
  if (stuck(v)) return { ...say("0xbow refused this deposit", "Your last payment came from it, and has not shown up. Take the money out in public first.", "refused"), tx: underWay(v)!.txHash };
  const open = awaited(v);
  // Both spend the same note, so the second try cannot pay twice.
  if (open?.failed) return { ...say("The payment failed", `BNB Chain turned it down, so nothing was paid. Your money is still in the pool. ${open.home ? "Try it again later: it can go through only once." : "Try it again later, or take a new small wallet instead: only one of the two can go through."}`, open.home ? "out" : "retry", open.home ? [] : ["small"], true), tx: open.txHash };
  if (open) return { ...say("Still on its way", `${NAME} keeps looking for your last payment. If it does not come, try the same one again: only one of the two can go through.`, open.home ? "out" : "retry", [], true), tx: open.txHash };

  /** Money that no refill can take: a line, or the whole page. */
  const parts: { aside: Aside; page: () => Now }[] = [];
  /** It may be other money than what was refused, so it can go in all the same. */
  let again = false;
  const part = (aside: Aside, page: () => Now) => void parts.push({ aside, page });
  const gone = passedOver(v);
  if (gone) part({ text: `Your last payment ${gone.failed ? "failed" : "has not shown up"}. The next one takes its place, so only one of the two goes through`, tx: gone.txHash }, () => ({ ...say("Still on its way", `${NAME} keeps looking for your last payment.`, "out", [], true), tx: gone.txHash }));
  if (v.step) {
    const tx = v.step.hash;
    part({ text: "Your last step is not confirmed yet", tx }, () => ({ ...say("Still on its way", "BNB Chain has not confirmed your last step yet."), tx }));
  }
  if (v.sent) {
    const lost = ago(v.sent.at, now) >= LOST_AFTER;
    const tx = v.sent.hash;
    part(lost ? { text: "A deposit has not arrived", act: "again", tx } : { text: "A deposit is on its way", tx }, () => ({ ...(lost ? say("Still on its way", "BNB Chain does not show your deposit after ten minutes. You can send it again: only one of the two can go in.", "again") : say("Still on its way", "BNB Chain has not confirmed your deposit yet.")), tx }));
  }
  const left = outside(v) - loose;
  if (left > CENT) part({ text: "Not finished", sum: left, act: "back" }, () => say("One step is left", `${cents(left)} USDT are out of the pool, but not turned back into USDT yet.`, "back"));
  if (refused.length) part({ text: "Refused by 0xbow", sum: usdtOf(refused, rate), act: "refused" }, () => say("0xbow refused this deposit", "You can take the money out in public.", "refused"));
  /** Waiting alone does not bring these in. */
  const asked = waiting.filter((n) => n.asks);
  const checked = waiting.filter((n) => !n.asks);
  /** 0xbow promises an answer within 7 days. */
  const late = !play && !v.doubt && checked.some((n) => now - n.time > 7 * DAY);
  const checks = say(m.test ? "Waiting for approval" : "0xbow checks your money", late ? `It promises an answer within 7 days, and that has passed. Write to ${WRITE}, or take the money out in public.` : play ? "A few seconds here. In real life often under an hour, at most 7 days." : m.test ? "Here every deposit is approved within a minute. With real money 0xbow checks it first: often under an hour, at most 7 days." : "Often under an hour, at most 7 days. You can close this page meanwhile.", late ? "refused" : undefined, smaller ? ["instead"] : [], late);
  /** The money that is ready is too little for this refill, and more of it is waiting. */
  const soon = checked.length > 0 && size > reach;
  if (checked.length && !(soon && reach >= REFILLS[0])) part({ text: `${m.test ? "Waiting for approval" : "0xbow still checks"}${late ? ", longer than it promises" : ""}`, sum: usdtOf(checked, rate) }, () => checks);
  if (asked.length) part({ text: `0xbow wants to know more, so write to ${WRITE}`, sum: usdtOf(asked, rate) }, () => say("0xbow wants to know more", `It has not approved your money, and asks where it comes from. Write to ${WRITE}, or take the money out in public.`, "refused"));
  /** For more money, next to what is in already. */
  const room = BigInt(MOST_IN - LEAST_IN) * ONE >= usdtOf(inside(v), rate);
  const home = say("Out of the pool", `${cents(loose)} USDT lie in your refill wallet. One step is left: send them home.`, "back", loose >= BigInt(LEAST_IN) * ONE && v.sealed !== false ? ["fill"] : []);
  // As long as a deposit or another step is on its way, its money may still be seen where it was.
  if (loose >= BigInt(LEAST_IN) * ONE && !v.sent && !(v.step && ago(v.step.at, now) < LOST_AFTER)) {
    // Interest and fees change it a little on its way out.
    const about = (shares: bigint) => ((d) => loose > d - d / 100n && loose < d + d / 100n)((shares * rate) / ONE);
    let all = 0n;
    /** One of them has come out, or the last few together. It may be other money of the same size all the same. */
    const denied = (v.pool!.denied ?? []).some((d) => about(d) || about((all += d)));
    again = denied && room && v.sealed !== false;
    if (denied) part({ text: "Refused before", sum: loose, act: "back" }, () => say("0xbow may refuse this money", `${cents(loose)} USDT lie in your refill wallet, as much as 0xbow has refused before. If it is the same money, it may refuse it again.`, "back", again ? ["fill"] : []));
    else if (m.taken && empty) part({ text: "Out of the pool", sum: loose, act: "back" }, () => home);
    else part(v.sealed === false ? { text: "Cannot go in here", sum: loose, act: "back" } : room ? { text: "Not in the pool yet", sum: loose, act: "fill" } : { text: "Over the limit", sum: loose, act: "back" }, () =>
      v.sealed === false ? say(NOT_HERE, FOREIGN, "back") : say("Not in the pool yet", `${cents(loose)} USDT lie in your refill wallet.`, room ? "fill" : "back", room ? ["back"] : []));
  }
  else if (loose > CENT && inside(v).length && !v.sent && !v.step) part({ text: "Left in your refill wallet", sum: loose, act: "back" }, () => say("Too little for another refill", "The rest is still yours.", "back"));
  const asides = parts.map((p) => p.aside);

  if (reach < REFILLS[0]) {
    if (parts[0]) return { ...parts[0].page(), asides: asides.slice(1) };
    if (m.taken && empty && loose > CENT) return home;
    if (empty && loose > CENT) return say("Not in the pool yet", `${cents(loose)} USDT lie in your refill wallet. Less than ${LEAST_IN} cannot go in.`, v.sealed === false ? "back" : "fill", ["back"]);
    if (empty && v.unread) return say("Your money could not be counted", `The pool's public list does not fit your payments, or cannot be read. ${NAME} looks again by itself. If this stays, take your money out in public: that way asks BNB Chain itself.`, "out");
    if (empty) return v.sealed === false ? say(NOT_HERE, FOREIGN, "out") : say("Your refill wallet is empty", v.loose!.bnb > DUST ? `Nothing of yours is in the pool now. ${amount(v.loose!.bnb, 5)} BNB for fees are still here.` : "Nothing of yours is in the pool now.", "fill", v.loose!.bnb > DUST ? ["back"] : []);
    return say("Too little for another refill", "The rest is still yours.", v.sealed === false ? "out" : "fill");
  }
  const refill = (): Now => {
    const anyway: Act[] = play ? [] : ["anyway"];
    const pass: Act[] = play ? ["pass"] : [];
    const wait = !play ? `Come back on ${date(day)}` : days === 1 ? "Come back tomorrow" : `Come back in ${days} days`;
    if (soon) return checks;
    if (size > reach) return say("Not enough for this one", mostHome([{ shares: ready.reduce((s, n) => s + n.shares, 0n) }], rate) >= size
      ? `None of your deposits is enough for ${size} USDT and the fee, and one payment never takes from two of them, or everyone would see that they are one person’s.`
      : `Too little is left for ${size} USDT. The fee comes on top, and 1 to 2 USDT of each deposit stay behind.`, "instead");
    if (!c || draw) return say("Your next refill", v.unread ? `Your earlier payments could not be read, so nobody can count. ${NAME} tries again by itself.` : undefined, "pay");
    if (spent) return say("Time for a new small wallet", "All refills of one small wallet belong together. So let a new one get ready while you still pay from this one.", "small", [...anyway, ...pass]);
    if (high && smaller) return say("Too easy to pick out", `A refill of ${smaller} USDT hides better.`, "instead", [...anyway, ...pass]);
    if (named || (early && !high)) return say(wait, `${high ? "By then more people may have paid in." : meanwhile ? "Pay from your old small wallet meanwhile." : "There are enough others, but wait all the same."} The day is picked at random, so it is harder to guess.${play ? " Here you can skip the wait." : m.test ? " With test money you need not wait." : ""}`, play ? "pass" : m.test ? "anyway" : "remind", anyway);
    /** It leads to the address. Money that lies there already has a line of its own. */
    const more: Act[] = from === null && room && v.sealed !== false && !play ? ["fill"] : [];
    if (high) return say(from === null ? "Too easy to pick out" : "Too early", from === null ? `Waiting alone may not change that: few people come in and stay.${more.length ? " More money in the pool helps." : ""}` : `As people come in at the moment, it may be time ${when(c.enough!)}.`, play ? "pass" : "anyway", parts.some((p) => p.aside.act === "fill") ? [] : more, !play);
    return say("Good to go", play && !paid ? "They are real wallets in the pool, counted as if you had paid in days ago." : c.lasts > 1 ? `This small wallet is good for about ${c.lasts}${paid ? " more" : ""} refills of ${size}, one a week. Then take a new one.` : "In a week this small wallet may no longer hide you. So take what you need for some weeks, then a new one.", "pay", paid ? pass : []);
  };
  const page = refill();
  return { ...page, also: again && page.next !== "fill" && !page.also.includes("fill") ? ["fill", ...page.also] : page.also, asides };
}
const NOT_HERE = "Do not pay in here again";
const FOREIGN = "The payments of this refill wallet are not sealed: another app, or an early version of this one, opened it first. What is inside can still pay. For new money, make a new refill wallet.";
