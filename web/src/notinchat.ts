// SPDX-License-Identifier: AGPL-3.0-only
// A mention of someone who isn't in the chat (server/src/notinchat.ts): the line under the sender's own
// message, and whether it offers to add them. Plain TypeScript with nothing from the browser, so the
// tests can load it.

export interface NotInChat {
  type: "agent" | "user";
  id: string;
  handle: string;
}

/** Whether a person may add members to the chat, as the server allows: a group chat that isn't archived. */
export function mayAddMembers(chat: { kind: string; archivedAt?: number | null } | undefined): boolean {
  return !!chat && chat.kind === "group" && !chat.archivedAt;
}

/** Who the message named that isn't in the chat, shown to its sender only. Empty for anyone else. */
export function notInChatFor(m: { authorType: string; authorId: string; meta?: Record<string, any> }, meId: string): NotInChat[] {
  if (m.authorType !== "user" || m.authorId !== meId) return [];
  const list = m.meta?.notInChat;
  return Array.isArray(list)
    ? list.filter((x) => x && (x.type === "agent" || x.type === "user") && typeof x.id === "string" && typeof x.handle === "string")
    : [];
}

/** The line's words. */
export function notInChatText(x: NotInChat): string {
  return `@${x.handle} isn't in this chat, so they didn't get this message.`;
}

export const ADD_LABEL = "Add to chat";
export const ADDED_TOAST = "Added to the chat. They have your message now.";
