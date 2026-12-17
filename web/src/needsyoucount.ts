// SPDX-License-Identifier: AGPL-3.0-only
// The count on the rail's Needs you icon (ui/needsyoubadge.tsx): the Board's cards in its Needs you column,
// the same tasks GET /api/board gives the board, so the icon and the board it opens (NEEDS_YOU_BOARD)
// agree. Pure, so the tests can run it.
import type { Task } from "./api.ts";
import { columnOf } from "./board.ts";

/** A task the Needs you column shows. */
export const inNeedsYou = (t: Pick<Task, "status" | "archivedAt">) => !t.archivedAt && columnOf(t.status) === "needs_you";

/** The ids of the board's tasks in Needs you. */
export const needsYouIds = (tasks: Pick<Task, "id" | "status" | "archivedAt">[]) => new Set(tasks.filter(inNeedsYou).map((t) => t.id));

/**
 * After a live `task` event: the ids now, and whether to ask the board again. A known task that leaves
 * Needs you leaves the count at once. One that comes in is counted after the board is asked again,
 * since a live event can name a task the board leaves out (an admin gets events from chats they aren't in).
 */
export function afterTask(ids: ReadonlySet<string>, t: Pick<Task, "id" | "status" | "archivedAt">): { ids: ReadonlySet<string>; reload: boolean } {
  const had = ids.has(t.id);
  const now = inNeedsYou(t);
  if (had && !now) {
    const next = new Set(ids);
    next.delete(t.id);
    return { ids: next, reload: false };
  }
  return { ids, reload: now && !had };
}
