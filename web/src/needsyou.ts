// SPDX-License-Identifier: AGPL-3.0-only
// What the yellow "needs you" box of a task's window shows (screens/BoardTask.tsx): the question with
// buttons that waits on the task; a note box when an answer waits for the person's note; the free-text
// Answer box only when the agent asked an open question. Pure, so the tests can run it.
// With work roles (workroles.ts), a waiting question this person may answer comes before one for roles
// they don't hold.
import type { TaskComment } from "./api.ts";

/**
 * The first question still waiting for an answer, oldest first: one with choices, not answered, not
 * closed (questionclosed.ts), not deleted. One this person may answer (`mine`, for work roles) first, then any.
 */
export const openQuestion = (list: TaskComment[] | null, mine: (q: TaskComment) => boolean = () => true): TaskComment | undefined => {
  const waiting = list?.filter((c) => !c.deleted && !!c.choices?.length && !c.answer && !c.closed) ?? [];
  return waiting.find(mine) ?? waiting[0];
};

/** The latest question on the task, not deleted, answered or not. */
const latestQuestion = (list: TaskComment[]) => [...list].reverse().find((c) => !c.deleted && !!c.choices?.length);

/** Where a question's answer sits in the list: its answer comment, else the question itself. */
const answerAt = (list: TaskComment[], q: TaskComment) => {
  // its newest: a question may be answered again (questionpick.ts)
  const k = list.findLastIndex((c) => c.answerTo === q.id);
  return k >= 0 ? k : list.indexOf(q);
};

/**
 * The question whose answer waits for a note: the latest question, answered with a choice marked
 * `note`, with no comment from a person after the answer. The person's next comment is the note, and
 * the task goes on (server/src/taskanswered.ts).
 */
export function waitingNote(list: TaskComment[] | null): TaskComment | undefined {
  if (!list) return undefined;
  const q = latestQuestion(list);
  const a = q?.answer;
  if (!q || !a || !q.choices?.find((c) => c.value === a.choice)?.note) return undefined;
  const after = list.slice(answerAt(list, q) + 1);
  return after.some((c) => c.author.type === "user" && !c.deleted && !c.answerTo && !c.choices?.length) ? undefined : q;
}

/**
 * The box's content. `list`: the task's comments, null while they load.
 * - a question waits: that question, with its buttons;
 * - comments loading: nothing yet, never the Answer box;
 * - an answer waits for its note: the note box, `note` the question answered;
 * - the latest question is answered or closed and the agent wrote nothing since: that question, as it ended, and no
 *   free-text box, since the agent asked nothing open;
 * - otherwise (no question at all, or the agent wrote a comment after the last answer): the Answer box,
 *   for an open question.
 */
export function needsYouBox(list: TaskComment[] | null, mine?: (q: TaskComment) => boolean): { question: TaskComment } | { note: TaskComment } | { answerBox: true } | null {
  const open = openQuestion(list, mine);
  if (open) return { question: open };
  if (list === null) return null;
  const note = waitingNote(list);
  if (note) return { note };
  const last = latestQuestion(list);
  if (last?.answer || last?.closed) {
    const after = list.slice(answerAt(list, last) + 1);
    if (!after.some((c) => c.author.type === "agent" && !c.deleted && !c.choices?.length)) return { question: last };
  }
  return { answerBox: true };
}
