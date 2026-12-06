// SPDX-License-Identifier: AGPL-3.0-only
// Per-task settings in the web app (ui/tasksettings.tsx; the server: server/src/tasksettings.ts): who
// may change them, how a choice, a change and a move to a cloud model read.
import { friendlyTime } from "./localtime.ts";

export interface SettingChoice {
  value: string;
  label: string;
}
export interface SettingDecl {
  key: string;
  label: string;
  default: string;
  choices: SettingChoice[];
}
export interface SettingChange {
  id?: string;
  key: string;
  oldValue: string;
  newValue: string;
  byType?: string;
  byId?: string;
  at?: number;
}

/**
 * Whether this person may change a task's settings: its creator or an admin, while the task isn't done
 * or cancelled. Only what the menus offer: the server checks again, and its answer is the one that counts.
 */
export function canChangeSettings(t: { createdBy: string; status: string }, me: { id: string; role: string }): boolean {
  if (t.status === "done" || t.status === "cancelled") return false;
  return t.createdBy === me.id || me.role === "admin" || me.role === "owner";
}

/** A choice's label, or the value itself when the settings no longer offer it. */
export const choiceLabel = (s: SettingDecl | undefined, value: string) => s?.choices.find((c) => c.value === value)?.label ?? value;

/** The cloud mark's text in the reader's zone and clock: "Cloud since today at 2:32 PM", "Cloud since Nov 20 at 2:32 PM". */
export function cloudSince(since: number, now = Date.now(), locale?: string): string {
  return `Cloud since ${friendlyTime(since, "time", { now, locale }).text}`;
}

/** One line of the history: "Speed: Slow to Fast". */
export function describeChange(decl: SettingDecl[], c: SettingChange): string {
  const s = decl.find((d) => d.key === c.key);
  return `${s?.label ?? c.key}: ${choiceLabel(s, c.oldValue)} to ${choiceLabel(s, c.newValue)}`;
}
