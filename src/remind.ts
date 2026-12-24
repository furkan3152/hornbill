import { NAME } from "./name.ts";

const two = (n: number) => String(n).padStart(2, "0");

/**
 * A calendar entry for the first ten o'clock after `at`, as a file that every
 * calendar reads. Many of them are kept by a company, so it says where to look
 * and nothing about money.
 */
export function reminder(at: Date, url: string): string {
  const day = new Date(at);
  day.setHours(10, 0, 0, 0);
  if (day < at) day.setDate(day.getDate() + 1);
  const start = `${day.getFullYear()}${two(day.getMonth() + 1)}${two(day.getDate())}T100000`;
  const now = new Date().toISOString().replace(/[-:]|\.\d+/g, "");
  return ["BEGIN:VCALENDAR", "VERSION:2.0", `PRODID:-//${NAME}//EN`, "BEGIN:VEVENT", `UID:${crypto.randomUUID()}`, `DTSTAMP:${now}`, `DTSTART:${start}`, "DURATION:PT15M", `SUMMARY:${NAME}`, `URL:${url}`, "BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${NAME}`, "TRIGGER:PT0S", "END:VALARM", "END:VEVENT", "END:VCALENDAR", ""].join("\r\n");
}

/** Hands the entry to the device, which offers to put it into the calendar. */
export function remind(at: number) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([reminder(new Date(at * 1000), `${location.origin}/`)], { type: "text/calendar" }));
  a.download = `${NAME.toLowerCase()}.ics`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
