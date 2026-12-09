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
// - It skips a question that is answered or deleted, one on a task that is done, cancelled or archived,
//   one in an archived chat, and one whose agent is no longer in the chat.
// - Only while chat questions are on: with agent voice (agentvoice.ts's features). Off, nothing changes.
// - It looks every SWEEP_MS at the questions asked since its last look, so each is looked at once. At
//   start it looks back START_BACK_MS: a restart misses none, and an old question isn't posted late.
// - The message is stored and shown only, like an agent message: it wakes no one.
import type { App } from "./app.ts";
import { now } from "./db.ts";
import { agentVoice } from "./agentvoice.ts";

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
    const { db, svc } = this.#app;
    const since = this.#since;
    this.#since = upTo;
    // no question was ever asked on this server: the table comes with the first comment
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'task_comments'").get()) return 0;
    const rows = db
      .prepare(
        `SELECT c.id, c.task_id, c.author_id, c.body, c.title, t.chat_id, t.title AS task_title
         FROM task_comments c JOIN tasks t ON t.id = c.task_id JOIN chats ch ON ch.id = t.chat_id
         WHERE c.author_type = 'agent' AND c.choices IS NOT NULL AND c.deleted_at IS NULL
           AND c.created_at > ? AND c.created_at <= ?
           AND t.archived_at IS NULL AND t.status NOT IN ('done', 'cancelled') AND ch.archived_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM task_comments a WHERE a.answer_to = c.id)
           AND NOT EXISTS (
             SELECT 1 FROM messages m WHERE m.chat_id = t.chat_id AND m.ts >= c.created_at
               AND CASE WHEN json_valid(m.meta) THEN json_extract(m.meta, '$.question.commentId') END = c.id
           )
         ORDER BY c.created_at`,
      )
      .all(since, upTo) as any[];
    let posted = 0;
    for (const r of rows) {
      if (!svc.isMember(r.chat_id, "agent", r.author_id)) continue;
      svc.insertMessage({
        chatId: r.chat_id,
        authorType: "agent",
        authorId: r.author_id,
        kind: "text",
        body: questionLead(r.title, r.body),
        meta: { question: { taskId: r.task_id, commentId: r.id, title: r.task_title }, reason: QUESTION_IN_CHAT },
      });
      posted++;
    }
    return posted;
  }
}
