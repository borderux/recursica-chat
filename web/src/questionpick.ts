// SPDX-License-Identifier: AGPL-3.0-only
// A question answered from a dropdown, one choice or more at once (ui/questionpick.tsx; the server:
// server/src/questionpick.ts). Pure, so the tests can run it.
import type { TaskComment } from "./api.ts";

type Choice = NonNullable<TaskComment["choices"]>[number];

/** Labels in one line: "A", "A and B", "A, B and C". The server's joined, word for word. */
export const joined = (labels: readonly string[]) => (labels.length < 2 ? labels.join("") : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`);

const labels = (choices: TaskComment["choices"], picked: readonly string[]) => joined((choices ?? []).filter((c) => picked.includes(c.value)).map((c) => c.label));

/** The answer's labels in one line; "" while there's no answer. */
export const pickedLabels = (q: Pick<TaskComment, "choices" | "answer">): string => (q.answer ? labels(q.choices, q.answer.choices ?? [q.answer.choice]) : "");

/** The choices in the list, and those that stand as buttons next to the list's own. */
export const listed = (q: Pick<TaskComment, "choices" | "pick">): Choice[] => (q.choices ?? []).filter((c) => !q.pick?.beside?.includes(c.value));
export const besides = (q: Pick<TaskComment, "choices" | "pick">): Choice[] => (q.choices ?? []).filter((c) => q.pick?.beside?.includes(c.value));

/** What the closed dropdown says: the labels picked so far, else what to do. */
export const dropdownWords = (q: Pick<TaskComment, "choices" | "pick">, picked: readonly string[]): string => labels(q.choices, picked) || (q.pick?.many ? "Choose one or more" : "Choose one");

/**
 * What's picked after a click on a choice. One that's unavailable changes nothing. Without `many`, the
 * click picks it alone. The choice that goes with no other takes the others' place, and they its.
 */
export function afterClick(q: Pick<TaskComment, "pick">, picked: readonly string[], c: Pick<Choice, "value" | "unavailable">): string[] {
  if (c.unavailable) return [...picked];
  if (!q.pick?.many) return [c.value];
  if (picked.includes(c.value)) return picked.filter((v) => v !== c.value);
  if (c.value === q.pick.none) return [c.value];
  return [...picked.filter((v) => v !== q.pick!.none), c.value];
}

/** Whether "Use this" works: something is picked, and it isn't the answer already. */
export function canUse(q: Pick<TaskComment, "answer">, picked: readonly string[]): boolean {
  const now = q.answer?.choices ?? [];
  return picked.length > 0 && (picked.length !== now.length || picked.some((v) => !now.includes(v)));
}

/** The answers a newer one took the place of, oldest first, deleted ones left out. */
export const earlierAnswers = (q: Pick<TaskComment, "id" | "pick">, list: readonly TaskComment[]): TaskComment[] => (q.pick?.again ? list.filter((c) => c.answerTo === q.id).slice(0, -1).filter((c) => !c.deleted) : []);
