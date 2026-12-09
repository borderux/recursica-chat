// SPDX-License-Identifier: AGPL-3.0-only
// Which bubbles in a chat's thread run together (screens/Chats.tsx draws them). A run is one author's
// bubbles a few minutes apart: the first carries the name line, the last the avatar and the time.
//
// A run is keyed on the author's id, and only bubbles a person sees count:
// - a message the thread hides (a plan card a status message stands in for, a quiet line) is skipped,
//   so the bubble after it is judged by the bubble before it;
// - a message shown on its own, with its own name or none (a status message, an agent's note, a
//   centered note), ends the run;
// - a time divider ends the run;
// - a status message that ended as its agent's answer starts a run, so it keeps the name line it had.
// Each bubble's name and color come from its own author (bubbleAgent), never from its run.

/** How a message shows in the thread: as a bubble, on its own, or not at all. */
export type Shown = "bubble" | "own" | "hidden";

export interface ThreadRow {
  shown: Shown;
  /** Who wrote it: the author's type and id (authorKey). */
  author: string;
  ts: number;
  /** A time divider shows just before it. */
  divider: boolean;
  /** A status message that ended as its agent's answer (agentvoice.ts answered). */
  answer: boolean;
}

/** Bubbles of one author further apart than this start a new run. */
export const RUN_GAP_MS = 5 * 60_000;

type Authored = { kind: string; authorType: string; authorId: string; meta?: Record<string, any> };

/** The author a message's run is keyed on: an approval's agent, else the author's type and id. */
export const authorKey = (m: Authored, approvalAgentId?: string): string => (m.kind === "approval" ? `ap:${approvalAgentId ?? ""}` : `${m.authorType}:${m.authorId}`);

/** The agent whose name and color a bubble carries: its author, or an approval's agent. */
export const bubbleAgent = (m: Authored, approvalAgentId?: string): string | undefined => (m.authorType === "agent" ? m.authorId : m.kind === "approval" ? approvalAgentId : undefined);

/** For each row: whether its bubble starts a run (the name line) and ends one (the avatar and time). */
export function bubbleRuns(rows: ThreadRow[]): { first: boolean; last: boolean }[] {
  const out = rows.map(() => ({ first: true, last: true }));
  let open = -1; // the bubble the next one may join, or -1
  let cut = false; // a divider since that bubble
  rows.forEach((r, i) => {
    if (r.divider) cut = true;
    if (r.shown === "hidden") return;
    if (r.shown === "own") {
      open = -1;
      return;
    }
    const prev = rows[open];
    if (prev && !cut && !r.answer && prev.author === r.author && r.ts - prev.ts < RUN_GAP_MS) {
      out[i].first = false;
      out[open].last = false;
    }
    open = i;
    cut = false;
  });
  return out;
}
