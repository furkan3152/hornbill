/** The plan engine: fixed rules, no keys, no network. It says what is due; it never buys. */
import { gcm } from "@noble/ciphers/aes.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { type Address, type Hex, bytesToHex, formatEther, hexToBytes, isAddress, parseEther } from "viem";
import { ASSET_IDS, type AssetId } from "./config.ts";
import { tbillMarket, untilWords } from "./market.ts";
import type { Prices } from "./prices.ts";
import type { Attempt } from "./spend.ts";

export type Shape = "careful" | "balanced" | "aggressive";
export type Every = "day" | "week" | "month";

/** Parts per hundred. Fixed in code, so no text or server can name another token. */
export const SHAPES: Record<Shape, Partial<Record<AssetId, number>>> = {
  careful: { sgov: 100 },
  balanced: { sgov: 60, xaut: 20, btcb: 20 },
  aggressive: { btcb: 60, wbnb: 20, sgov: 20 },
};
export const PLAN_SIZES = [50, 100, 250] as const;
export const MIN_BUYS = 2;
export const MAX_BUYS = 12;
const HOUR = 3600;
const DAY = 24 * HOUR;
/** Shortest and longest pause between two buys, in seconds. */
export const GAPS: Record<Every, readonly [number, number]> = { day: [20 * HOUR, 32 * HOUR], week: [5 * DAY, 9 * DAY], month: [24 * DAY, 36 * DAY] };
export const DIP_PAUSE = 30 * DAY;
export const DIP_PERCENT = 10;
export const MAX_FAILS = 3;

export interface PlanSpec {
  shape: Shape;
  /** Pool shares per buy. */
  size: (typeof PLAN_SIZES)[number];
  every: Every;
  buys: number;
  dip: boolean;
}
export interface Run {
  asset: AssetId;
  at: number;
  state: "sent" | "done" | "void";
  /** What was handed over. A second try spends the same notes, so only one of the two can ever succeed. */
  attempt: Attempt;
}
export interface Plan {
  v: 1;
  /** When it was made. Tells one plan from another. */
  made: number;
  spec: PlanSpec;
  nest: Address;
  /** Not before this time (seconds). */
  next: number;
  runs: Run[];
  fails: number;
  lastDip: number;
  paused: boolean;
  ended: boolean;
}

/** The only way a spec comes into being, whoever proposes it. */
export function parseSpec(x: unknown): PlanSpec {
  const o = (x ?? {}) as Record<string, unknown>;
  const ok =
    Object.keys(o).sort().join() === "buys,dip,every,shape,size" &&
    typeof o.shape === "string" && Object.hasOwn(SHAPES, o.shape) &&
    typeof o.every === "string" && Object.hasOwn(GAPS, o.every) &&
    (PLAN_SIZES as readonly unknown[]).includes(o.size) &&
    Number.isInteger(o.buys) && (o.buys as number) >= MIN_BUYS && (o.buys as number) <= MAX_BUYS &&
    typeof o.dip === "boolean" && !(o.dip && o.shape === "careful");
  if (!ok) throw new Error("That plan is outside Hornbill's limits.");
  return { shape: o.shape as Shape, size: o.size as PlanSpec["size"], every: o.every as Every, buys: o.buys as number, dip: o.dip as boolean };
}

/** What one buy leaves of the notes, or null when it cannot be paid: one note that covers it, else the two largest. */
function pay(notes: readonly bigint[], cost: bigint): bigint[] | null {
  const left = [...notes].sort((a, b) => (a < b ? -1 : 1));
  const one = left.findIndex((n) => n >= cost);
  const used = one >= 0 ? left.splice(one, 1) : left.splice(-2);
  const change = used.reduce((s, n) => s + n, 0n) - cost;
  return change < 0n ? null : change > 0n ? [...left, change] : left;
}

/** How many buys the cleared notes can pay. One more always stays behind, so the nest never adds up to what went in. */
export function mostBuys(notes: readonly bigint[], size: PlanSpec["size"]): number {
  let left: readonly bigint[] | null = notes;
  let n = -1;
  while (n < MAX_BUYS && (left = pay(left, parseEther(String(size))))) n++;
  return Math.max(0, n);
}

