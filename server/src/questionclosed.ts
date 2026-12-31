// SPDX-License-Identifier: AGPL-3.0-only
// A question its own agent closes because nobody answered it in time (taskcomments.ts asks and answers
// them). Closing is never an answer: no answer is stored, no person is named, and the card says that
// nobody answered.
//
// - POST /api/service/tasks/:id/comments/:cid/close { choice?, leftOpen?, took? }, for a question an agent of this
//   service asked. `choice`: the choice the agent goes on with, one of the question's own. `leftOpen: true`
//   beside it: that choice leaves the matter open, so the card says so. `took`: what it took when a
//   question's time was up, in its own words (questiontakes.ts). All may be left out.
// - 200 { comment }, the question with `closed`. The same again after it's closed: 200, and the first
//   closing stays, so a service may ask twice after a restart. One whose place another question took (questionreplaced.ts)
//   takes no choice any more: 409 { error, replaced: true }.
// - 409 { error, answered: true }: a person answered first. Their answer is in the task's comments, as ever.
//   Whichever comes first counts, never both: closing is one statement that takes only a question with no
//   answer, and an answer to a closed question is refused (taskcomments.ts answerQuestion).
// - 403: an approval (a choice whose value is "approve") waits for a person, however long; and a question
//   another service's agent asked. 404: no such question on the task. 400: anything else wrong.
// - A closed question waits for nobody: it leaves the task's openQuestions, openQuestion and Needs you, and
//   a task no other question holds there goes to Working, with nobody named as having answered.
// - Storage: one more nullable column of task_comments, closed: JSON { at, choice?, leftOpen? }. The
//   question's JSON carries it as `closed`; its `answer` stays null.
// - It sends task_comment for the question, then task, as an answer does for its question. No agent wakes.
// - GET /api/service/features carries questionClosing, always true.
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { now } from "./db.ts";
import { CommentRefusal, announce, commentsOf, openQuestionsOf, storedChoices, table, type Choice, type TaskComment } from "./taskcomments.ts";
import { moveOnAnswer } from "./taskanswered.ts";
import { choiceText } from "./questionmenus.ts";
import { mayTake, parseTook, type Took } from "./questiontakes.ts";
import { storedPick } from "./questionpick.ts";

export interface Closed extends Took {
  at: number;
  /** The choice the agent went on with. Absent when it named none. */
  choice?: string;
  /** That choice leaves the matter open. */
  leftOpen?: true;
  /** The question that took its place (questionreplaced.ts). */
  by?: string;
}

/** What a person is told who answers a closed question. */
export const CLOSED_TEXT = "This question is closed. To change what was taken, write it in the chat.";

const APPROVE = "approve";

/**
 * A question its agent took at once, with no time to answer (POST /api/service/tasks/:id/comments with `took`, as in a
 * closing): it's closed from the start, so it waits for nobody and nobody is told of it, and "Change" asks it. Never one
 * with an approval. Throws a 400. features.tookAtOnce, always true.
 */
export function tookAtOnce(db: DB, taskId: string, raw: unknown, takes: unknown, choices: readonly Choice[] | null, many: boolean, at: number): string | null {
  if (raw === undefined || raw === null) return null;
  if (!choices) throw new CommentRefusal(400, "took is for a question, with choices");
  if (takes !== undefined && takes !== null) throw new CommentRefusal(400, "a question is taken at once or after a time: give took or takes, not both");
  if (choices.some((c) => c.value === APPROVE)) throw new CommentRefusal(400, "An approval waits for a person: it can't be taken");
  const took = parseTook(db, taskId, raw, choices, many)!;
  if (!took.choice && !took.choices && !took.groups) throw new CommentRefusal(400, "took says what is taken: choice, choices or groups");
  return JSON.stringify({ at, ...took } satisfies Closed);
}

/** A question's `closed` field from its column; nothing while it isn't closed. */
export function closedField(stored: unknown): { closed?: Closed } {
  if (typeof stored !== "string" || !stored) return {};
  try {
    return { closed: JSON.parse(stored) as Closed };
  } catch {
    return {};
  }
}

