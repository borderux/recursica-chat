// SPDX-License-Identifier: AGPL-3.0-only
// What the yellow "needs you" box of a task's window shows (screens/BoardTask.tsx): the question with
// buttons that waits on the task, or, once answered, that same question while the agent works on its
// next one; the free-text Answer box only when no question is there. Pure, so the tests can run it.
import type { TaskComment } from "./api.ts";

const isQuestion = (c: TaskComment) => !c.deleted && !!c.choices?.length;

/** The first question still waiting for an answer, oldest first: one with choices, not answered, not deleted. */
export const openQuestion = (list: TaskComment[] | null): TaskComment | undefined => list?.find((c) => isQuestion(c) && !c.answer);

/**
 * The question just answered, while the agent works out what comes next: the task's latest question with
 * choices, answered, and nothing from an agent since the answer. Found from the comments alone, so it is
 * the same when the window closes and opens again between two questions.
 */
export function answeredLast(list: TaskComment[] | null): TaskComment | undefined {
  const last = list?.filter(isQuestion).at(-1);
  if (!last?.answer) return undefined;
  const at = last.answer.at;
  return list!.some((c) => !c.deleted && c.author.type === "agent" && c.createdAt > at) ? undefined : last;
}

/**
 * The box's content. `list`: the task's comments, null while they load. `shown`: the question the box
 * showed before, if any. `waiting`: the task's own count says a question waits (Task.openQuestions).
 * `failed`: the comments couldn't load.
 * - a question waits: that question;
 * - the one shown before is answered now: still that question, under "Answered by";
 * - the latest question is answered and the agent hasn't spoken since: that question, under "Answered
 *   by", with a note that the next one is on its way (the window opened again between two questions);
 * - comments loading: nothing yet, never the Answer box, since a question may be there; if they couldn't
 *   load, the Answer box, unless the task's count says a question waits;
 * - otherwise: the Answer box.
 */
export function needsYouBox(list: TaskComment[] | null, shown: string, waiting: boolean, failed = false): { question: TaskComment } | { answerBox: true } | null {
  const open = openQuestion(list);
  if (open) return { question: open };
  if (list === null) return failed && !waiting ? { answerBox: true } : null;
  const before = shown ? list.find((c) => c.id === shown && !c.deleted) : undefined;
  if (before) return { question: before };
  const last = answeredLast(list);
  if (last) return { question: last };
  return { answerBox: true };
}
