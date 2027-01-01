// SPDX-License-Identifier: AGPL-3.0-only
// A question its agent closed because nobody answered it in time (the server: server/src/questionclosed.ts;
// the card: ui/questionclosed.tsx). It names no person: nobody answered. Pure, so the tests can run it.
import type { Message, TaskComment } from "./api.ts";
import { questionOf } from "./chatquestion.ts";
import { decidedSentence, ended, questionLine } from "./answersentence.ts";
import { choiceText } from "./questionmenus.ts";

type Closing = Pick<TaskComment, "title" | "body" | "choices" | "closed">;

/** Another question took its place (server/src/questionreplaced.ts). */
export const NEWER = "A newer version took its place";

const NOBODY = "Nobody answered in time, so this";
const takenOf = (q: Closing) => q.choices?.find((c) => c.value === q.closed?.choice);

/** The line under a closed question's choices; "" while it isn't closed. */
export function closedWords(q: Closing): string {
  if (!q.closed) return "";
  if (q.closed.text) return q.closed.text; // its agent said what it took (questiontakes.ts)
  if (q.closed.by) return `${NEWER}.`;
  if (q.closed.leftOpen) return `${NOBODY} is still open.`;
  return takenOf(q) ? `${NOBODY} was taken. To change it, write it in the chat.` : `${NOBODY} question is closed.`;
}

/** The same in the record of a task's questions, up to its time: what was taken, then that nobody answered. */
export function closedLead(q: Closing): string {
  if (q.closed?.text) return `${ended(questionLine(q))} ${q.closed.text.replace(/\.$/, "")}`;
  if (q.closed?.by) return `${ended(questionLine(q))} ${NEWER}`;
  const c = takenOf(q);
  if (!c) {
    const asked = questionLine(q);
    return `${asked}${/[.!?]$/.test(asked) ? "" : "."} Nobody answered in time`;
  }
  return `${decidedSentence({ question: questionLine(q), label: choiceText(c), decided: c.decided })} ${q.closed?.leftOpen ? "Nobody answered in time" : `${NOBODY} was taken`}`;
}

/** The whole of it as one line, for the chat. */
export const closedLine = (q: Closing): string => q.closed?.text ?? `${closedLead(q)}.${takenOf(q) && !q.closed?.leftOpen ? " To change it, write it in the chat." : ""}`;

/** In the chat, under the question that stands there whole: why nobody can answer it any more. */
export function closedInChat(q: Closing, newer: boolean): string {
  const c = takenOf(q);
  if (c && !q.closed?.leftOpen) return `Nobody answered in time, so "${choiceText(c)}" was taken. To change it, write it in the chat.`;
  if (q.closed?.leftOpen) return closedWords(q);
  if (q.closed?.by) return newer ? "A newer one is below." : `${NEWER}.`;
  return newer ? "A newer one is below." : "This question is closed. Nobody answered it.";
}

/** Whether its agent asked another question on the task after this one, and the chat shows it. */
export const newerBelow = (q: Pick<TaskComment, "id" | "createdAt" | "author">, list: TaskComment[] | null, msgs: Pick<Message, "meta">[]): boolean =>
  !!list?.some((c) => c.id !== q.id && !!c.choices && !c.deleted && c.author.id === q.author.id && c.createdAt > q.createdAt && msgs.some((m) => questionOf(m.meta)?.commentId === c.id));

/** The most choices the closed card shows as rows; with more, only the one taken, and the rest folded away. */
export const CLOSED_ROWS = 6;
