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
// - The question moves with its first answer: the last message that carries it stands directly above the person's.
//   meta.askedAt keeps when it was said, so a question somebody has read doesn't count as unread again.
// - A service never gets it, neither with the chat's messages nor on its socket (drivenagents.ts): it has
//   the answer itself, and "Go ahead" on a button isn't something the person wrote.
import type { App } from "./app.ts";
import { settle } from "./workclock.ts";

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

/** Moves a question to the end of its chat, where its answer comes next. Once: a later answer to it changes nothing. */
export function bringQuestion(app: App, chatId: string, taskId: string, questionId: string): void {
  const said = app.db.prepare("SELECT 1 FROM messages m WHERE m.chat_id = ? AND CASE WHEN json_valid(m.meta) THEN json_extract(m.meta, '$.answers.commentId') END = ? LIMIT 1").get(chatId, questionId);
  const mid = said ? undefined : (app.db.prepare(`SELECT m.id ${CARRIES} ORDER BY m.ts DESC LIMIT 1`).get(chatId, taskId, questionId, questionId) as { id: string } | undefined)?.id;
  const m = mid && app.svc.message(mid);
  if (!m) return;
  settle(app.db, m);
  app.svc.updateMessageMeta(m.id, { askedAt: m.meta.askedAt ?? m.ts });
}

const CARRIES = `FROM messages m JOIN task_comments q ON q.id = CASE WHEN json_valid(m.meta) THEN json_extract(m.meta, '$.question.commentId') END
         WHERE m.chat_id = ? AND q.task_id = ? AND (q.id = ? OR (q.series IS NOT NULL AND json_extract(q.series, '$.id') = (SELECT json_extract(x.series, '$.id') FROM task_comments x WHERE x.id = ?)))`;
/** Whether a message in the task's chat carries this question, or an earlier one of its series (questionseries.ts). */
export function questionInChat(app: App, chatId: string, taskId: string, questionId: string): boolean {
  return !!app.db.prepare(`SELECT 1 ${CARRIES} LIMIT 1`).get(chatId, taskId, questionId, questionId);
}
