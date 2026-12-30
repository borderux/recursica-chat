// SPDX-License-Identifier: AGPL-3.0-only
// Where an agent's work stands in the chat (server/src/workclock.ts keeps the place of finished work):
// - work that goes on is always last, however long ago it began: a new message from anyone goes above it;
// - two agents' works are both at the end, in the order they began, whatever changes in them;
// - every question that waits for an answer comes after them, in the order they were asked: a person has to do
//   something. Once answered it stands directly above its answer (server/src/answerbubble.ts);
// - work that ended stands where the chat ended then, by its `ts`, and never moves.
// Pure, so the tests can run it.
import type { Message, Task } from "./api.ts";
import { agentVoiceOn } from "./agentvoice.ts";
import { questionOf } from "./chatquestion.ts";

type M = Pick<Message, "id" | "kind" | "meta" | "ts" | "authorType" | "authorId">;
type T = Pick<Task, "id" | "status" | "archivedAt" | "stopped" | "openQuestion">;

/** Whether a message is an agent's work that goes on: it isn't done, and didn't stop for good because its agent went silent. */
export const goesOn = (m: Pick<M, "kind" | "meta">): boolean => agentVoiceOn() && (m.kind as string) === "status" && !!m.meta?.clock && m.meta.done !== true && !m.meta.parked;

/** When a status message's work began. */
export const began = (m: Pick<M, "ts" | "meta">): number => Number(m.meta?.startedAt) || m.ts;

/** The messages that carry a question waiting for an answer, oldest first: one for each card. */
export function openQuestions<X extends M>(msgs: X[], tasks: T[]): X[] {
  const open = new Set<X>();
  for (const t of tasks) {
    if (t.status !== "needs_you" || t.archivedAt || t.stopped || !t.openQuestion) continue;
    const of = msgs.filter((m) => m.authorType === "agent" && questionOf(m.meta)?.taskId === t.id && questionOf(m.meta)?.commentId);
    const m = of.filter((x) => questionOf(x.meta)?.commentId === t.openQuestion!.id).at(-1) ?? of.at(-1);
    if (m) open.add(m);
  }
  return [...open].sort((a, b) => a.ts - b.ts);
}

/** Whether a card stays where it is while its agent makes the change asked for on it (server/src/questionstays.ts). */
export const isChanging = (m: Pick<M, "meta">, tasks: T[]): boolean => {
  if (!agentVoiceOn() || !m.meta?.changing) return false;
  const t = tasks.find((x) => x.id === questionOf(m.meta)?.taskId);
  return t?.status === "working" && !t.stopped && !t.archivedAt;
};

/**
 * The chat's messages in the order they show, and the ones that stand away from their time. A card that is
 * being changed is last, and shows its agent's work itself: that agent's work bubble isn't shown beside it.
 */
export function inOrder<X extends M>(msgs: X[], tasks: T[]): { list: X[]; moved: Set<string> } {
  const changing = msgs.filter((m) => isChanging(m, tasks));
  const onCard = new Set(msgs.filter((m) => goesOn(m) && changing.some((c) => c.authorId === m.authorId)).map((m) => m.id));
  const work = msgs.filter((m) => goesOn(m) && !onCard.has(m.id)).sort((a, b) => began(a) - began(b) || (a.id < b.id ? -1 : 1));
  const asks = [...openQuestions(msgs, tasks), ...changing];
  const moved = new Set([...work, ...asks].map((m) => m.id));
  return { list: [...msgs.filter((m) => !moved.has(m.id) && !onCard.has(m.id)), ...work, ...asks], moved };
}

/** The messages after one came or changed: its place is its time's. */
export function withMessage<X extends { id: string; ts: number }>(list: X[], m: X): X[] {
  const at = list.findIndex((x) => x.id === m.id);
  if (at >= 0 && list[at].ts === m.ts) return list.map((x) => (x.id === m.id ? m : x));
  return [...list.filter((x) => x.id !== m.id), m].sort((a, b) => a.ts - b.ts);
}
