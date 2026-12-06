// SPDX-License-Identifier: AGPL-3.0-only
// A question in the chat: an agent's message (agentvoice.ts's POST /api/service/chats/:id/agent-messages)
// may carry the question it asked on a task, so people answer it where they read it.
//
// - The message's `question` is { taskId, commentId? }: a task in the message's chat, not archived, and,
//   with commentId, a comment on that task by the agent the message is from, not deleted. A comment with
//   choices is a question with buttons; one without is an open question. With no commentId the agent
//   asks on the task in words, an open question too.
// - Stored as the message's meta.question { taskId, commentId?, title }: title is the task's title when
//   the message is posted, for the link to the card.
// - The web app (web/src/ui/chatquestion.tsx) shows the link to the card, and under it the question as
//   the task's window shows it, live: its buttons, then the note box when the choice waits for a note, or
//   the answer box for an open question. A click answers through the task's own route (taskcomments.ts's
//   POST /api/tasks/:id/comments/:cid/answer), so the chat and the card hold one answer: the first one
//   counts, both show it, and the task leaves Needs you at once (taskanswered.ts).
// - Nothing else changes: the message is stored and shown only, and wakes no one.
import type { App } from "./app.ts";
import { commentsOf } from "./taskcomments.ts";

/** What a message keeps of the question it carries. */
export interface ChatQuestion {
  taskId: string;
  commentId?: string;
  title: string;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The question a message by `agentId` in `chatId` may carry, checked; or the reason it can't, as a 400.
 * `raw` is the request's `question`.
 */
export function chatQuestion(app: App, chatId: string, agentId: string, raw: unknown): ChatQuestion | { refused: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { refused: "question must be { taskId, commentId? }" };
  const { taskId, commentId, ...rest } = raw as Record<string, unknown>;
  if (Object.keys(rest).length) return { refused: "question takes taskId and commentId only" };
  if (typeof taskId !== "string" || !ID.test(taskId)) return { refused: "question.taskId must be a task's id" };
  const t = app.svc.task(taskId);
  if (!t || t.chatId !== chatId || t.archivedAt) return { refused: "question.taskId isn't a task in this chat" };
  if (commentId === undefined) return { taskId, title: t.title };
  if (typeof commentId !== "string" || !ID.test(commentId)) return { refused: "question.commentId must be a comment's id" };
  const c = commentsOf(app.db, taskId).find((x) => x.id === commentId);
  if (!c || c.deleted || c.answerTo) return { refused: "question.commentId isn't a question on that task" };
  if (c.author.type !== "agent" || c.author.id !== agentId) return { refused: "question.commentId isn't the agent's own question" };
  return { taskId, commentId, title: t.title };
}
