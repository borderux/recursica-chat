// SPDX-License-Identifier: AGPL-3.0-only
// A mention of someone who isn't in the chat. A person @mentions an agent or a person who isn't a member
// of the chat. Before, the message reached no one and said nothing. Now:
//
// - When the message is sent, the server keeps who it named and isn't in the chat, in the message's
//   meta as `notInChat`: [{ type: "agent" | "user", id, handle }]. The sender's screen says so at once,
//   under the message, with a button to add each one when the sender may add members: in a group chat
//   that isn't archived, anyone in it, as POST /api/chats/:id/members allows (web/src/notinchat.ts).
// - When one of them is added with POST /api/chats/:id/members (that button, or the chat's info),
//   each earlier message waiting for them reaches them as if just sent: an agent is handed the
//   message (services.ts deliver), and a person gets a `mention` event, which only they receive
//   (eventfilter.ts), so their screen notifies them. The message's meta then drops them, so it
//   reaches them once.
// - An agent gets only a mention from the last day (AGENT_WAIT_MS): an older one would start work on a
//   request the sender may have moved on from. It's dropped from the meta all the same. A person gets
//   every one, since they can read the chat's history once added. The line under the message says so.
//
// Only a person's message in a group chat counts. A direct message has no one to add, and a message
// from an agent hands work on to agents already in the chat. @all and the words like it name no one.
// An archived agent, or a deactivated person, is never named.
import { now, type DB } from "./db.ts";
import type { Bus } from "./bus.ts";
import { ensureHandles } from "./profile.ts";
import { MENTION_ALL, mentions, type Services } from "./services.ts";

/** How long a mention waits for an agent to be added: a day. web/src/notinchat.ts says the same to the sender. */
export const AGENT_WAIT_MS = 24 * 60 * 60 * 1000;

export interface NotInChat {
  type: "agent" | "user";
  id: string;
  handle: string;
}

/** Each agent or person a person's message names who isn't a member of the chat, in the order named. */
export function notInChat(db: DB, svc: Services, chat: { id: string; kind: string }, body: string): NotInChat[] {
  if (chat.kind !== "group") return [];
  ensureHandles(db);
  const out: NotInChat[] = [];
  for (const h of mentions(body)) {
    if (MENTION_ALL.has(h)) continue;
    const a = svc.agent(h); // by its handle only: an agent's id or key in a chat is no mention (agentkeys.ts)
    if (a && a.handle === h) {
      if (!svc.isMember(chat.id, "agent", a.id)) out.push({ type: "agent", id: a.id, handle: h });
      continue;
    }
    const p = db
      .prepare("SELECT h.user_id AS id FROM user_handles h WHERE h.handle = ? AND h.user_id NOT IN (SELECT user_id FROM deactivated_users)")
      .get(h) as { id: string } | undefined;
    if (p && !svc.isMember(chat.id, "user", p.id)) out.push({ type: "user", id: p.id, handle: h });
  }
  return out;
}

/** The meta a person's new message carries: `notInChat` when it names anyone who isn't in the chat. */
export function notInChatMeta(db: DB, svc: Services, chat: { id: string; kind: string }, body: string): Record<string, unknown> | undefined {
  const missing = notInChat(db, svc, chat, body);
  return missing.length ? { notInChat: missing } : undefined;
}

/**
 * Hands each earlier message of the chat that named this new member, while they weren't in it, to them
 * as if just sent, oldest first, and drops them from the message's `notInChat`. An agent gets only the
 * messages from the last day (AGENT_WAIT_MS); an older one is dropped without being handed over. Returns
 * how many were handed over.
 */
export function deliverWaiting(db: DB, svc: Services, bus: Bus, chatId: string, type: "agent" | "user", memberId: string): number {
  const rows = db
    .prepare("SELECT id FROM messages WHERE chat_id = ? AND author_type = 'user' AND meta LIKE '%\"notInChat\"%' AND meta LIKE ? ORDER BY ts")
    .all(chatId, `%${memberId}%`) as { id: string }[];
  let n = 0;
  for (const { id } of rows) {
    const m = svc.message(id);
    const waiting = (m?.meta?.notInChat ?? []) as NotInChat[];
    if (!m || !waiting.some((x) => x.type === type && x.id === memberId)) continue;
    const rest = waiting.filter((x) => !(x.type === type && x.id === memberId));
    svc.updateMessageMeta(m.id, { notInChat: rest.length ? rest : undefined });
    if (type === "agent" && now() - m.ts > AGENT_WAIT_MS) continue;
    if (type === "agent")
      svc.deliver({ agentId: memberId, chatId, fromType: "user", fromId: m.authorId, text: m.body, hop: 0, goalId: m.id, sourceMessageId: m.id });
    else bus.emitEvent({ type: "mention", chatId, userId: memberId, message: m });
    n++;
  }
  return n;
}
