// SPDX-License-Identifier: AGPL-3.0-only
// A task leaves Needs you as soon as a person answers it, so its card never looks as if the agent still
// waits on them.
//
// - When a person answers a question (taskcomments.ts answerQuestion) on a task at Needs you, and no
//   other question still waits on it, the server moves the task to Working at once. A choice marked
//   `note: true` (one that waits for the person's next comment, such as "Ask for a change") moves it
//   only when that comment comes: the person's first comment after the answer.
// - The move clears the task's progress line (taskprogress.ts): it was written while the task waited,
//   so it's out of date. The agent writes a new one when it goes on.
// - Storage: one table of its own, never upstream's: task_answered, one row per task, the answer that
//   last moved it and when. Each move replaces the row.
// - The task JSON gains `answered` (services.ts task()): null, or { by: { type: "user", id, name },
//   label, at, question, decided?, own? }, who answered, the label of the choice they picked (or their
//   own words), and when they answered; the question's line and the choice's decided, for the answered
//   line (answersentence.ts), and `own` for an answer in the person's own words. It is set
//   while the move stands: the task is still at the status the move set, and no question was asked on
//   it since. Null too when the answer or the person's account is gone.
// - The program that asked still reads the answer with its comments route, as before; setting the task
//   to Working again changes nothing. Asking a new question puts the task back at Needs you
//   (taskwaiting.ts).
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { now } from "./db.ts";
import { writeProgress } from "./taskprogress.ts";
import { questionLine } from "./answersentence.ts";
import { waitsOnPerson } from "./taskwaiting.ts";
import { stoppedOf } from "./taskstopped.ts";
import { answeredIn } from "./agentvoice.ts";
import { keptIn, named } from "./questioncards.ts";

export interface Answered {
  by: { type: "user"; id: string; name: string };
  label: string;
  at: number;
  /** The question's line: its title, else the first line of its body (answersentence.ts). */
  question: string;
  /** The chosen choice's decided, when the agent gave one. */
  decided?: string;
  /** The answer is in the person's own words: `label` holds them. */
  own?: true;
}

const MOVED_TO = "working";

const ready = new WeakSet<object>();
function table(db: DB): void {
  if (ready.has(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS task_answered (
    task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
    answer_id TEXT NOT NULL,
    status TEXT NOT NULL,
    at INTEGER NOT NULL
  );`);
  ready.add(db);
}

/**
 * Moves a task at Needs you on, to Working, for an answer (`answerId`, the answer comment's id): records
 * the answer, clears the progress line and refreshes its plan card. The caller sends the task event,
 * after the comment events (taskcomments.ts announce), so the task goes out once, as it now is. A task
 * at any other status is left as it is, and so is one that still waits on a person (taskwaiting.ts
 * waitsOnPerson), so an agent's next Working can't put it back. `answerId` null: its question was closed with
 * no answer (questionclosed.ts), so the task says of nobody that they answered. Returns whether it moved.
 */
export function moveOnAnswer(app: App, taskId: string, answerId: string | null, at = now()): boolean {
  table(app.db);
  const t = app.svc.task(taskId);
  // still waiting on a person by the rule that holds it at Needs you, such as a note to come (taskwaiting.ts)
  // or stopped: the answer is kept, and the task goes on once a person has clicked its button (taskstopped.ts)
  if (!t || t.status !== "needs_you" || waitsOnPerson(app.db, taskId) || stoppedOf(app.db, t)) return false;
  if (answerId === null) app.db.prepare("DELETE FROM task_answered WHERE task_id = ?").run(taskId);
  else
    app.db
      .prepare("INSERT INTO task_answered(task_id, answer_id, status, at) VALUES(?,?,?,?) ON CONFLICT(task_id) DO UPDATE SET answer_id = excluded.answer_id, status = excluded.status, at = excluded.at")
      .run(taskId, answerId, MOVED_TO, at);
  writeProgress(app.db, taskId, "");
  app.db.prepare("UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?").run(MOVED_TO, now(), taskId);
  if (t.planId) app.svc.refreshPlanCard(t.planId);
  if (t.assigneeType === "agent") answeredIn(app, t.chatId, t.assigneeId);
  return true;
}

/** A question answered again (questionpick.ts): the answer that moved the task on is now the new one. */
export function answerChanged(db: DB, taskId: string, from: string, to: string): void {
  table(db);
  db.prepare("UPDATE task_answered SET answer_id = ? WHERE task_id = ? AND answer_id = ?").run(to, taskId, from);
}

/** The answer that moved the task on, while the move stands; else null. */
export function answeredOf(db: DB, row: { id: string; status: string }): Answered | null {
  table(db);
  const r = db
    .prepare(
      "SELECT s.status, a.body, a.choice, a.created_at, a.author_id, a.rowid AS arow, u.name, q.title AS qtitle, q.body AS qbody, q.choices AS qchoices FROM task_answered s JOIN task_comments a ON a.id = s.answer_id AND a.deleted_at IS NULL JOIN users u ON u.id = a.author_id LEFT JOIN task_comments q ON q.id = a.answer_to WHERE s.task_id = ?",
    )
    .get(row.id) as any;
  if (!r || r.status !== row.status) return null;
  // a question asked after the answer: the agent asked something new
  const newer = db.prepare("SELECT 1 FROM task_comments WHERE task_id = ? AND choices IS NOT NULL AND rowid > ? LIMIT 1").get(row.id, r.arow);
  if (newer) return null;
  const own = r.choice === "own";
  const decided = own ? undefined : choicesOf(r.qchoices).find((c) => c.value === r.choice)?.decided;
  // names as they are now (questioncards.ts); the person's own words as they wrote them
  const kept = keptIn(r.qchoices);
  return {
    by: { type: "user", id: r.author_id, name: r.name },
    label: own ? r.body : named(r.body, kept),
    at: r.created_at,
    question: named(questionLine({ title: r.qtitle ?? undefined, body: r.qbody ?? "" }), kept),
    ...(typeof decided === "string" && decided ? { decided: named(decided, kept) } : {}),
    ...(own ? { own: true as const } : {}),
  };
}

function choicesOf(raw: unknown): { value?: string; decided?: unknown }[] {
  try {
    const v = typeof raw === "string" ? JSON.parse(raw) : null;
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