/** The choice a closing takes, or undefined for none. Throws a 400 for one the agent can't take by itself. */
export function takenChoice(raw: unknown, choices: readonly Choice[]): Choice | undefined {
  if (raw === undefined || raw === null) return undefined;
  const c = choices.find((x) => x.value === raw);
  if (!c) throw new CommentRefusal(400, `choice must be one of: ${choices.map((x) => x.value).join(", ")}`);
  if (c.note || c.file || c.list || c.field) throw new CommentRefusal(400, `"${choiceText(c)}" needs a person's words, files or pick, so it can't be taken without them`);
  if (c.workRoles) throw new CommentRefusal(400, `"${choiceText(c)}" is for some work roles, so it can't be taken without a person who has one`);
  if (c.unavailable) throw new CommentRefusal(400, `"${choiceText(c)}" can't be picked: ${c.unavailable}`);
  return c;
}

/**
 * Closes a question nobody answered. `mine`: whether the service asking drives this agent. The caller has
 * checked that it may see the task. Returns the question, closed now or before.
 */
export function closeQuestion(app: App, taskId: string, questionId: string, mine: (agentId: string) => boolean, raw: { choice?: unknown; leftOpen?: unknown; took?: unknown }, at = now()): TaskComment {
  const { db } = app;
  table(db);
  const q = db.prepare("SELECT * FROM task_comments WHERE id = ? AND task_id = ? AND deleted_at IS NULL").get(questionId, taskId) as any;
  const choices = q ? storedChoices(q.choices) : null;
  if (!choices) throw new CommentRefusal(404, "no such question");
  if (q.author_type !== "agent" || !mine(q.author_id)) throw new CommentRefusal(403, "Only the service whose agent asked a question may close it");
  if (choices.some((c) => c.value === APPROVE)) throw new CommentRefusal(403, "An approval waits for a person: it can't be closed");
  if (raw.leftOpen !== undefined && raw.leftOpen !== null && typeof raw.leftOpen !== "boolean") throw new CommentRefusal(400, "leftOpen must be true or false");
  const taken = takenChoice(raw.choice, choices);
  if (raw.leftOpen === true && !taken) throw new CommentRefusal(400, "leftOpen goes with the choice that leaves it open");
  // what it took by itself, in its own words (questiontakes.ts): not once somebody began to answer
  const took = parseTook(db, taskId, raw.took, choices, !!storedPick(q.pick)?.many);
  if ((took || taken) && !q.closed && !answered(db, questionId)) mayTake(q.takes, at);
  const closed: Closed = { at, ...(taken ? { choice: taken.value } : {}), ...(raw.leftOpen === true ? { leftOpen: true as const } : {}), ...took };
  // one statement: it takes the question only while it has no answer and isn't closed
  const done = db
    .prepare("UPDATE task_comments SET closed = ? WHERE id = ? AND closed IS NULL AND deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM task_comments a WHERE a.answer_to = ?)")
    .run(JSON.stringify(closed), questionId, questionId);
  if (!Number(done.changes)) return stands(app, taskId, questionId, !!taken || !!took);
  if (openQuestionsOf(db, taskId) === 0) moveOnAnswer(app, taskId, null, at);
  return announce(app, taskId, questionId);
}

const answered = (db: DB, questionId: string) => !!db.prepare("SELECT 1 FROM task_comments WHERE answer_to = ?").get(questionId);

/** Nothing was closed: the question as it stands when it was closed before, a 409 when a person answered. */
function stands(app: App, taskId: string, questionId: string, takes: boolean): TaskComment {
  const q = commentsOf(app.db, taskId).find((c) => c.id === questionId)!;
  if (q.answer) throw new CommentRefusal(409, "A person answered this question first, so it wasn't closed", { answered: true });
  if (q.closed?.by && takes) throw new CommentRefusal(409, "Another question took this one's place, so nothing was taken", { replaced: true });
  return q;
}
