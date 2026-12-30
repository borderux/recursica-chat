// SPDX-License-Identifier: AGPL-3.0-only
// A choice that opens a list or a text field right on the question's card (the server:
// server/src/choiceinputs.ts; the form: ui/choiceinput.tsx). Pure, so the tests can run it.
import type { TaskComment } from "./api.ts";

interface Asks {
  label: string;
  button: string;
  empty: string;
}
export type ChoiceList = Asks & { items: { value: string; label: string }[] };
export type ChoiceField = Asks & { max: number };
type Choice = NonNullable<TaskComment["choices"]>[number];

/** From this many items on, the list has a search field above it. */
export const SEARCH_FROM = 9;

/** Whether the choice asks for one more thing on the card. */
export const asksMore = (c: Choice | undefined): boolean => !!(c?.list || c?.field);

/** The line after such an answer, without who: "Added to Example study". The same as the server's. */
export const saidLine = (said: string, given: { label: string }): string => said.replace("{answer}", () => given.label);

/** The items a search leaves, in the list's order: those that hold every word of it, in any case. */
export function found<T extends { label: string }>(items: readonly T[], search: string): T[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((x) => words.every((w) => x.label.toLowerCase().includes(w)));
}

/** What the person gives, or why it can't be sent yet. `v`: the item picked, or the text typed. */
export function giving(c: Choice, v: string): { given: { value: string; label: string } } | { missing: string } {
  if (c.list) {
    const item = c.list.items.find((x) => x.value === v);
    return item ? { given: { value: item.value, label: item.label } } : { missing: c.list.empty };
  }
  const text = v.replace(/\s+/g, " ").trim();
  return text ? { given: { value: text, label: text } } : { missing: c.field?.empty ?? "" };
}
