// SPDX-License-Identifier: AGPL-3.0-only
// The plan group a message is about, by name, above its bubble, only while two or more groups are open in the chat: with
// one, everything is about it. A plan group (server/src/plangroups.ts) is open while a task of it is. A message
// says which by its plan, its question's task or `about` (POST /api/service/chats/:id/agent-messages).
import type { Message, Task } from "./api.ts";
import { groupOfPlan, groupOfTask, type PlanGroupInfo } from "./board.ts";
import { questionOf } from "./chatquestion.ts";

type T = Pick<Task, "id" | "planId" | "planGroupId" | "status" | "archivedAt">;

/** The open groups among these. */
export function openGroups(groups: PlanGroupInfo[], tasks: T[]): PlanGroupInfo[] {
  const open = new Set(tasks.filter((t) => t.status !== "done" && t.status !== "cancelled" && !t.archivedAt).map((t) => groupOfTask(groups, t)?.id));
  return groups.filter((g) => open.has(g.id));
}

/** The name to say above an agent's message, or "". */
export function groupAbove(m: Pick<Message, "kind" | "meta" | "authorType">, groups: PlanGroupInfo[], tasks: T[]): string {
  if (m.authorType !== "agent" || openGroups(groups, tasks).length < 2) return "";
  const about = m.meta?.about ?? questionOf(m.meta)?.taskId;
  const t = about ? tasks.find((x) => x.id === about) : undefined;
  return (t ? groupOfTask(groups, t) : groupOfPlan(groups, String(m.meta?.planId ?? "")))?.name ?? "";
}
