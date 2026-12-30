// SPDX-License-Identifier: AGPL-3.0-only
// Who finished a task, and when: a done or cancelled task shows this in place of its assignee.
//
// - The task JSON gains `finished` (services.ts task()): null while the task is open; for one at Done
//   or Cancelled, { how, by: { type, id, name }, at }:
//   - a person set the status (taskstatusby.ts statusBy): how "done" or "cancelled", by them, then;
//   - else, a Done task whose latest question was answered, or a cancelled one that is only a question: how "approved" when the choice was
//     "approve" and its button said "Approve", else "answered", by the person who answered, when they
//     answered. The choice "go-ahead", or "approve" under another name, is "answered" with that name
//     as `pressed`: a yes to go on isn't an approval;
//   - else: how "done" or "cancelled", by the task's agent (its assignee, when an agent), at the task's
//     last update. A task no agent runs, which no person set: null.
// - Nothing new is stored: it's read from taskstatusby.ts's table and the task's comments
//   (taskcomments.ts), so it holds for tasks finished before it came.
import type { DB } from "./db.ts";
import { statusByOf } from "./taskstatusby.ts";
import { lastAnswerOf } from "./taskcomments.ts";
import { asksOnly } from "./questioncards.ts";

export interface Finished {
  how: "done" | "cancelled" | "approved" | "answered";
  by: { type: "user" | "agent"; id: string; name: string };
  at: number;
  /** What the button said, when it was a yes to go on and not an approval. */
  pressed?: string;
}

const APPROVE = "approve";
/** The choices that are a yes to go on: the line says what their button said. */
const YES = new Set([APPROVE, "go-ahead"]);

/** How a question's answer finished its task: approved only by a button that says so. */
export function answeredHow(a: { choice: string; label?: string }): Pick<Finished, "how" | "pressed"> {
  if (!YES.has(a.choice)) return { how: "answered" };
  const said = a.label?.trim() || a.choice;
  return said.toLowerCase() === APPROVE ? { how: "approved" } : { how: "answered", pressed: said };
}

export function finishedOf(db: DB, row: { id: string; title: string; status: string; assignee_type?: string; assignee_id?: string; updated_at: number }): Finished | null {
  if (row.status !== "done" && row.status !== "cancelled") return null;
  const how = row.status;
  const set = statusByOf(db, row);
  if (set) return { how, by: { type: "user", id: set.id, name: set.name }, at: set.at };
  // a task that is only a question was answered, whether the answer was yes or no (questioncards.ts)
  if (how === "done" || asksOnly(db, row)) {
    const a = lastAnswerOf(db, row.id);
    const u = a ? (db.prepare("SELECT name FROM users WHERE id = ?").get(a.userId) as any) : undefined;
    if (a && u) return { ...answeredHow(a), by: { type: "user", id: a.userId, name: u.name }, at: a.at };
  }
  if (row.assignee_type === "agent" && row.assignee_id) {
    const ag = db.prepare("SELECT name FROM agents WHERE id = ?").get(row.assignee_id) as any;
    if (ag) return { how, by: { type: "agent", id: row.assignee_id, name: ag.name }, at: row.updated_at };
  }
  return null;
}
