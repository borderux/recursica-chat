// SPDX-License-Identifier: AGPL-3.0-only
// Renaming a plan or a plan group from the Board's task window (ui/planrename.tsx; the server:
// server/src/planrenames.ts). Every word about plan groups comes from plangroupword.ts, about plans
// from planword.ts.
import { planGroupWord } from "./plangroupword.ts";
import { planWord } from "./planword.ts";

/** The name to send: the typed one, trimmed, or null when it's empty or unchanged. */
export function renameValue(typed: string, current: string): string | null {
  const t = typed.replace(/\s+/g, " ").trim();
  return t && t !== current ? t : null;
}

/** The rename control's text, for a plan or a plan group. */
export const RENAME_TEXT = {
  plan: { button: `Rename the ${planWord}`, field: `The ${planWord}'s name` },
  group: { button: `Rename the ${planGroupWord}`, field: `The ${planGroupWord}'s name` },
  save: "Save",
  cancel: "Cancel",
};
