// SPDX-License-Identifier: AGPL-3.0-only
// What the yellow "needs you" box of a task's window shows (screens/BoardTask.tsx): the question with
// buttons that waits on the task, or, once answered, that same question until the agent moves the task
// on; the free-text Answer box only when no question is there. Pure, so the tests can run it.
// With work roles (workroles.ts), a waiting question this person may answer comes before one for roles
// they don't hold.
import type { TaskComment } from "./api.ts";

/**
 * The first question still waiting for an answer, oldest first: one with choices, not answered, not
 * deleted. One this person may answer (`mine`, for work roles) first, then any.
 */
export const openQuestion = (list: TaskComment[] | null, mine: (q: TaskComment) => boolean = () => true): TaskComment | undefined => {
  const waiting = list?.filter((c) => !c.deleted && !!c.choices?.length && !c.answer) ?? [];
  return waiting.find(mine) ?? waiting[0];
};

/**
 * The box's content. `list`: the task's comments, null while they load. `shown`: the question the box
 * showed before, if any. `waiting`: the task's own count says a question waits (Task.openQuestions).
 * - a question waits: that question;
 * - the one shown before is answered now: still that question, under "Answered by";
 * - comments loading while a question waits: nothing yet, never the Answer box;
 * - otherwise: the Answer box.
 */
export function needsYouBox(list: TaskComment[] | null, shown: string, waiting: boolean, mine?: (q: TaskComment) => boolean): { question: TaskComment } | { answerBox: true } | null {
  const open = openQuestion(list, mine);
  if (open) return { question: open };
  const before = shown ? list?.find((c) => c.id === shown && !c.deleted) : undefined;
  if (before) return { question: before };
  if (list === null && waiting) return null;
  return { answerBox: true };
}