/** `notes` are the cleared ones, in pool shares scaled by 1e18. */
export function newPlan(spec: PlanSpec, nest: Address, notes: readonly bigint[], now: number, last?: Plan | null): Plan {
  const s = parseSpec(spec);
  if (s.buys > mostBuys(notes, s.size)) throw new Error("The cleared money in the pool does not cover this plan. One buy's worth always stays there.");
  // Later than the plan it replaces, even when that one was made while the clock was ahead.
  return { v: 1, made: Math.max(now, last ? last.made + 1 : 0), spec: s, nest, next: now, runs: [], fails: 0, lastDip: now - DIP_PAUSE, paused: false, ended: false };
}

const live = (p: Plan) => p.runs.filter((r) => r.state !== "void");
const openRun = (p: Plan) => p.runs.find((r) => r.state === "sent");

/** The asset furthest behind its share after these buys. */
function furthestBehind(shape: Shape, bought: readonly AssetId[]): AssetId {
  const w = SHAPES[shape];
  const behind = (a: AssetId) => w[a]! * (bought.length + 1) - 100 * bought.filter((b) => b === a).length;
  return (Object.keys(w) as AssetId[]).reduce((a, b) => (behind(b) > behind(a) ? b : a));
}
export const nextAsset = (p: Plan): AssetId => furthestBehind(p.spec.shape, live(p).map((r) => r.asset));

export interface Facts {
  now: number;
  /** The cleared notes, in pool shares scaled by 1e18. */
  notes: readonly bigint[];
  /** Null when unread or stale: then nothing counts as a dip. */
  prices: Prices | null;
  median30: Partial<Record<AssetId, bigint | null>>;
}
export type Due =
  | { kind: "done" }
  | { kind: "ended" }
  | { kind: "paused"; why: "you" | "fails" }
  | { kind: "check"; run: Run }
  | { kind: "short" }
  /** The next flight buys T-bills, and their market is shut. `opens` in seconds. */
  | { kind: "closed"; opens: number | null }
  | { kind: "wait"; until: number }
  /** `fall`: percent below the 30-day middle price when a dip brought this buy forward, else 0. */
  | { kind: "ready"; asset: AssetId; shares: PlanSpec["size"]; fall: number };

function fallOf(asset: AssetId, f: Facts): number {
  const price = f.prices?.asset[asset];
  const median = f.median30[asset];
  if (asset === "sgov" || !price || !median || price <= 0n || price >= median) return 0;
  return Number(((median - price) * 100n) / median);
}

/** At most one buy is ever due. Missed time moves the plan; it never piles up. */
export function due(p: Plan, f: Facts): Due {
  const run = openRun(p);
  if (run) return { kind: "check", run };
  if (live(p).length >= p.spec.buys) return { kind: "done" };
  if (p.ended) return { kind: "ended" };
  if (p.fails >= MAX_FAILS) return { kind: "paused", why: "fails" };
  if (p.paused) return { kind: "paused", why: "you" };
  if (mostBuys(f.notes, p.spec.size) < 1) return { kind: "short" };
  const asset = nextAsset(p);
  if (f.now >= p.next) {
    const market = tbillMarket(f.now);
    if (asset === "sgov" && !market.open) return { kind: "closed", opens: market.opens };
    return { kind: "ready", asset, shares: p.spec.size, fall: 0 };
  }
  const last = Math.max(Math.min(p.made, f.now), ...live(p).map((r) => r.at));
  const fall = p.spec.dip ? fallOf(asset, f) : 0;
  const rested = f.now - last >= Math.max(GAPS.day[0], GAPS[p.spec.every][0] / 2) && f.now - p.lastDip >= DIP_PAUSE;
  if (fall >= DIP_PERCENT && rested) return { kind: "ready", asset, shares: p.spec.size, fall };
  return { kind: "wait", until: p.next };
}

/** `random` is in [0, 1). */
export function nextTime(every: Every, from: number, random: number): number {
  if (!(random >= 0 && random < 1)) throw new Error("The next flight could not be timed.");
  const [least, most] = GAPS[every];
  return Math.round(from + least + random * (most - least));
}

