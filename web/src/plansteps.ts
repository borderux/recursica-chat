// SPDX-License-Identifier: AGPL-3.0-only
// A task list's tasks as its card in the chat shows them (ui/plancard.tsx): what is open first, a waiting
// question before the rest, and the finished ones apart, as one line.
import type { Task } from "./api.ts";

type Step = Pick<Task, "status">;
const isFinished = (t: Step) => t.status === "done" || t.status === "cancelled";
const rank = (t: Step) => (t.status === "needs_you" ? 0 : t.status === "working" || t.status === "checking" ? 1 : 2);

export function planSteps<T extends Step>(steps: T[]): { open: T[]; finished: T[] } {
  return { open: steps.filter((t) => !isFinished(t)).sort((a, b) => rank(a) - rank(b)), finished: steps.filter(isFinished) };
}

/** "2 done", "1 canceled" or "2 done, 1 canceled". */
export function finishedLine(finished: Step[]): string {
  const done = finished.filter((t) => t.status === "done").length;
  const off = finished.length - done;
  return [done ? `${done} done` : "", off ? `${off} canceled` : ""].filter(Boolean).join(", ");
}
