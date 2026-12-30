// SPDX-License-Identifier: AGPL-3.0-only
// What a person answers with a button stands in the chat as their own message, like one they typed: their own
// words, or the button's when they wrote none, and the names of files they sent.
//
// - It's an ordinary text message by the person, with meta.answers: { taskId, commentId } for a question
//   (taskcomments.ts), with its title as `asked` when it is one of a series that shows in one place
//   (questionseries.ts), or { messageId } for a button under an agent's message (messagebuttons.ts).
// - It is stored and shown only: it wakes no one, starts nothing, and no @name in it calls anybody.
// - A question's answer gets one only when a message in the task's chat carries that question, so it never
//   stands there without what it answers.
// - A service never gets it, neither with the chat's messages nor on its socket (drivenagents.ts): it has
//   the answer itself, and "Go ahead" on a button isn't something the person wrote.
import type { App } from "./app.ts";

type Meta = { meta?: Record<string, any> | null };
/** Whether a message is a person's answer with a button. */
export const answersSomething = (m: Meta): boolean => !!m.meta?.answers;

const MAX_BUBBLE = 4000;

/** Puts the answer in the chat as the person's message. */
export function sayAnswer(app: App, chatId: string, userId: string, text: string, answers: Record<string, string>): void {
  const body = text.trim().slice(0, MAX_BUBBLE);
  if (!body) return;
  const m = app.svc.insertMessage({ chatId, authorType: "user", authorId: userId, kind: "text", body, meta: { answers } });
  // their own words are read: nothing before them is new to the person either
  app.svc.markRead(m.chatId, userId);
}

/** Whether a message in the task's chat carries this question, or an earlier one of its series (questionseries.ts). */
export function questionInChat(app: App, chatId: string, taskId: string, questionId: string): boolean {
  return !!app.db
    .prepare(
      `SELECT 1 FROM messages m JOIN task_comments q ON q.id = CASE WHEN json_valid(m.meta) THEN json_extract(m.meta, '$.question.commentId') END
         WHERE m.chat_id = ? AND q.task_id = ? AND (q.id = ? OR (q.series IS NOT NULL AND json_extract(q.series, '$.id') = (SELECT json_extract(x.series, '$.id') FROM task_comments x WHERE x.id = ?))) LIMIT 1`,
    )
    .get(chatId, taskId, questionId, questionId);
}
