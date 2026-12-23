// SPDX-License-Identifier: AGPL-3.0-only
// The order of a column's cards (screens/Board.tsx). Sorted by the last change alone, a plan group's cards
// stood upside down: its steps are made together, so the one touched last stood on top, "Approve the
// brief" above "Write the brief".
//
// The plan groups, and the plans and tasks in none, keep that order: the one with the newest change in the
// column comes first. Inside one, the cards stand in the order of the work: its plans as they started,
// then each plan's steps as they were made.
import type { Task } from "./api.ts";
import { groupOfTask, type PlanGroupInfo, type PlanInfo } from "./board.ts";

type Card = Pick<Task, "id" | "planId" | "planGroupId" | "createdAt" | "updatedAt">;

/** A column's cards in order. `cards` come in the order they were made (server/src/services.ts tasks). */
export function workOrder<T extends Card>(cards: readonly T[], groups: PlanGroupInfo[], plans: Record<string, PlanInfo>): T[] {
  const blocks = new Map<string, { newest: number; cards: { t: T; started: number }[] }>();
  for (const t of cards) {
    const group = groupOfTask(groups, t);
    const key = group ? `group ${group.id}` : t.planId ? `plan ${t.planId}` : `task ${t.id}`;
    const b = blocks.get(key) ?? { newest: 0, cards: [] };
    b.newest = Math.max(b.newest, t.updatedAt);
    // a task a person added to a plan group, in no plan, stands where it was made
    b.cards.push({ t, started: plans[t.planId]?.startedAt ?? t.createdAt });
    blocks.set(key, b);
  }
  // sort keeps the order of equals, so the steps of one plan made in the same moment stay as they came
  return [...blocks.values()]
    .sort((a, b) => b.newest - a.newest)
    .flatMap((b) => b.cards.sort((x, y) => (x.t.planId && x.t.planId === y.t.planId ? 0 : x.started - y.started) || x.t.createdAt - y.t.createdAt).map((c) => c.t));
}
