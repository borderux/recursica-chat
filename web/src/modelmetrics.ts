// SPDX-License-Identifier: AGPL-3.0-only
// The Metrics page's choices and wording (screens/Metrics.tsx), kept apart from React so the tests
// can check them: which view to ask for, the address to ask, and how each number reads.

export type Range = "24h" | "7d" | "30d";
export type Bucket = "hour" | "day";

export interface View {
  range: Range;
  bucket: Bucket;
  /** One agent's calls only; "" for all agents. */
  agent: string;
}

export interface MetricsLine {
  route: string;
  model: string;
  calls: number | null;
  failed: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  tpsMedian: number | null;
  tpsP10: number | null;
  ttftMedianMs: number | null;
  ttftP90Ms: number | null;
}

export type MetricsAnswer =
  | { configured: false }
  | { configured: true; range: Range; bucket: Bucket; generatedAt: string; agents: string[]; rows: (MetricsLine & { start: string })[]; totals: MetricsLine[] };

export const RANGE_CHOICES: { value: Range; label: string; phrase: string }[] = [
  { value: "24h", label: "24 hours", phrase: "the last 24 hours" },
  { value: "7d", label: "7 days", phrase: "the last 7 days" },
  { value: "30d", label: "30 days", phrase: "the last 30 days" },
];
export const BUCKET_CHOICES: { value: Bucket; label: string }[] = [
  { value: "hour", label: "By hour" },
  { value: "day", label: "By day" },
];

export const NOT_SET_UP = "Metrics aren't set up for this workspace.";
export const ALL_AGENTS = "All agents";

/** The view a range opens with: by hour for 24 hours, by day for longer. */
export function defaultBucket(range: Range): Bucket {
  return range === "24h" ? "hour" : "day";
}

export const FIRST_VIEW: View = { range: "24h", bucket: "hour", agent: "" };

/** The next view after one change. A new range starts at its own default bucket. */
export function nextView(v: View, change: { range?: Range; bucket?: Bucket; agent?: string }): View {
  if (change.range && change.range !== v.range) return { ...v, range: change.range, bucket: defaultBucket(change.range) };
  if (change.bucket) return { ...v, bucket: change.bucket };
  if (change.agent !== undefined) return { ...v, agent: change.agent };
  return v;
}

/** The viewer's own IANA time zone, such as America/Los_Angeles; "" when the browser doesn't say. */
export function viewerTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
  } catch {
    return "";
  }
}

/** The server's address for a view, with the viewer's time zone, so a day is the viewer's own day. */
export function metricsPath(v: View, timeZone = ""): string {
  const q = new URLSearchParams({ range: v.range, bucket: v.bucket });
  if (v.agent) q.set("agent", v.agent);
  if (timeZone) q.set("tz", timeZone);
  return `/api/metrics/models?${q}`;
}

const DASH = "—";

/** A count, such as 12,480; a dash for no data. */
export function count(n: number | null): string {
  return n === null ? DASH : Math.round(n).toLocaleString("en-US");
}

/** Output speed, such as "42.5 tokens/sec"; a dash for no data. */
export function rate(n: number | null): string {
  if (n === null) return DASH;
  return `${n >= 100 ? Math.round(n).toLocaleString("en-US") : n.toFixed(1)} tokens/sec`;
}

/** A time given in milliseconds, read in seconds: "0.35 sec", "4.2 sec", "75 sec"; a dash for no data. */
export function seconds(ms: number | null): string {
  if (ms === null) return DASH;
  const s = ms / 1000;
  if (s < 10) return `${s.toFixed(2)} sec`;
  if (s < 60) return `${s.toFixed(1)} sec`;
  return `${Math.round(s).toLocaleString("en-US")} sec`;
}

/** Failed calls next to the calls, such as "3 failed"; empty when none failed. */
export function failedNote(failed: number | null): string {
  return failed ? `${count(failed)} failed` : "";
}

/** Under the tables: what a dash means, and why an answer can have no output speed. */
export const DASH_NOTE =
  "A dash means no data. Output speed needs a streamed answer, or a model server that reports its own speed: an answer that wasn't streamed shows a dash, and its first-token time is the whole call's time.";

/** A bucket's start in the viewer's own time: "Dec 11, 3 PM" by hour, "Dec 11" by day. The gateway
 * starts each day at the viewer's midnight, from the time zone the page sends. */
export function bucketLabel(startIso: string, bucket: Bucket, timeZone?: string): string {
  const d = new Date(startIso);
  if (Number.isNaN(d.getTime())) return startIso;
  const opts: Intl.DateTimeFormatOptions = bucket === "hour" ? { month: "short", day: "numeric", hour: "numeric", timeZone } : { month: "short", day: "numeric", timeZone };
  return d.toLocaleString("en-US", opts);
}

/**
 * The hour and day rows, newest first. Within one hour or day, the rows keep the server's order. A row
 * whose start isn't a time goes last.
 */
export function newestFirst<T extends { start: string }>(rows: readonly T[]): T[] {
  const when = (r: T) => {
    const t = Date.parse(r.start);
    return Number.isNaN(t) ? -Infinity : t;
  };
  return rows
    .map((r, i) => ({ r, i, t: when(r) }))
    .sort((a, b) => b.t - a.t || a.i - b.i)
    .map((x) => x.r);
}

/** How many hour or day rows show at first, and how many more each "Show more" adds. */
export const PAGE_ROWS = 30;

/** How many rows to show after the person has asked for `more` more pages. Never more than there are. */
export function rowsShown(total: number, more = 0): number {
  return Math.min(total, PAGE_ROWS * (1 + Math.max(0, more)));
}

/** The "Show more" button's words, such as "Show 30 more"; "" when every row shows. */
export function showMoreLabel(total: number, shown: number): string {
  const left = total - shown;
  return left > 0 ? `Show ${Math.min(PAGE_ROWS, left).toLocaleString("en-US")} more` : "";
}

/** Under a table cut short: "Showing 30 of 120 rows"; "" when every row shows. */
export function shownNote(total: number, shown: number): string {
  return shown < total ? `Showing ${shown.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} rows` : "";
}

/** The sentence when there were no calls in the view. */
export function emptyNote(v: View): string {
  const phrase = RANGE_CHOICES.find((r) => r.value === v.range)?.phrase ?? "this range";
  return v.agent ? `${v.agent} made no model calls in ${phrase}.` : `No model calls in ${phrase}.`;
}
