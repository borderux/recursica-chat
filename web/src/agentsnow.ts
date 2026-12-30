// SPDX-License-Identifier: AGPL-3.0-only
// What an agent a service drives does in a chat now, for the line at the top: from the same clocks as its
// work bubble and its cards on the Board, so the three never say different things. Pure, so the tests can run it.
import type { Message, Task } from "./api.ts";
import { statusView } from "./agentvoice.ts";
import { began, goesOn } from "./worklast.ts";
import type { WorkClock } from "./workclock.ts";

export interface Now {
  kind: "working" | "silent";
  /** What it works on, or "" when only the dots say that it works. */
  on: string;
  clock?: WorkClock;
}

export function agentNow(
  agentId: string,
  msgs: Pick<Message, "id" | "kind" | "meta" | "ts" | "authorId">[],
  tasks: Pick<Task, "title" | "assigneeType" | "assigneeId" | "status" | "work">[],
  typing: boolean,
): Now | undefined {
  const works = msgs.filter((m) => m.authorId === agentId && goesOn(m)).sort((a, b) => began(b) - began(a));
  const cards = tasks.filter((t) => t.assigneeType === "agent" && t.assigneeId === agentId && t.status === "working" && t.work);
  for (const m of works) {
    if (!(m.meta.clock as WorkClock).since) continue;
    const v = statusView(m.meta);
    const row = v.rows.find((r) => r.clock?.since);
    return { kind: "working", on: row?.name ?? v.line.replace(/\.\s*$/, ""), clock: row?.clock ?? m.meta.clock };
  }
  const card = cards.find((t) => t.work!.since);
  if (card) return { kind: "working", on: card.title, clock: card.work };
  if (typing) return { kind: "working", on: "" };
  const quiet = works.find((m) => m.meta.clock.silent)?.meta.clock ?? cards.find((t) => t.work!.silent)?.work;
  return quiet ? { kind: "silent", on: "", clock: quiet } : undefined;
}
