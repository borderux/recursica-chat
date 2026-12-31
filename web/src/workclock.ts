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

/** "0:07", "1:15" or "1:02:40". */
export function clockText(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

/** A line without the minutes an agent counted itself, "Writing the summary, 3 minutes so far": the clock says them. */
export const withoutMinutes = (line: string): string => line.replace(/[,;]?\s*\b\d+ (?:minutes?|min|hours?|h)(?: \d+ min(?:utes?)?)? so far\.?$/i, "").trimEnd();

/** Said of work that stands at "working" while its agent, which is there, doesn't work on it. */
export const TURN = "Waiting for its turn";
