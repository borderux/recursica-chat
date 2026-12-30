// SPDX-License-Identifier: AGPL-3.0-only
// Which live events a signed-in person's websocket gets: the same rule as the REST routes.
// Most events name their chat at the top (chatId), and go only to people who can see it: a
// task_comment (taskcomments.ts) goes by its task's chat, like a task. Three carry it inside their payload, and each
// carries text from that chat, so each is checked against its own chat. Two more are cut down:
//   - delivery: the message an agent was handed, with its text (delivery.chatId)
//   - approval: an agent's request, with the tool call's details. Like GET /api/approvals: people
//     who can see its chat, and the person whose request led to it. One with no chat goes to that
//     person and to admins.
//   - memory: a chat's memory stays with the people in that chat, like GET /api/memories. Team and
//     agent memories go to everyone.
//   - agent_status: everyone sees whether an agent is busy, but the detail (the start of the message
//     the agent is working on) and the chat go only to people who can see that chat. A status with
//     no chat, such as an engine's crash, keeps its detail for admins only.
//   - task_comment: a question goes to each person without the buttons that aren't for their work roles,
//     like GET /api/tasks/:id/comments (choiceroles.ts).
// An agent_renamed event goes to everyone, as the list of agents does.
// An agent_activity entry names the chat it happened in. One with no chat, engine output outside any
// turn, goes to admins only, like GET /api/agents/:id/activity.
import type { AgentStatus, BusEvent } from "./bus.ts";

export interface Viewer {
  userId: string;
  isAdmin: boolean;
  /** Whether this person may see the chat: a member, or a chat of agents only. */
  seesChat: (chatId: string) => boolean;
  /** A task's comment as this person gets it (choiceroles.ts). */
  comment?: (comment: unknown) => unknown;
}

/** The event as this person may see it, or null for none of it. */
export function eventFor(e: BusEvent, v: Viewer): BusEvent | null {
  if (e.type === "task_comment" && e.comment && v.comment) return eventVisible(e, v) ? { ...e, comment: v.comment(e.comment) } : null;
  if (e.type === "agent_status") return { ...e, status: statusSeenBy(e.status, v.seesChat, v.isAdmin) };
  return eventVisible(e, v) ? e : null;
}

/**
 * An agent's status as one person may see it. Busy or idle goes to everyone. The detail and the
 * chat go only to people who can see the chat the agent is working in. A status with no chat keeps
 * its detail for admins only. The REST routes that return an agent use this too (api.ts).
 */
export function statusSeenBy(status: AgentStatus, seesChat: (chatId: string) => boolean, isAdmin = false): AgentStatus {
  if (status.chatId ? seesChat(status.chatId) : isAdmin || !status.detail) return status;
  const { chatId: _hidden, ...rest } = status;
  return { ...rest, detail: "" };
}

export function eventVisible(e: BusEvent, v: Viewer): boolean {
  if ("chatId" in e && e.chatId && !v.seesChat(e.chatId)) return false;
  switch (e.type) {
    case "chat":
      return v.seesChat(String((e.chat as any)?.id ?? ""));
    case "agent_activity":
      return e.chatId ? v.seesChat(e.chatId) : v.isAdmin;
    case "delivery":
      return v.seesChat(String((e.delivery as any)?.chatId ?? ""));
    case "approval": {
      const ap = e.approval as any;
      const requester = ap?.detail?.requester;
      if (requester?.type === "user" && requester.id === v.userId) return true;
      return ap?.chatId ? v.seesChat(String(ap.chatId)) : v.isAdmin;
    }
    case "plan_group_naming":
      return e.userId === v.userId; // plangroupnaming.ts: only the person asked
    case "mention":
      return e.userId === v.userId; // notinchat.ts: only the person just added
    case "memory": {
      const m = e.memory as any;
      return m?.scope !== "chat" || v.seesChat(String(m.scopeId ?? ""));
    }
    default:
      return true;
  }
}
