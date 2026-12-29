// SPDX-License-Identifier: AGPL-3.0-only
// The buttons under an agent's message (ui/messagebuttons.tsx; the server: server/src/messagebuttons.ts).
// Pure, so the tests can run it.
import type { Message } from "./api.ts";

export interface MessageButtons {
  list: { value: string; label: string }[];
  workRoles?: string[];
  pressed?: { value: string; label: string; by: string; at: number };
}

/** The buttons of an agent's own message, or undefined. Only its meta counts, never its words. */
export function buttonsOf(m: Pick<Message, "authorType" | "kind"> & { meta?: Record<string, any> | null }): MessageButtons | undefined {
  const b = m.meta?.buttons;
  return m.authorType === "agent" && m.kind === "text" && Array.isArray(b?.list) && b.list.length ? (b as MessageButtons) : undefined;
}

/** Whether this person may press, as far as the app can tell; the server decides. `mine` is null while roles are off or not read yet. */
export function mayPress(b: MessageButtons, mine: string[] | null): boolean {
  if (!b.workRoles?.length || mine === null) return true;
  const held = new Set(mine.map((r) => r.toLowerCase()));
  return b.workRoles.some((r) => held.has(r.toLowerCase()));
}

/** The line in place of the buttons after a press. */
export const pressedLine = (label: string, name: string) => `${label}, chosen by ${name}`;
