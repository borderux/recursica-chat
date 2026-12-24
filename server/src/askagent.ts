// SPDX-License-Identifier: AGPL-3.0-only
// A button that asks an agent to go on ("Try again", "Add <agent> to this chat", "Reopen"). A button
// never writes a message in the person's name. The chat gets one small line that says what the person
// did, such as "Person A added Wren.", and the agent gets the request itself, which no one reads in the
// chat.
//
// The agent hears of it as before: a service that drives it gets a request from that person with the
// same text (GET /api/service/requests, and its socket), and any other agent gets a delivery. The
// request's messageId is "", since no message of the person's is behind it.
import type { App } from "./app.ts";
import type { Message } from "./services.ts";

export interface Ask {
  chatId: string;
  /** The person who clicked. */
  userId: string;
  agentId: string;
  /** What the agent is asked, with its @mention. Never shown in the chat. */
  text: string;
  /** What the chat says happened. */
  line: string;
  taskId: string;
}

/** Writes the line in the chat, then hands the agent its request. Returns the line's message. */
export function askAgent(app: App, a: Ask): Message {
  const { svc } = app;
  // stepping into an agents-only chat joins it, as writing in it does
  if (svc.chat(a.chatId)?.kind === "agents" && !svc.isMember(a.chatId, "user", a.userId)) svc.addMember(a.chatId, "user", a.userId);
  const message = svc.insertMessage({ chatId: a.chatId, authorType: "system", authorId: "", kind: "system", body: a.line, meta: { reason: "person_did", userId: a.userId, taskId: a.taskId } });
  svc.deliver({ agentId: a.agentId, chatId: a.chatId, fromType: "user", fromId: a.userId, text: a.text, hop: 0, goalId: message.id, sourceMessageId: "" });
  svc.markRead(a.chatId, a.userId);
  return message;
}
