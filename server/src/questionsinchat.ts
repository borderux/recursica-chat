// SPDX-License-Identifier: AGPL-3.0-only
// Every question an agent asks on a task reaches the task's chat too, not only the Board.
//
// - A service asks a question for an agent it drives (taskcomments.ts's POST
//   /api/service/tasks/:id/comments with choices). It usually says so in the chat with an agent message
//   that carries the question (chatquestions.ts), so people answer it there as on the card. Sometimes it
//   doesn't: a question on a one-task plan of its own, a question asked again, or a question the chat
//   only names in words. Then people find it only on the Board.
// - So the server looks once at each agent's question when it is QUESTION_GRACE_MS old. When no message
//   in the task's chat carries it (meta.question.commentId), the server posts one as the agent that
//   asked: an ordinary text message, "A question for you: <its title, or its first line>", carrying the
//   question as an agent message does. meta.reason is "question_in_chat". The grace leaves the service
//   time to post its own message first, in its own words, so a question shows in the chat once.
// - It skips a question that is answered, closed (questionclosed.ts) or deleted, one on a task that is done, canceled or archived,
//   one in an archived chat, and one whose agent is no longer in the chat.
// - A question after the first of a series asked one at a time (questionseries.ts) counts as carried when a
//   message carries an earlier question of it: that message shows the series' latest question.
// - Only while chat questions are on: with agent voice (agentvoice.ts's features). Off, nothing changes.
// - It looks every SWEEP_MS at the questions asked since its last look, so each is looked at once. At
//   start it looks back START_BACK_MS: a restart misses none, and an old question isn't posted late.
// - The message is stored and shown only, like an agent message: it wakes no one.
// - The CLI's post-open-questions (root only) posts, once, every open question asked before the grace
//   that no message carries yet, however old: for a database put back from a save, whose questions are
//   older than the look-back. The same function as the sweep does both (postOpenQuestions), with the
//   same rules and words. It prints counts only, never a question's text.
// - The CLI runs in a process of its own, beside the server's. So each question is checked and posted in
//   one write transaction (BEGIN IMMEDIATE): the second of the two to reach a question waits for the
//   first, then finds its message and skips it. A question never gets two messages.
import type { App } from "./app.ts";
import { now } from "./db.ts";
import { agentVoice } from "./agentvoice.ts";
import { keptIn } from "./questioncards.ts";
import { openQuestionsOf, table as taskCommentsTable } from "./taskcomments.ts";

export const QUESTION_GRACE_MS = 30_000;
export const SWEEP_MS = 10_000;
export const START_BACK_MS = 5 * 60_000;
export const MAX_LEAD = 300;
export const QUESTION_IN_CHAT = "question_in_chat";

/** The message's words: the question's title, else its first line without bold marks, cut at a word. */
export function questionLead(title: string | null | undefined, body: string): string {
  const first = (title?.trim() || body.split("\n").map((l) => l.trim()).find(Boolean) || "").replace(/\*\*/g, "").trim();
  if (first.length <= MAX_LEAD) return `A question for you: ${first}`;
  const cut = first.slice(0, MAX_LEAD - 1);
  const at = cut.lastIndexOf(" ");
  return `A question for you: ${(at > MAX_LEAD / 2 ? cut.slice(0, at) : cut).trimEnd()}…`;
}

