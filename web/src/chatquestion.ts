// SPDX-License-Identifier: AGPL-3.0-only
// What an agent's question in the chat shows (ui/chatquestion.tsx; the server: server/src/chatquestions.ts).
// Pure, so the tests can run it.
import type { Task, TaskComment } from "./api.ts";
import { waitingNote } from "./needsyou.ts";
import { shownInPlace } from "./questionseries.ts";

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
export type ChatQuestionView = { kind: "loading" } | { kind: "gone" } | { kind: "question"; q: TaskComment } | { kind: "note"; q: TaskComment } | { kind: "open" } | { kind: "none" };

/** Whether a person answered it in words of their own: the card is over then, and what comes next is below it. */
export const inWords = (q: Pick<TaskComment, "answer" | "choices">): boolean => !!q.answer && (q.answer.choice === "own" || !!q.choices?.find((c) => c.value === q.answer!.choice)?.note);

/**
 * Whether an answered question's card stays while its agent makes the change asked for (server/src/questionstays.ts).
 * `changing`: its message says so. Right after the press the task is at Needs you for a moment still.
 */
export function staysFor(q: TaskComment, list: TaskComment[] | null, status: Task["status"] | undefined, changing: boolean): boolean {
  if (!q.stays || !q.answer || inWords(q) || q.answer.choice === "approve" || q.choices?.find((c) => c.value === q.answer!.choice)?.ends) return false;
  if (status === "working") return changing;
  return status === "needs_you" && !list?.some((c) => c.id !== q.id && !!c.choices && !c.answer && !c.closed && !c.deleted);
}

/** `carried`: the questions the chat's messages carry: each of them shows in its own message. */
export function chatQuestionView(ref: ChatQuestionRef, list: TaskComment[] | null, status: Task["status"] | undefined, carried: ReadonlySet<string> = new Set()): ChatQuestionView {
  const open = (): ChatQuestionView => (status === undefined ? { kind: "loading" } : status === "needs_you" ? { kind: "open" } : { kind: "none" });
  if (!ref.commentId) return open();
  if (list === null) return { kind: "loading" };
  let asked = list.find((c) => c.id === ref.commentId);
  // the one that took its place, if one did (server/src/questionstays.ts)
  for (let next = asked; next && (next === asked || !carried.has(next.id)); next = inWords(asked) ? undefined : list.find((c) => c.replaces === asked!.id && !c.deleted)) asked = next;
  // a series asked one at a time, from before each had a message of its own: its latest question shows in the first one's place
  const later = asked && shownInPlace(asked, list);
  const q = later && carried.has(later.id) ? asked : later;
  if (!q || q.deleted) return { kind: "gone" };
  if (!q.choices) return open(); // with none for this person it's a question still (server/src/choiceroles.ts)
  if (q.answer && waitingNote(list)?.id === q.id) return { kind: "note", q };
  return { kind: "question", q };
}
