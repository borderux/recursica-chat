// SPDX-License-Identifier: AGPL-3.0-only
// A question its agent closed because nobody answered it in time (the server: server/src/questionclosed.ts;
// the card: ui/questionclosed.tsx). It names no person: nobody answered. Pure, so the tests can run it.
import type { TaskComment } from "./api.ts";
import { decidedSentence, questionLine } from "./answersentence.ts";
import { choiceText } from "./questionmenus.ts";
import { passedTo, passedWords } from "./questionpassing.ts";

type Closing = Pick<TaskComment, "title" | "body" | "choices" | "closed" | "passedOn">;

const NOBODY = "Nobody answered in time, so this";
const takenOf = (q: Closing) => q.choices?.find((c) => c.value === q.closed?.choice);

/** The line under a closed question's choices; "" while it isn't closed. */
export function closedWords(q: Closing): string {
  if (!q.closed) return "";
  if (q.passedOn) return passedWords(q); // a person passed it on, so it isn't that nobody answered
  if (q.closed.leftOpen) return `${NOBODY} is still open.`;
  return takenOf(q) ? `${NOBODY} was taken. To change it, write it in the chat.` : `${NOBODY} question is closed.`;
}

/** The same in the record of a task's questions, up to its time: what was taken, then that nobody answered. */
export function closedLead(q: Closing): string {
  const c = takenOf(q);
  if (!c || q.passedOn) {
    const asked = questionLine(q);
    return `${asked}${/[.!?]$/.test(asked) ? "" : "."} ${q.passedOn ? `${c && !q.closed?.leftOpen ? `For now: ${choiceText(c)}. ` : ""}${passedTo(q)}` : "Nobody answered in time"}`;
  }
  return `${decidedSentence({ question: questionLine(q), label: choiceText(c), decided: c.decided })} ${q.closed?.leftOpen ? "Nobody answered in time" : `${NOBODY} was taken`}`;
}

/** The most choices the closed card shows as rows; with more, only the one taken, and the rest folded away. */
export const CLOSED_ROWS = 6;
