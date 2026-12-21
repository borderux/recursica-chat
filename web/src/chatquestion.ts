// SPDX-License-Identifier: AGPL-3.0-only
// What an agent's question in the chat shows (ui/chatquestion.tsx; the server: server/src/chatquestions.ts).
// Pure, so the tests can run it.
import type { Task, TaskComment } from "./api.ts";
import { waitingNote } from "./needsyou.ts";

/** A message's meta.question: the task, the question's comment when there is one, and the task's title. */
export interface ChatQuestionRef {
  taskId: string;
  commentId?: string;
  title: string;
}

/** The message's question, or undefined when its meta holds none it can show. */
export function questionOf(meta: Record<string, any> | null | undefined): ChatQuestionRef | undefined {
  const q = meta?.question;
  if (!q || typeof q !== "object" || typeof q.taskId !== "string" || !q.taskId) return undefined;
  return { taskId: q.taskId, ...(typeof q.commentId === "string" && q.commentId ? { commentId: q.commentId } : {}), title: typeof q.title === "string" ? q.title : "" };
}

/**
 * What shows under the message, as the task's window shows it:
 * - loading: the comments are loading;
 * - gone: the question was deleted, or isn't there;
 * - question: the question with its buttons, answered or not;
 * - note: the question answered with a choice that waits for the person's note, with no note yet;
 * - open: an open question, a comment with no choices or none named, while the task needs its person;
 * - none: an open question whose task has moved on, so nothing is asked any more.
 */
/**
 * The link to the card above the question: "Open the card "<title>"", with the title the card under it
 * shows, the question's own, so the two never differ. The message keeps the task's title from when it was
 * posted (meta.question.title), which can name the work otherwise, such as before a plan's rename: that one
 * is used only while the question isn't loaded, or has no title of its own.
 */
export function cardLinkText(ref: ChatQuestionRef, view: ChatQuestionView): string {
  const shown = "q" in view ? view.q.title?.trim() : "";
  const title = shown || ref.title.trim();
  return `Open the card${title ? ` "${title}"` : ""}`;
}

export type ChatQuestionView = { kind: "loading" } | { kind: "gone" } | { kind: "question"; q: TaskComment } | { kind: "note"; q: TaskComment } | { kind: "open" } | { kind: "none" };

export function chatQuestionView(ref: ChatQuestionRef, list: TaskComment[] | null, status: Task["status"] | undefined): ChatQuestionView {
  const open = (): ChatQuestionView => (status === undefined ? { kind: "loading" } : status === "needs_you" ? { kind: "open" } : { kind: "none" });
  if (!ref.commentId) return open();
  if (list === null) return { kind: "loading" };
  const q = list.find((c) => c.id === ref.commentId);
  if (!q || q.deleted) return { kind: "gone" };
  if (!q.choices?.length) return open();
  if (q.answer && waitingNote(list)?.id === q.id) return { kind: "note", q };
  return { kind: "question", q };
}
