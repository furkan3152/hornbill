/**
 * Most people would refill on the first day the app says go, and whoever knows that
 * looks for exactly such a refill. So the day of the first refill of each small wallet
 * is drawn by lot. docs/attack.md says how much that helps.
 */
const DAY = 86_400;

/** The day is one of so many after that first one. With a filled pocket to pay from meanwhile there are more: they cost little then, and they hide better. */
export const DRAWN_FROM = { first: 10, later: 21 } as const;

const lot = () => crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32;

/** The start of one of so many days after `from`, by the clock of the device, in seconds. In another time zone it can show as the day before or after. */
export function drawDay(from: number, among: number, roll = lot): number {
  const day = new Date(from * 1000);
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() + 1 + Math.floor(roll() * among));
  return day.getTime() / 1000;
}
/**
 * From when on to draw. `enough` as in guess.ts: when enough others should be in, or
 * null if they are. That day is named with care: in half of our cases the first go
 * came in less than half the time. So the lot starts halfway, and whoever comes back
 * too early gets another day. Null when nobody can say.
 */
export const startOf = (enough: number | null, now: number): number | null => (enough === null ? now : enough === Infinity ? null : (now + enough) / 2);

/** Whether one of the small wallets was filled in the last month. */
export const filled = (payments: readonly { to: string | null; time: number }[] | null, small: readonly { at: string }[], now: number): boolean =>
  !!payments?.some((p) => now - p.time < 30 * DAY && small.some((s) => s.at.toLowerCase() === p.to?.toLowerCase()));
const among = (first: boolean) => (first ? DRAWN_FROM.first : DRAWN_FROM.later);
/** Whether a day that was drawn still holds. It does until it has come, for the best of many lots would be none, unless others came in so fast that it is far off now. `first`: there is no pocket to pay from meanwhile. */
export const stays = (day: number | undefined, from: number, now: number, first: boolean): boolean =>
  !!day && day > now && day <= drawDay(Math.max(from, now), among(first), () => 1 - 2 ** -32);
/** What is kept of a small wallet, with a day for its next refill. */
export const withDay = <T extends { day?: number }>(small: T, from: number, now: number, first: boolean): T =>
  stays(small.day, from, now, first) ? small : { ...small, day: drawDay(Math.max(from, now), among(first)) };
