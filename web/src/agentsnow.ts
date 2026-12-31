// SPDX-License-Identifier: AGPL-3.0-only
// What an agent a service drives does in a chat now, for the line at the top: from the same clocks as its
// work bubble and its cards on the Board, so the three never say different things. Pure, so the tests can run it.
import { TURN } from "./workclock.ts";
import type { Message, Task } from "./api.ts";
import { nextStep, statusView, STOPPING, stopping } from "./agentvoice.ts";
import { inNeedsYou } from "./needsyoucount.ts";
import { began, goesOn, isChanging } from "./worklast.ts";
import type { WorkClock } from "./workclock.ts";

export interface Now {
  /** `on` is a sentence of its own, such as "Changing the layout", not a step's name. */
  says?: true;
  kind: "working" | "silent" | "next";
  /** What it works on, or "" when only the dots say that it works. */
  on: string;
  clock?: WorkClock;
}

/** A change asked for on a card that stays: its agent's own line and the time since the answer, not the step's before it. */
export function changeNow(from: number, task: Pick<Task, "title" | "work"> | undefined, status: Pick<Message, "meta"> | undefined): Now {
  const line = status && !status.meta.answered && !status.meta.waiting ? statusView(status.meta).line.replace(/\.\s*$/, "") : "";
  const work = task?.work;
  const clock: WorkClock | undefined = !work || !from ? undefined : work.since ? { worked: 0, since: Math.max(from, work.since) } : { worked: Math.max(0, (work.silent ?? from) - from), since: null, ...(work.silent ? { silent: work.silent } : {}) };
  return { kind: clock?.silent ? "silent" : "working", on: line || task?.title || "", says: true, clock };
}

/** A person stopped the agent's last work here, nobody has written since, and its service says that it still works. */
export function windsDown(agentId: string, msgs: Pick<Message, "kind" | "meta" | "ts" | "authorId" | "authorType">[], typing: boolean): boolean {
  const last = typing ? msgs.filter((m) => m.authorId === agentId && (m.kind as string) === "status").sort((a, b) => a.ts - b.ts).at(-1) : undefined;
  return last?.meta.stopped === true && !msgs.some((m) => m.authorType === "user" && m.ts > last.ts);
}

/**
 * Whether an agent waits for a person: a card of its waits for an answer, and nobody has written since its last
 * message. It types nothing then, whatever a sign from before still says. A message somebody wrote is read, and that shows.
 */
export function waitsForPerson(agentId: string, msgs: Pick<Message, "meta" | "ts" | "authorId" | "authorType">[], tasks: Pick<Task, "assigneeType" | "assigneeId" | "status" | "archivedAt" | "openQuestion">[]): boolean {
  if (!tasks.some((t) => t.assigneeType === "agent" && t.assigneeId === agentId && inNeedsYou(t) && t.openQuestion)) return false;
  const last = Math.max(0, ...msgs.filter((m) => m.authorId === agentId).map((m) => m.ts));
  return !msgs.some((m) => m.authorType === "user" && !m.meta?.answers && m.ts > last);
}

export function agentNow(
  agentId: string,
  msgs: Pick<Message, "id" | "kind" | "meta" | "ts" | "authorId" | "authorType">[],
  tasks: Pick<Task, "id" | "title" | "assigneeType" | "assigneeId" | "status" | "work" | "archivedAt" | "stopped" | "openQuestion">[],
  typing: boolean,
): Now | undefined {
  const works = msgs.filter((m) => m.authorId === agentId && goesOn(m)).sort((a, b) => began(b) - began(a));
  const change = msgs.findLast((m) => m.authorId === agentId && isChanging(m, tasks));
  if (change) return changeNow(Number(change.meta.changing), tasks.find((t) => t.id === change.meta.question?.taskId), works[0]);
  // a stop leaves its card at Working, for "Go on": nobody works on it until something begins after the stop
  const last = msgs.filter((m) => m.authorId === agentId && (m.kind as string) === "status").sort((a, b) => a.ts - b.ts).at(-1);
  const ended = last?.meta.stopped === true ? Math.max(last.ts, Number(last.meta.changedAt) || 0) : 0;
  const cards = tasks.filter((t) => t.assigneeType === "agent" && t.assigneeId === agentId && t.status === "working" && t.work && (t.work.since ?? t.work.silent ?? 0) >= ended);
  for (const m of works) {
    if (!(m.meta.clock as WorkClock).since || stopping(m.meta)) continue;
    const v = statusView(m.meta);
    const row = v.rows.find((r) => r.clock?.since);
    return { kind: "working", on: row?.name ?? v.line.replace(/\.\s*$/, ""), clock: row?.clock ?? m.meta.clock };
  }
  if (works.some((m) => stopping(m.meta)) || windsDown(agentId, msgs, typing)) return { kind: "working", on: STOPPING, says: true };
  const card = cards.find((t) => t.work!.since);
  if (card) return { kind: "working", on: card.title, clock: card.work };
  if (typing && !waitsForPerson(agentId, msgs, tasks)) return { kind: "working", on: "" };
  const quiet = works.find((m) => m.meta.clock.silent)?.meta.clock ?? cards.find((t) => t.work!.silent)?.work;
  if (quiet) return { kind: "silent", on: "", clock: quiet };
  if (tasks.some((t) => t.assigneeType === "agent" && t.assigneeId === agentId && t.status === "working" && t.work?.turn && !t.archivedAt) && !ended) return { kind: "next", on: TURN, says: true };
  // between two steps it isn't free: what comes next
  const asks = tasks.some((t) => t.assigneeType === "agent" && t.assigneeId === agentId && t.status === "needs_you");
  const next = works.map((m) => nextStep(m.meta, asks)).find(Boolean);
  return next ? { kind: "next", on: `Next: ${next}`, says: true } : undefined;
}
