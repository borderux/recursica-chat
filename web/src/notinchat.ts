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

/** How long a mention waits for an agent to be added: a day, as the server holds it (server/src/notinchat.ts). */
export const AGENT_WAIT_MS = 24 * 60 * 60 * 1000;

/** Whether adding them now would send them the message: a person always, an agent within a day of it. */
export function stillSends(x: NotInChat, sentAt: number, at: number = Date.now()): boolean {
  return x.type === "user" || at - sentAt <= AGENT_WAIT_MS;
}

/** The line's words: an agent's says it gets the message only within a day, and once the day is over, that it won't. */
export function notInChatText(x: NotInChat, sentAt: number, at: number = Date.now()): string {
  const line = `@${x.handle} isn't in this chat, so they didn't get this message.`;
  if (x.type === "user") return line;
  return stillSends(x, sentAt, at) ? `${line} Added within a day of it, they get it.` : `${line} It's more than a day old, so adding them now won't send it.`;
}

/** The toast once they're added. */
export function addedToast(x: NotInChat, sentAt: number, at: number = Date.now()): string {
  return stillSends(x, sentAt, at) ? ADDED_TOAST : ADDED_LATE_TOAST;
}

export const ADD_LABEL = "Add to chat";
export const ADDED_TOAST = "Added to the chat. They have your message now.";
export const ADDED_LATE_TOAST = "Added to the chat. Your message is more than a day old, so it wasn't sent to them.";
