// SPDX-License-Identifier: AGPL-3.0-only
// The add-a-task form's logic (screens/NewTask.tsx), apart from React so the tests can reach it. The
// server checks everything again (server/src/newtask.ts).
import type { Chat } from "./api.ts";

/** What GET /api/board/new-task lists for a chat. */
export interface NewTaskChoices {
  people: { id: string; name: string }[];
  agents: { id: string; handle: string; name: string }[];
  plans: { id: string; title: string }[];
  planGroups: { id: string; name: string }[];
}

/**
 * The chats a person may add a task in, as the form offers them: the ones they're in, not archived.
 * A special chat is left out: its tasks stay off the Board (server/src/specialchats.ts).
 * An agents-only chat they haven't stepped into is left out: the server takes no task there.
 */
export const addableChats = (chats: Chat[], me: string): Chat[] =>
  chats.filter((c) => !c.archivedAt && !c.special && c.members.some((m) => m.type === "user" && m.id === me));

/** The link menu's value for a plan group or a plan. */
export const linkValue = (kind: "group" | "plan", id: string) => `${kind}:${id}`;

/** The link menu's value as the server takes it: planGroupId for a plan group, planId for a plan, nothing for none. */
export function readLink(v: string): { planId?: string; planGroupId?: string } {
  if (v.startsWith("group:")) return { planGroupId: v.slice(6) };
  if (v.startsWith("plan:")) return { planId: v.slice(5) };
  return {};
}
