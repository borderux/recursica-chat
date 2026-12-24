// SPDX-License-Identifier: AGPL-3.0-only
// A task that waits on a person's answer is at Needs you, whatever its agent's program last set.
//
// A program sets a task to Needs you when it asks. After a restart (an install, a restored save) it picks
// the work up, sets the task to Working, and finds its question already asked, so it never sets Needs you
// again. The program can't safely fix that alone, so the server keeps the rule.
//
// - A task waits on a person (waitsOnPerson) while one of its questions waits for an answer
//   (taskcomments.ts openQuestionsOf), or while its latest question was answered with a choice marked
//   `note: true` and the person hasn't written the comment it waits for (taskanswered.ts).
// - An agent's task_update tool (gateway.ts) and a service's PATCH /api/service/tasks/:id
//   (drivenagents.ts) that set todo, working or checking on a task that waits on a person store
//   needs_you instead (heldStatus). The answer is the stored task. done and cancelled always pass, so a
//   finished task is never reopened by an old question.
// - A question an agent or a service posts (taskcomments.ts addComment) moves a task at todo, working or
//   checking to Needs you, with the usual task event and plan card refresh. A question on a finished
//   task changes no status.
// - At server start (index.ts), one pass moves every task at todo, working or checking that waits on a
//   person to Needs you, in a chat that isn't archived and not archived itself. A task its agent stopped
//   (taskstopped.ts) is left as it is while the stop stands: its card offers Try again.
// - An answer moves the task on (taskanswered.ts moveOnAnswer) only when it no longer waits on a person
//   by this same rule, so nothing puts it straight back.
// - People's own status moves (taskrules.ts) and a stop (taskstopped.ts) don't come through here.
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { now } from "./db.ts";
import { openQuestionsOf } from "./taskcomments.ts";
import { endStop, stoppedOf } from "./taskstopped.ts";

const WAITING = "needs_you";
/** The statuses an agent's task leaves for Needs you while it waits on a person. */
const OPEN = new Set(["todo", "working", "checking"]);

/**
 * The task's latest question was answered with a note choice, and no person has written a comment since
 * that answer: the comment the choice waits for (taskcomments.ts waitedNote) hasn't come.
 */
function noteWaits(db: DB, taskId: string): boolean {
  const q = db.prepare("SELECT id, choices FROM task_comments WHERE task_id = ? AND choices IS NOT NULL AND deleted_at IS NULL ORDER BY rowid DESC LIMIT 1").get(taskId) as any;
  if (!q) return false;
  const a = db.prepare("SELECT rowid AS r, choice FROM task_comments WHERE answer_to = ?").get(q.id) as any;
  if (!a) return false;
  const note = db.prepare("SELECT 1 FROM json_each(?) c WHERE json_extract(c.value, '$.value') = ? AND json_extract(c.value, '$.note') = 1").get(q.choices, a.choice);
  if (!note) return false;
  const came = db.prepare("SELECT 1 FROM task_comments WHERE task_id = ? AND author_type = 'user' AND answer_to IS NULL AND choices IS NULL AND rowid > ? LIMIT 1").get(taskId, a.r);
  return !came;
}

/** Whether the task waits on a person: a question waits for an answer, or an answer waits for its note. */
export function waitsOnPerson(db: DB, taskId: string): boolean {
  // openQuestionsOf makes the comments table, so it goes first
  return openQuestionsOf(db, taskId) > 0 || noteWaits(db, taskId);
}

/** The status to store when an agent or a service sets `status` on the task: needs_you for an open one while the task waits on a person. */
export function heldStatus(db: DB, taskId: string, status: string): string {
  return OPEN.has(status) && waitsOnPerson(db, taskId) ? WAITING : status;
}

/**
 * After an agent or a service asks a question on the task: a task at todo, working or checking goes to
 * Needs you, and its plan card is refreshed. The caller sends the task event. Returns whether it moved.
 */
export function holdForQuestion(app: App, taskId: string): boolean {
  endStop(app.db, taskId); // the question is what waits now, not an earlier stop (taskstopped.ts)
  const t = app.svc.task(taskId);
  if (!t || !OPEN.has(t.status)) return false;
  app.db.prepare("UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?").run(WAITING, now(), taskId);
  if (t.planId) app.svc.refreshPlanCard(t.planId);
  return true;
}

/**
 * The pass at server start: every task at todo, working or checking that waits on a person, in a chat
 * that isn't archived and not archived itself, goes to Needs you, unless its agent's stop stands.
 * Returns how many moved.
 */
export function holdWaitingTasks(app: App): number {
  const { db } = app;
  const rows = db
    .prepare("SELECT t.id, t.status, t.plan_id FROM tasks t JOIN chats c ON c.id = t.chat_id WHERE t.status IN ('todo','working','checking') AND t.archived_at IS NULL AND c.archived_at IS NULL")
    .all() as { id: string; status: string; plan_id: string }[];
  const plans = new Set<string>();
  let n = 0;
  for (const r of rows) {
    if (!waitsOnPerson(db, r.id) || stoppedOf(db, r)) continue;
    db.prepare("UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?").run(WAITING, now(), r.id);
    if (r.plan_id) plans.add(r.plan_id);
    n++;
  }
  for (const p of plans) app.svc.refreshPlanCard(p);
  return n;
}
