// SPDX-License-Identifier: AGPL-3.0-only
// The clock of an agent's work (server/src/workclock.ts): the server says since when it runs and what it had
// counted before, and the browser counts the seconds, by the server's time. Pure, so the tests can run it.

export interface WorkClock {
  /** Counted so far, in ms, without the running stretch. */
  worked: number;
  /** Since when it runs, or null while it doesn't. */
  since: number | null;
  /** It stopped by itself then: nothing was heard from the agent any more. */
  silent?: number;
  /** Its agent is there and doesn't work on it right now. */
  turn?: true;
}

let ahead = 0;
/** Set at boot, from GET /api/state's `now`: a computer whose own clock is wrong still counts right. */
export const setServerTime = (server: number | undefined, here = Date.now()) => {
  ahead = typeof server === "number" ? server - here : 0;
};
/** The server's time now. */
export const serverNow = (here = Date.now()) => here + ahead;

/** How long it has worked, in ms. */
export const workedFor = (c: WorkClock, at = serverNow()): number => c.worked + (c.since === null ? 0 : Math.max(0, at - c.since));

/**
 * How long something runs or took: "50s", "1m 15s", "1h 31m 50s". The one form for every such time in the app
 * (test/durations.test.ts). Zero parts at the front are left out, those behind stay: "2m 0s", "1h 0m 5s".
 */
export function clockText(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  return `${h ? `${h}h ` : ""}${h || m ? `${m}m ` : ""}${s % 60}s`;
}
/** The same for a measured average, where parts of a second count: "0.35s", "4.2s", and from a minute "1m 15s". */
export const measuredText = (ms: number): string => (ms < 59_950 ? `${(ms / 1000).toFixed(ms < 9_995 ? 2 : 1)}s` : clockText(Math.round(ms / 1000) * 1000));

/** A line without the minutes an agent counted itself, "Writing the summary, 3 minutes so far": the clock says them. */
export const withoutMinutes = (line: string): string => line.replace(/[,;]?\s*\b\d+ ?(?:minutes?|min|hours?|h|m|s)(?: \d+ ?(?:min(?:utes?)?|m|s))* so far\.?$/i, "").trimEnd();

/** Said of work that stands at "working" while its agent, which is there, doesn't work on it. */
export const TURN = "Waiting for its turn";
