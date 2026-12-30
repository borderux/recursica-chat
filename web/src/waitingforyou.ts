// SPDX-License-Identifier: AGPL-3.0-only
// Whom each agent of a chat waits for, for the line at the top of the chat ("Now"): an agent with a card in
// Needs you isn't "ready", it waits for an answer. Pure, so the tests can run it.
import type { Task } from "./api.ts";
import { inNeedsYou } from "./needsyoucount.ts";
import { mayAnswer } from "./workroles.ts";
import { NEEDS_ANSWER } from "./questionlink.ts";

export interface Waits {
  taskId: string;
  /** "Needs your answer", or "Waiting for an answer" where only others may answer. */
  says: string;
}

/** The card each agent waits on: one this person may answer first, then the oldest. An agent with none isn't in it. */
export function agentsWaiting(tasks: Pick<Task, "id" | "status" | "archivedAt" | "assigneeType" | "assigneeId" | "openQuestion">[], mine: string[] | null): Map<string, Waits> {
  const out = new Map<string, Waits>();
  for (const t of [...tasks].sort((a, b) => (a.openQuestion?.at ?? 0) - (b.openQuestion?.at ?? 0))) {
    if (t.assigneeType !== "agent" || !inNeedsYou(t)) continue;
    const yours = mayAnswer({ workRoles: t.openQuestion?.roles }, mine);
    const had = out.get(t.assigneeId);
    if (!had || (yours && had.says !== YOU)) out.set(t.assigneeId, { taskId: t.id, says: yours ? YOU : "Waiting for an answer" });
  }
  return out;
}
const YOU = NEEDS_ANSWER;
