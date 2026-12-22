/**
 * When Ondo sells and buys back the T-bill token.
 * Hours: docs.ondo.finance/ondo-stocks/market-hours-and-trading-availability
 * Holidays: nyse.com/markets/hours-calendars, which Ondo follows.
 * Both read on 22 Dec 2026. Ondo's status page showed the early close of 24 Dec 2026 the same way.
 */

/** New York dates without trading. */
const HOLIDAYS = new Set([
  ...["2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25"],
  ...["2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24"],
]);
/** Trading ends at 13:00 on these. */
const SHORT_DAYS = new Set(["2026-11-27", "2026-12-24", "2027-11-26"]);

const at = (h: number, m: number) => h * 60 + m;
/** Ondo's sessions in New York time, from the minute they open to the minute they close. The night belongs to the day it ends in. */
const NIGHT_OPENS = at(20, 5);
const SESSIONS = [[0, at(3, 55)], [at(4, 1), at(9, 29)], [at(9, 31), at(15, 59)], [at(16, 1), at(19, 59)]] as const;
const OPENINGS = [at(4, 1), at(9, 31), at(16, 1), NIGHT_OPENS];
const SHORT_DAY_CLOSES = at(12, 59);

const DAY = 86_400;
const newYork = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
function local(time: number) {
  const p = Object.fromEntries(newYork.formatToParts(time * 1000).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minute: at(Number(p.hour), Number(p.minute)) };
}
const later = (date: string, days: number) => new Date(Date.parse(date) + days * DAY * 1000).toISOString().slice(0, 10);
const trades = (date: string) => ![0, 6].includes(new Date(date).getUTCDay()) && !HOLIDAYS.has(date);

function isOpen(time: number): boolean {
  const { date, minute } = local(time);
  if (minute >= NIGHT_OPENS) return trades(later(date, 1));
  return trades(date) && !(SHORT_DAYS.has(date) && minute >= SHORT_DAY_CLOSES) && SESSIONS.some(([from, to]) => minute >= from && minute < to);
}

/** `now` and `opens` in seconds. After 2027 it knows no holidays, and the swap service has the last word anyway. */
export function tbillMarket(now: number): { open: boolean; opens: number | null } {
  if (isOpen(now)) return { open: true, opens: null };
  const { date } = local(now);
  for (let d = 0; d < 7; d++) {
    for (const minute of OPENINGS) {
      // New York is 4 or 5 hours behind UTC.
      for (const behind of [4, 5]) {
        const t = Date.parse(later(date, d)) / 1000 + minute * 60 + behind * 3600;
        if (t > now && local(t).minute === minute && isOpen(t)) return { open: false, opens: t };
      }
    }
  }
  return { open: false, opens: null };
}

/** " until Monday, 28 December at 02:05" in the reader's own time, or nothing when unknown. */
export const untilWords = (opens: number | null) =>
  opens === null ? "" : ` until ${new Date(opens * 1000).toLocaleString("en-GB", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })}`;
