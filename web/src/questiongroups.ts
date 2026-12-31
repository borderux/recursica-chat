// SPDX-License-Identifier: AGPL-3.0-only
// Several questions on one card (ui/questiongroups.tsx; the server: server/src/questiongroups.ts): what is ticked,
// whether it can be sent, and what is sent. Pure, so the tests can run it.
import type { TaskComment } from "./api.ts";
import { numberIn, numberNeed } from "./numberfield.ts";

export type Group = NonNullable<TaskComment["groups"]>[number];
/** What a person has in one group now. `files`: how many they chose. */
export interface GroupNow {
  values: string[];
  /** In a group with a number: what stands in its field. */
  text: string;
  files: number;
}
export type GroupsNow = Record<string, GroupNow>;

/** The choice of an answer from the window. */
export const GROUPS = "groups";

const suggested = (g: Group) => g.choices.filter((c) => c.recommended).map((c) => c.value);
export const startOf = (groups: readonly Group[]): GroupsNow => Object.fromEntries(groups.map((g) => [g.id, { values: suggested(g), text: g.number ? String(g.number.start) : "", files: 0 }]));

/** After a click on a choice: ticked or not in a group that takes several, else the only one, in place of the person's own words too. */
export function choose(g: Group, now: GroupNow, value: string): GroupNow {
  if (!g.many) return { values: [value], text: g.own ? "" : now.text, files: now.files };
  const on = !now.values.includes(value);
  return { ...now, values: g.choices.map((c) => c.value).filter((v) => (v === value ? on : now.values.includes(v))) };
}
/** After typing the person's own words: in a group that takes one, they stand in place of a choice. */
export const typed = (g: Group, now: GroupNow, text: string): GroupNow => ({ ...now, text, values: g.own && !g.many && text.trim() ? [] : now.values });

const chosen = (g: Group, now: GroupNow, what: "note" | "file") => g.choices.find((c) => c[what] && now.values.includes(c.value));

/** Whether a group has all it needs. */
export function complete(g: Group, now: GroupNow): boolean {
  if (g.number) return numberIn(g.number, now.text) !== undefined;
  if (chosen(g, now, "note") && !now.text.trim()) return false;
  if (chosen(g, now, "file") && !now.files) return false;
  if (g.need && !now.values.length && !(g.own && now.text.trim())) return false;
  return !!g.many || !g.choices.length || now.values.length === 1 || (!!g.own && !!now.text.trim());
}
/** What a group still needs, in one sentence, or "" when it has all of it. */
export function needs(g: Group, now: GroupNow): string {
  if (complete(g, now)) return "";
  if (g.number) return g.need ?? numberNeed(g.number);
  const note = chosen(g, now, "note");
  if (note && !now.text.trim()) return `"${note.label}" needs a line of text`;
  if (chosen(g, now, "file")) return "Choose the files";
  if (g.need) return g.need;
  const name = g.label.trim();
  return /\?$/.test(name) ? `Answer this one: ${name}` : `${name.replace(/[:.\s]+$/, "")}: ${g.choices.length ? "choose one" : "fill this in"}`;
}

/** The first group that still needs something. */
export const firstMissing = (groups: readonly Group[], now: GroupsNow): Group | undefined => groups.find((g) => !complete(g, now[g.id]));

const differs = (g: Group, now: GroupNow) => (g.number ? numberIn(g.number, now.text) !== g.number.start : false) || now.values.join("\n") !== suggested(g).join("\n") || (!!now.text.trim() && (!!g.own || !!chosen(g, now, "note")));

/** Whether it can be sent; from a window, only with something changed. */
export const canSend = (groups: readonly Group[], now: GroupsNow, inWindow: boolean): boolean => groups.every((g) => complete(g, now[g.id])) && (!inWindow || groups.some((g) => differs(g, now[g.id])));

/** Whether choices and numbers alone answer every group: no words and no files anywhere. */
export const choicesAlone = (groups: readonly Group[], now: GroupsNow): boolean => canSend(groups, now, false) && groups.every((g) => (!!g.number || !now[g.id].text.trim()) && !chosen(g, now[g.id], "file"));

/** What is sent: each group with its values, and its text and files only where a choice, or the group, takes them. */
export function groupsBody(groups: readonly Group[], now: GroupsNow, files: Record<string, string[]>): Record<string, { values: string[]; text?: string; files?: string[]; number?: number }> {
  return Object.fromEntries(
    groups.map((g) => {
      const n = now[g.id];
      if (g.number) return [g.id, { values: [], number: numberIn(g.number, n.text) }];
      const text = g.own || chosen(g, n, "note") ? n.text.trim() : "";
      return [g.id, { values: n.values, ...(text ? { text } : {}), ...(chosen(g, n, "file") ? { files: files[g.id] ?? [] } : {}) }];
    }),
  );
}
