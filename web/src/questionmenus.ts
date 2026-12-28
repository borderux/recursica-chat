// SPDX-License-Identifier: AGPL-3.0-only
// The small menus on a question's card (ui/questionmenus.tsx; the server: server/src/questionmenus.ts).
// Pure, so the tests can run it.
import type { TaskComment } from "./api.ts";

export type Choice = NonNullable<TaskComment["choices"]>[number];

/** A choice in words that stand alone: "Header: No header". The server's choiceText, word for word. */
export const choiceText = (c: Pick<Choice, "label" | "menu">): string => (c.menu ? `${c.menu}: ${c.label}` : c.label);

/** Whether a question shows menus. */
export const hasMenus = (q: Pick<TaskComment, "choices">): boolean => !!q.choices?.some((c) => c.menu);

/** Its menus in the order they first come, each with its choices and what the closed menu says; and the choices outside them. */
export function menusOf(q: Pick<TaskComment, "choices">): { menus: { name: string; says: string; choices: Choice[] }[]; buttons: Choice[] } {
  const all = q.choices ?? [];
  const names = [...new Set(all.flatMap((c) => c.menu ?? []))];
  return {
    menus: names.map((name) => {
      const choices = all.filter((c) => c.menu === name);
      return { name, says: choices.find((c) => c.now)?.label ?? "Choose one", choices };
    }),
    buttons: all.filter((c) => !c.menu),
  };
}
