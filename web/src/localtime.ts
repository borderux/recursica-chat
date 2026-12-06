// SPDX-License-Identifier: AGPL-3.0-only
// Times in a message, in each reader's own time zone. One message is read by people in many zones, so a
// program that writes one (an agent, a service) never formats a time for people. It marks the time, and
// the web app shows it in the reader's zone:
//
//   {time:2026-12-06T04:23:00Z}   a date and time: "today at 8:23 PM", "yesterday at 9:05 AM",
//                                 "Dec 3 at 2:10 PM", "Dec 3, 2025 at 2:10 PM"
//   {date:2026-12-06T04:23:00Z}   a day alone: "today", "yesterday", "Dec 3", "Dec 3, 2025"
//
// The timestamp is ISO 8601 in UTC: it ends in Z, with seconds and milliseconds optional. A day alone
// takes the full timestamp too, since which day it was depends on the reader's zone. The full date, time
// and zone show on hover. A marker that isn't a real time is left as it is. Markers inside code stay as
// written (ui/Markdown.tsx). Where only plain text fits (a chat's one-line preview, a notification),
// plainTimes puts the friendly words in its place.

/** A time marker: its kind and its UTC timestamp. */
export const TIME_MARK = /\{(time|date):(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z)\}/g;

export type TimeKind = "time" | "date";

/** The milliseconds of a marker's timestamp, or null when it isn't a real time (such as month 13). */
export function markTime(iso: string): number | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  // Date.parse rolls some impossible dates over (Feb 30 is Mar 2): only a timestamp that reads back the same is one
  return new Date(ms).toISOString().slice(0, 16) === iso.slice(0, 16) ? ms : null;
}

/** Options for the tests: the reader's zone and locale, and the time it is now. The browser's own by default. */
export interface Reader {
  timeZone?: string;
  locale?: string;
  now?: number;
}

/** A day in a zone, as a number that goes up by one a day: for today, yesterday and tomorrow. */
function dayNumber(ms: number, timeZone: string | undefined): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(ms);
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return Math.round(Date.UTC(n("year"), n("month") - 1, n("day")) / 86_400_000);
}

const yearOf = (ms: number, timeZone: string | undefined) => new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric" }).format(ms);

/** A time as a reader in a zone says it, and the full date, time and zone for its hover. */
export function friendlyTime(ms: number, kind: TimeKind, r: Reader = {}): { text: string; title: string } {
  const { timeZone, locale } = r;
  const now = r.now ?? Date.now();
  const diff = dayNumber(ms, timeZone) - dayNumber(now, timeZone);
  const sameYear = yearOf(ms, timeZone) === yearOf(now, timeZone);
  const day =
    diff === 0
      ? "today"
      : diff === -1
        ? "yesterday"
        : diff === 1
          ? "tomorrow"
          : new Intl.DateTimeFormat(locale, { timeZone, month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) }).format(ms);
  const clock = new Intl.DateTimeFormat(locale, { timeZone, hour: "numeric", minute: "2-digit" }).format(ms);
  const title = new Intl.DateTimeFormat(locale, { timeZone, dateStyle: "full", timeStyle: "full" }).format(ms);
  return { text: kind === "date" ? day : `${day} at ${clock}`, title };
}

/** Text with each time marker in the reader's words, for places that show plain text only. */
export function plainTimes(text: string, r: Reader = {}): string {
  return text.replace(TIME_MARK, (whole, kind: TimeKind, iso: string) => {
    const ms = markTime(iso);
    return ms === null ? whole : friendlyTime(ms, kind, r).text;
  });
}

/** Text split into plain runs and time markers, for places that show a line, such as a task's progress. */
export function splitTimes(text: string): ({ text: string } | { kind: TimeKind; iso: string; ms: number })[] {
  const out: ({ text: string } | { kind: TimeKind; iso: string; ms: number })[] = [];
  let at = 0;
  for (const m of text.matchAll(TIME_MARK)) {
    const ms = markTime(m[2]);
    if (ms === null) continue;
    if (m.index! > at) out.push({ text: text.slice(at, m.index) });
    out.push({ kind: m[1] as TimeKind, iso: m[2], ms });
    at = m.index! + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}