export class QuestionsInChat {
  #app: App;
  #since: number;
  #timer: ReturnType<typeof setInterval> | null = null;
  constructor(app: App, at = now()) {
    this.#app = app;
    this.#since = at - START_BACK_MS;
  }
  start(): void {
    this.#timer = setInterval(() => {
      // a server shutting down has closed its database: nothing to look at
      if (!this.#app.db.isOpen) return this.stop();
      try {
        this.look();
      } catch (e) {
        console.error(`questions in the chat: ${(e as Error).message}`);
      }
    }, SWEEP_MS);
    this.#timer.unref?.();
  }
  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  /** One look at the questions asked since the last one, up to QUESTION_GRACE_MS before `at`: how many it posted. */
  look(at = now()): number {
    const upTo = at - QUESTION_GRACE_MS;
    if (upTo <= this.#since || !agentVoice()) return 0;
    const since = this.#since;
    this.#since = upTo;
    return postOpenQuestions(this.#app, since, upTo).posted;
  }
}

/** What one pass did with the questions it looked at: each is posted or skipped for one reason. */
export interface OpenQuestions {
  posted: number;
  /** a message in the chat carries it already */
  carried: number;
  answered: number;
  /** its task is done, canceled or archived */
  closed: number;
  /** its chat is archived */
  archivedChat: number;
  /** its agent is no longer in the chat */
  agentGone: number;
}

/**
 * Posts a message for each agent question asked after `since`, up to `upTo`, that is still open and
 * that no message in its chat carries. The sweep and the CLI's post-open-questions both run it.
 */
export function postOpenQuestions(app: App, since: number, upTo: number): OpenQuestions {
  const { db, svc } = app;
  const out: OpenQuestions = { posted: 0, carried: 0, answered: 0, closed: 0, archivedChat: 0, agentGone: 0 };
  // on a server that hasn't shown a task yet, the table still lacks the columns of questions
  taskCommentsTable(db);
  const rows = db
    .prepare(
      `SELECT c.id, c.task_id, c.author_id, c.body, c.title, c.series, c.choices, c.created_at, t.chat_id, t.title AS task_title,
         t.archived_at IS NOT NULL OR t.status IN ('done', 'cancelled') AS closed, ch.archived_at IS NOT NULL AS archived_chat,
         EXISTS (SELECT 1 FROM task_comments a WHERE a.answer_to = c.id) AS answered
       FROM task_comments c JOIN tasks t ON t.id = c.task_id JOIN chats ch ON ch.id = t.chat_id
       WHERE c.author_type = 'agent' AND c.choices IS NOT NULL AND c.deleted_at IS NULL AND c.closed IS NULL
         AND c.created_at > ? AND c.created_at <= ?
       ORDER BY c.created_at`,
    )
    .all(since, upTo) as any[];
  const carried = db.prepare(
    `SELECT 1 FROM messages m WHERE m.chat_id = ? AND m.ts >= ?
       AND CASE WHEN json_valid(m.meta) THEN json_extract(m.meta, '$.question.commentId') END = ?`,
  );
  const inPlace = (r: any) => !!keptIn(r.choices).replaces;
  const carriedSeries = db.prepare(
    `SELECT 1 FROM messages m JOIN task_comments q ON q.id = CASE WHEN json_valid(m.meta) THEN json_extract(m.meta, '$.question.commentId') END
       WHERE m.chat_id = ? AND q.task_id = ? AND json_extract(q.series, '$.id') = json_extract(?, '$.id')`,
  );
  for (const r of rows) {
    if (r.answered) out.answered++;
    else if (r.closed) out.closed++;
    else if (r.archived_chat) out.archivedChat++;
    else if (!svc.isMember(r.chat_id, "agent", r.author_id)) out.agentGone++;
    else {
      // checked and posted in one write transaction: a second process (the server's sweep, or the CLI)
      // waits here, then finds this message
      db.exec("BEGIN IMMEDIATE");
      try {
        // one that took another's place stands in its older message (questionstays.ts)
        if (carried.get(r.chat_id, inPlace(r) ? 0 : r.created_at, r.id) || (r.series && carriedSeries.get(r.chat_id, r.task_id, r.series))) out.carried++;
        else {
          svc.insertMessage({
            chatId: r.chat_id,
            authorType: "agent",
            authorId: r.author_id,
            kind: "text",
            body: questionLead(r.title, r.body),
            meta: { question: { taskId: r.task_id, commentId: r.id, title: r.task_title }, reason: QUESTION_IN_CHAT },
          });
          out.posted++;
        }
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    }
  }
  return out;
}

/**
 * The CLI's post-open-questions: every open question asked before the grace, however old. A newer one
 * is the server's sweep's, which looks at it once it is QUESTION_GRACE_MS old. Returns the line to
 * print: counts only, never a question's text.
 */
export function postOpenQuestionsNow(app: App, at = now()): string {
  if (!agentVoice()) return "posted 0; agent voice is off, so questions stay on the Board only";
  const upTo = at - QUESTION_GRACE_MS;
  // every question since the first: created_at is a time in milliseconds, never 0
  const n = postOpenQuestions(app, 0, upTo);
  const recent = (app.db.prepare("SELECT COUNT(*) AS n FROM task_comments WHERE author_type = 'agent' AND choices IS NOT NULL AND deleted_at IS NULL AND created_at > ?").get(upTo) as any).n;
  const skipped = n.carried + n.answered + n.closed + n.archivedChat + n.agentGone + recent;
  return (
    `posted ${n.posted}; skipped ${skipped}: ${n.carried} already in the chat, ${n.answered} answered, ${n.closed} on a task done, canceled or archived, ` +
    `${n.archivedChat} in an archived chat, ${n.agentGone} whose agent left the chat, ${recent} asked in the last ${QUESTION_GRACE_MS / 1000} seconds`
  );
}
