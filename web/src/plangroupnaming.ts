// SPDX-License-Identifier: AGPL-3.0-only
// The naming question's choices and text (ui/plangroupnaming.tsx; the server: server/src/plangroupnaming.ts).
// A person whose message started a plan group is asked, once, what to call it. Every word about plan
// groups comes from plangroupword.ts.
import type { PlanGroupNaming } from "./api.ts";
import { planGroupWord } from "./plangroupword.ts";

/** The pending namings after a live event: an asked one joins (or is replaced), an answered one leaves. */
export function applyNaming(list: PlanGroupNaming[], n: PlanGroupNaming): PlanGroupNaming[] {
  const rest = list.filter((x) => x.groupId !== n.groupId);
  if (n.state !== "pending") return rest;
  return [...rest, n].sort((a, b) => a.createdAt - b.createdAt);
}

/** The question to show: the oldest pending one the person hasn't put off for now. */
export const nextNaming = (list: PlanGroupNaming[], later: ReadonlySet<string>) => list.find((n) => !later.has(n.groupId));

/** What Save sends: the name typed, or keep the name it has when that's unchanged. Null: nothing to send. */
export function namingAnswer(typed: string, n: Pick<PlanGroupNaming, "name">): { name: string } | { keep: true } | null {
  const t = typed.replace(/\s+/g, " ").trim();
  if (!t) return null;
  return t === n.name ? { keep: true } : { name: t };
}

export const NAMING_TEXT = {
  title: `What should this ${planGroupWord} be called?`,
  from: "It started from your message:",
  until: (name: string) => `Until you answer, it's called “${name}”. Nothing waits on you.`,
  label: "Name",
  later: "Not now",
  save: "Save",
};