const listed = (l: readonly Hex[]) => l.map((c) => BigInt(c)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join();
/** Two spends of the same notes exclude each other. */
export const sameNotes = (a: readonly Hex[], b: readonly Hex[]) => listed(a) === listed(b);

/**
 * Save the result before anything is sent. While a buy is open, only another try
 * with the same notes is allowed: the pool accepts at most one of them.
 */
export function begin(p: Plan, d: Due, attempt: Attempt, now: number): Plan {
  const open = openRun(p);
  const asset = open ? open.asset : d.kind === "ready" ? d.asset : null;
  if (!asset) throw new Error("No flight is due.");
  if (open && !sameNotes(open.attempt.inputs, attempt.inputs)) throw new Error("The last flight is still open. Nothing else leaves until it lands.");
  if (!open && (live(p).length >= p.spec.buys || p.ended || asset !== nextAsset(p))) throw new Error("This flight is not part of the plan.");
  // The page may have been open since before the last flight.
  const early = d.kind === "ready" && d.fall >= DIP_PERCENT && p.spec.dip && now - p.lastDip >= DIP_PAUSE;
  if (!open && now < p.next && !early) throw new Error("No flight is due.");
  if (!parseAttempt(attempt) || attempt.kind !== "buy" || attempt.asset !== asset || attempt.to.toLowerCase() !== p.nest.toLowerCase() || BigInt(attempt.shares) !== parseEther(String(p.spec.size)))
    throw new Error("This flight does not match the plan. Nothing was sent.");
  if (open) return { ...p, runs: p.runs.map((r) => (r === open ? { ...r, attempt } : r)) };
  return { ...p, runs: [...p.runs, { asset, at: now, state: "sent", attempt }], lastDip: d.kind === "ready" && d.fall > 0 ? now : p.lastDip };
}

/** `void` only when the buy can never land: nothing was handed to the relayer, or one of its notes was taken out in public. */
export function settle(p: Plan, state: "done" | "void", now: number, random: number, txHash?: Hex): Plan {
  const open = openRun(p);
  if (!open) throw new Error("No flight is open.");
  const runs = p.runs.map((r) => (r === open ? { ...r, state, attempt: txHash ? { ...r.attempt, txHash } : r.attempt } : r));
  return state === "done" ? { ...p, runs, fails: 0, next: nextTime(p.spec.every, now, random) } : { ...p, runs, fails: p.fails + 1 };
}

export const pause = (p: Plan): Plan => ({ ...p, paused: true });
/** Also after three failures. A clock that ran ahead cannot push the next flight out of reach. */
export const resume = (p: Plan, now: number): Plan => ({ ...p, paused: false, fails: 0, next: Math.min(p.next, now + GAPS[p.spec.every][1]) });
/** Final. An open buy still has to be settled. */
export const end = (p: Plan): Plan => ({ ...p, ended: true });

export interface Progress {
  landed: number;
  total: number;
  /** Only the assets of this mix. */
  assets: { asset: AssetId; landed: number; planned: number }[];
  next: AssetId | null;
  /** One per flight, in order. */
  perches: { asset: AssetId; state: "landed" | "flying" | "empty" }[];
}
export function progress(p: Plan): Progress {
  const perches: Progress["perches"] = live(p).map((r) => ({ asset: r.asset, state: r.state === "done" ? "landed" : "flying" }));
  const flown = perches.length;
  while (perches.length < p.spec.buys) perches.push({ asset: furthestBehind(p.spec.shape, perches.map((x) => x.asset)), state: "empty" });
  const landed = perches.filter((x) => x.state === "landed");
  return {
    landed: landed.length,
    total: p.spec.buys,
    assets: (Object.keys(SHAPES[p.spec.shape]) as AssetId[]).map((asset) => ({ asset, landed: landed.filter((x) => x.asset === asset).length, planned: perches.filter((x) => x.asset === asset).length })),
    next: p.ended ? null : (perches[flown]?.asset ?? null),
    perches,
  };
}

/* Words. All of the plan's copy is here, so one test can read it. */

const NAMES: Record<AssetId, string> = { sgov: "T-bills", xaut: "gold", btcb: "Bitcoin", wbnb: "BNB" };
const MIX: Record<Shape, string> = { careful: "all T-bills", balanced: "T-bills, some gold and Bitcoin", aggressive: "mostly Bitcoin and BNB" };
const EVERY: Record<Every, string> = { day: "Daily", week: "Weekly", month: "Monthly" };
const SHAPE_NAMES: Record<Shape, string> = { careful: "Careful", balanced: "Balanced", aggressive: "Aggressive" };

export const PLAN_WORDS = {
  title: "Set a flight plan",
  wish: "Say it in your words",
  wishExample: "balanced, 50 every week",
  wishHint: "Fixed rules on this page read it. Nothing is sent.",
  wishUnread: "I did not get that. Use the buttons.",
  shapes: SHAPE_NAMES,
  mix: MIX,
  every: EVERY,
  mixLabel: "Mix",
  sizeLabel: "Each flight",
  everyLabel: "How often",
  buysLabel: "Flights",
  dip: `Fly sooner if the price falls ${DIP_PERCENT}%`,
  dipHint: "It moves the next flight forward and never adds one. In our test on past prices it did not lower the average price for Bitcoin or BNB.",
  careful: "T-bill prices barely move. One larger flight costs less than many small ones.",
  press: "Nothing flies while this page is closed. When a flight is due, the app prepares it, shows you the price, and you confirm.",
  stays: "One flight's worth stays in the mist, so the nest never shows all you put in.",
  save: "Save the plan",
  footer: "These are presets, not advice.",
  device: "The plan is kept on this device only. Losing it loses the schedule, not your money.",
};
/** `fall90`: how many percent Bitcoin fell in the last 90 days, or null when unread or not a fall. */
export const riskWords = (fall90: number | null) => `This can lose a lot.${fall90 !== null && fall90 > 0 ? ` Bitcoin fell about ${Math.round(fall90)}% in the last 90 days.` : ""}`;
export const linkWords = (crowd: number) =>
  `All flights land in one nest, so watchers can tie them together. At most ${crowd} other ${crowd === 1 ? "wallet" : "wallets"} could have made them all. Waiting before the first flight can raise that number. Flying often does not.`;

export type PlanState = Due | { kind: "retry" } | { kind: "cost"; costBps: number } | { kind: "no price" } | { kind: "unreadable" };

const whenWords = (until: number, now: number) => {
  const date = new Date(until * 1000);
  if (until - now < DAY) return "within a day";
  return until - now < 6 * DAY ? `around ${date.toLocaleDateString("en-GB", { weekday: "long" })}` : `around ${date.toLocaleDateString("en-GB", { day: "numeric", month: "long" })}`;
};

/** The status line for the main view, and its button if there is one. `usdt`: what one flight is worth, scaled by 1e18. */
export function describe(s: PlanState, o: { plan: Plan | null; now: number; usdt: bigint | null }): { line: string; button: string | null } {
  const say = (line: string, button: string | null = null) => ({ line, button });
  const count = o.plan ? ` ${progress(o.plan).landed} of ${o.plan.spec.buys} done.` : "";
  switch (s.kind) {
    case "wait":
      return say(`Next flight ${whenWords(s.until, o.now)}.${count}`);
    case "ready": {
      const what = o.usdt === null ? `${s.shares} pool shares` : `${Number(formatEther(o.usdt)).toFixed(2)} USDT`;
      if (s.fall > 0) return say(`${NAMES[s.asset][0]!.toUpperCase()}${NAMES[s.asset].slice(1)} is ${s.fall}% below its 30-day middle price. The next flight can leave now: ${what}.`, "Let it fly");
      return say(`A flight is ready: ${what} into ${NAMES[s.asset]}.`, "Let it fly");
    }
    case "check":
      return say("The last flight is still in the air. Nothing else leaves until it lands.", "Look again");
    case "retry":
      return say("It has not landed. Trying again uses the same money, so only one can arrive.", "Try the same flight again");
    case "cost":
      return say(`The price is ${(s.costBps / 100).toFixed(1)}% worse than the market. This flight stays in the mist.`, "Look again");
    case "closed":
      return say(`The T-bill market is closed${untilWords(s.opens)}. Your money keeps earning in the mist.`, "Look again");
    case "no price":
      return say("No independent price right now, so nothing flies.", "Look again");
    case "short":
      return say("Too little cleared money is in the mist for the next flight.");
    case "paused":
      return s.why === "fails" ? say("Three flights failed. The plan is on hold. Your money is in the mist.", "Go on") : say(`The plan is paused.${count}`, "Go on");
    case "unreadable":
      return say(UNREADABLE);
    case "ended":
      return say(`You ended this plan.${count} The rest of your money is in the mist.`);
    case "done":
      return say("All flights have landed.");
  }
}

/* Storage. */

const UNREADABLE = "Your saved plan could not be read. It is on hold. Your money is not affected.";
const bytes = (s: string) => new TextEncoder().encode(s);
const derive = (viewingKey: Hex, use: string, what: string) => hkdf(sha256, hexToBytes(viewingKey), bytes("hornbill:store:v1"), bytes(`${use}:${what}`), 32);

/** Names an entry of this account without naming the wallet. */
export const slotName = (viewingKey: Hex, what: string) => `hornbill:${what}:${bytesToHex(derive(viewingKey, "slot", what)).slice(2, 34)}`;
export function seal(value: unknown, viewingKey: Hex, what: string): string {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return JSON.stringify({ iv: bytesToHex(iv), sealed: bytesToHex(gcm(derive(viewingKey, "seal", what), iv).encrypt(bytes(JSON.stringify(value)))) });
}
/** Throws on anything that this account did not write. */
export function unseal(text: string, viewingKey: Hex, what: string): unknown {
  const { iv, sealed } = JSON.parse(text) as { iv: Hex; sealed: Hex };
  return JSON.parse(new TextDecoder().decode(gcm(derive(viewingKey, "seal", what), hexToBytes(iv)).decrypt(hexToBytes(sealed))));
}

const isHash = (v: unknown) => typeof v === "string" && /^0x[0-9a-fA-F]{64}$/.test(v);
const isHex = (v: unknown) => typeof v === "string" && /^0x[0-9a-fA-F]{1,64}$/.test(v);
const isAmount = (v: unknown) => typeof v === "string" && /^\d{1,78}$/.test(v);
const isTime = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0;

/** Null when this is not a spend that could be settled later. */
export function parseAttempt(x: unknown): Attempt | null {
  const a = (x ?? {}) as Record<string, unknown>;
  const ok =
    (a.kind === "buy" ? (ASSET_IDS as readonly unknown[]).includes(a.asset) : a.kind === "send" && a.asset === "usdt") &&
    typeof a.to === "string" && isAddress(a.to, { strict: false }) &&
    isAmount(a.shares) && isAmount(a.minimum) && (a.outputs === undefined || (Array.isArray(a.outputs) && a.outputs.every(isHex))) &&
    Array.isArray(a.inputs) && (a.inputs.length === 1 || a.inputs.length === 2) && a.inputs.every(isHex) &&
    isTime(a.at) && (a.txHash === undefined || isHash(a.txHash));
  return ok ? (x as Attempt) : null;
}

function parsePlan(x: unknown): Plan {
  const p = x as Plan;
  const runOk = (r: Run) => Object.hasOwn(SHAPES[p.spec.shape], r.asset) && isTime(r.at) && ["sent", "done", "void"].includes(r.state) && parseAttempt(r.attempt) !== null && r.attempt.asset === r.asset;
  parseSpec(p.spec);
  const ok =
    p.v === 1 && isTime(p.made) && isTime(p.next) && Number.isFinite(p.lastDip) && Number.isInteger(p.fails) && p.fails >= 0 &&
    typeof p.paused === "boolean" && typeof p.ended === "boolean" && isAddress(p.nest, { strict: false }) &&
    Array.isArray(p.runs) && p.runs.every(runOk) && live(p).length <= p.spec.buys && p.runs.slice(0, -1).every((r) => r.state !== "sent");
  if (!ok) throw new Error(UNREADABLE);
  return p;
}

const SLOT = "plan";
export const planSlot = (viewingKey: Hex) => slotName(viewingKey, SLOT);
export const sealPlan = (p: Plan, viewingKey: Hex) => seal(p, viewingKey, SLOT);
/** Null means no plan. Anything unreadable throws: it must not look like a fresh start. */
export function openPlan(text: string | null, viewingKey: Hex): Plan | null {
  if (text === null) return null;
  try {
    return parsePlan(unseal(text, viewingKey, SLOT));
  } catch {
    throw new Error(UNREADABLE);
  }
}

/** Whether `next` may take the place of `old`. A page left open in another tab must not forget a buy or bring back an ended plan. */
export function follows(old: Plan, next: Plan | null): boolean {
  if (!next || next.made !== old.made) return !openRun(old) && (!next || next.made > old.made);
  if ((old.ended && !next.ended) || next.lastDip < old.lastDip) return false;
  return old.runs.every((r, i) => {
    const n = next.runs[i];
    return n !== undefined && n.at === r.at && sameNotes(n.attempt.inputs, r.attempt.inputs) && (r.state === "sent" || r.state === n.state);
  });
}

/* Reading a sentence. */

export interface Wish {
  spec: Partial<PlanSpec>;
  /** What was understood, in words. */
  heard: string[];
}

const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifty: 50 };
const UNIT_DAYS: Record<Every, number> = { day: 1, week: 7, month: 30 };
const SHAPE_WORDS: [Shape, RegExp][] = [
  ["careful", /\b(careful(ly)?|safe(ly|r|st|ty)?|cautious(ly)?|conservative(ly)?|steady|stable)\b/g],
  ["balanced", /\b(balanced?|mix(ed)?|medium|moderate(ly)?|middle|bit of everything)\b/g],
  ["aggressive", /\b(aggressive(ly)?|bold(ly)?|high[- ]risk|risky|riskier)\b/g],
];
const ASSET_WORDS: [AssetId, RegExp][] = [
  ["sgov", /\b(t-?bills?|treasur(y|ies)|bonds?)\b/g],
  ["xaut", /\bgold\b/g],
  ["btcb", /\b(bitcoins?|btcb?)\b/g],
  ["wbnb", /\bw?bnb\b/g],
];
const EVERY_WORDS: [Every, RegExp][] = [
  ["day", /\b(daily|(?<!(?:for|in|over|within|next) )(a|per|every|each) (day|morning|evening|night))\b/g],
  ["week", /\b(weekly|(?<!(?:for|in|over|within|next) )(a|per|every|each) (week|(mon|tues|wednes|thurs|fri|satur|sun)day))\b/g],
  ["month", /\b(monthly|(?<!(?:for|in|over|within|next) )(a|per|every|each) month)\b/g],
];
/** Rhythms that sound like the three on offer but are not. */
const OTHER_RHYTHM = /\b(every (other|second|third|few|couple of|\d+) (days?|weeks?|months?)|bi-?weekly|bi-?monthly|fortnightly|(twice|\d+ times|\d+x) (a|per|every|each) (day|week|month)|hourly|every hour|yearly|every year)\b/g;
const NOT_BEFORE = /\b(not|no|non|nothing|none|never|without|avoid|skip|hate|less|too|afraid|scared|worried|against|isn't|don'?t|doesn'?t|won'?t|can'?t|instead of|rather than)\b/;
const NOT_AFTER = /^\?* (isn't|(is|are|seems?|sounds?|would be) (not|too|bad)|no\b(?! more))/;

/**
 * Reads a sentence with word lists, in this page. It only picks among the plan's
 * own choices and leaves out whatever is unclear. parseSpec still has the last word.
 */
export function readWish(text: string): Wish {
  const spec: Partial<PlanSpec> = {};
  const heard: string[] = [];
  let t = ` ${text.slice(0, 400).toLowerCase()} `
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, " ")
    .replace(/\b(low|no|little|without|less|minimal)( much)?[- ]risks?\b|\bnot (too |very )?risky\b|\bnothing (too |very )?risky\b/g, "careful")
    .replace(/\b(no|not) (more|less) than\b|\bnothing but\b/g, " ")
    .replace(/\b(anything|everything|all) but\b/g, "not")
    .replace(/\b(a couple( of)?)\b/g, "2")
    .replace(/\btwo hundred( and)? fifty\b/g, "250")
    .replace(/\b(a|one) hundred\b/g, "100")
    .replace(/\bhalf a year\b/g, "6 months")
    .replace(/\b(for|in|over|within) (a|an|one|the next) (day|week|month|year)\b/g, "$1 1 $3")
    .replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifty)\b(?! hundred| thousand)/g, (w) => String(WORDS[w]))
    .replace(/\bevery (1|7|30) days?\b/g, (_, n: string) => ({ 1: "daily", 7: "weekly", 30: "monthly" })[n]!)
    .replace(/\bevery 1 (week|month)\b/g, "every $1")
    .replace(/\b(once|1 time) (a|per|every|each) /g, "every ");
  // "50 to 100" and "50 or 100" leave the choice open.
  t = t.replace(/\$?\d[\d.,]*( ?(-|to|or) ?\$?\d[\d.,]*)+/g, " ");
  const odd = t.search(OTHER_RHYTHM) >= 0;
  t = t.replace(OTHER_RHYTHM, " ").replace(/\b30[- ]day\b/g, " ");

  // "not aggressive" names a choice without asking for it. A comma or a "but" ends what the "not" reaches.
  const wanted = (re: RegExp, s = t) => {
    const hits = [...s.matchAll(re)].map((m) => !NOT_AFTER.test(s.slice(m.index + m[0].length)) && !NOT_BEFORE.test(s.slice(0, m.index).split(/[,.;:!?]|\bbut\b/).at(-1)!));
    return { yes: hits.includes(true), no: hits.includes(false) };
  };
  const only = <T>(l: [T, RegExp][]): T | undefined => {
    const yes = l.filter(([, re]) => wanted(re).yes);
    return yes.length === 1 ? yes[0]![0] : undefined;
  };

  const named = SHAPE_WORDS.filter(([, re]) => wanted(re).yes).map(([s]) => s);
  const assets = ASSET_WORDS.filter(([, re]) => wanted(re).yes).map(([a]) => a);
  const refused = [...SHAPE_WORDS, ...ASSET_WORDS].filter(([, re]) => wanted(re).no).map(([x]) => x as string);
  const holds = (s: Shape) => assets.every((a) => a in SHAPES[s]) && !refused.includes(s) && !refused.some((a) => a in SHAPES[s]);
  let shape: Shape | undefined;
  if (named.length === 1) shape = holds(named[0]!) ? named[0] : undefined;
  else if (named.length === 0 && assets.length > 0) {
    const some = /\b(some|little|bit of)\b/.test(t) || assets.length > 1;
    const order: Shape[] = some ? ["careful", "balanced", "aggressive"] : ["careful", assets[0] === "btcb" ? "aggressive" : "balanced", "aggressive"];
    shape = order.find(holds);
  }
  if (shape) {
    spec.shape = shape;
    heard.push(`${SHAPE_NAMES[shape]}: ${MIX[shape]}`);
  }

  const every = odd ? undefined : only(EVERY_WORDS);

  // How long, or how many.
  const spans = [...t.matchAll(/(?<![\w.,$-])(\d{1,3})[- ](day|week|month|year)s?\b/g)];
  const counts = [...t.matchAll(/(?<![\w.,$-])(\d{1,3})( (?:separate|equal|small|single))? (?:buys?|flights?|times|purchases?|payments?|parts|steps|rounds)\b/g)];
  let buys: number | undefined;
  if (counts.length === 1 && spans.length === 0) buys = Number(counts[0]![1]);
  else if (counts.length === 0 && spans.length === 1 && every) {
    const n = Number(spans[0]![1]);
    const unit = spans[0]![2]!;
    buys = every === "month" && unit === "year" ? n * 12 : Math.floor((n * (unit === "year" ? 365 : UNIT_DAYS[unit as Every])) / UNIT_DAYS[every]);
  }

  // What is left of the numbers is money. "100 a week" outweighs "1000 dollars".
  const rest = [...spans, ...counts].reduce((s, m) => s.replace(m[0], " "), t);
  const sums = [...rest.matchAll(/(?<![\w.,$€£+-])\$?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(?![\w%€£,.-]*[\d%€£])( ?(?:usdt?|dollars?|bucks|shares?))?(?![\w%€£-])(?! ?(?:%|percent|euros?|eur|pounds?|btc|bnb|in total|total|altogether|overall))( (?:a|per|every|each|at a) ?\w*| (?:daily|weekly|monthly|each))?/g)]
    .filter((m) => wanted(/§/g, `${rest.slice(0, m.index)}§`).yes)
    .map((m) => ({ n: Number(m[1]!.replaceAll(",", "")), per: m[3] !== undefined }));
  const pool = sums.some((s) => s.per) ? sums.filter((s) => s.per) : sums;
  const amounts = [...new Set(pool.map((s) => s.n))];
  const size = amounts.length === 1 ? PLAN_SIZES.find((x) => x === amounts[0]) : undefined;
  if (size) {
    spec.size = size;
    heard.push(`${size} shares each flight, a little over ${size} USDT`);
  }
  if (every) {
    spec.every = every;
    heard.push({ day: "a flight every day", week: "a flight every week", month: "a flight every month" }[every]);
  }
  if (buys !== undefined && buys >= MIN_BUYS && buys <= MAX_BUYS) {
    spec.buys = buys;
    heard.push(`${buys} flights`);
  }

  const dip = wanted(/\b(dips?|falls?|drops?|crash(es)?|goes down|cheaper)\b/g);
  if (dip.no && !dip.yes) {
    spec.dip = false;
    heard.push("no flying sooner when the price falls");
  } else if (dip.yes && !dip.no && shape && shape !== "careful") {
    spec.dip = true;
    heard.push(`flying sooner if the price falls ${DIP_PERCENT}%`);
  }
  return { spec, heard };
}
