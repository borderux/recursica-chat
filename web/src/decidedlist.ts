// SPDX-License-Identifier: AGPL-3.0-only
// The list of what an agent decided by itself (ui/decidedlist.tsx). Pure, so the tests can run it.
import type { DecidedLine } from "./api.ts";

/** Up to this many lines stand open from the start; a longer list is folded. */
export const FEW_DECIDED = 8;

/** The lines under their group's name, each group once, where it came first. */
export function decidedGroups(lines: readonly DecidedLine[]): { name: string; lines: DecidedLine[] }[] {
  const out = new Map<string, DecidedLine[]>();
  for (const l of lines) out.set(l.group, [...(out.get(l.group) ?? []), l]);
  return [...out].map(([name, of]) => ({ name, lines: of }));
}
