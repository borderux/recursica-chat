// SPDX-License-Identifier: AGPL-3.0-only
// In-process event bus. The websocket layer forwards these to browsers.
import { EventEmitter } from "node:events";
import type { Doing } from "./agents/doing.ts";
import type { BrowserActionEvent, BrowserImageStatus, BrowserStatus } from "./browser/types.ts";

export type BusEvent =
  | { type: "message"; chatId: string; message: unknown }
  | { type: "message_updated"; chatId: string; message: unknown }
  | { type: "reaction"; chatId: string; messageId: string; emoji: string; userId: string; added: boolean; reactions: { emoji: string; count: number; names: string[] }[] }
  | { type: "agent_status"; agentId: string; status: AgentStatus }
  | { type: "agent_activity"; agentId: string; chatId: string; entry: ActivityEntry; append?: boolean }
  | { type: "browser_status"; agentId: string; chatId?: string; status: BrowserStatus }
  | { type: "browser_action"; agentId: string; chatId?: string; action: BrowserActionEvent }
  | { type: "browser_image"; image: BrowserImageStatus }
  | { type: "typing"; chatId: string; agentId: string; on: boolean; doing?: Doing }
  | { type: "approval"; approval: unknown }
  | { type: "task"; chatId: string; task: unknown }
  | { type: "memory"; memory: unknown }
  | { type: "chat"; chat: unknown }
  | { type: "delivery"; delivery: unknown }
  // an agent got another name, and with it another handle (agentnames.ts): for everyone, as the agents list is
  | { type: "agent_renamed"; agentId: string; name: string; handle: string }
  // a person's account was turned off or on (deactivate.ts), or upstream's people.ts removed them or changed their name or role
  | { type: "person"; userId: string; deactivated?: boolean; left?: boolean }
  // a plan joined a plan group, or the group changed, as seen from the plan's chat (plangroups.ts)
  | { type: "plan_group"; chatId: string; groupId: string }
  // a person is asked to name a plan group, or answered: to that person only (plangroupnaming.ts)
  | { type: "plan_group_naming"; userId: string; naming: unknown }
  // an earlier message that named a person who wasn't in its chat, now that they are: to that person only (notinchat.ts)
  | { type: "mention"; chatId: string; userId: string; message: unknown }
  | { type: "task_deleted"; chatId: string; taskId: string }
  | { type: "task_comment"; chatId: string; taskId: string; comment?: unknown; commentId?: string; deleted?: boolean }
  | { type: "trigger"; chatId: string; trigger: unknown }
  | { type: "trigger_deleted"; chatId: string; triggerId: string }
  | { type: "page"; chatId: string; scope: "chat" | "workspace"; page?: unknown; pageId?: string; deleted?: boolean }
  | { type: "page_comment"; chatId: string; scope: "chat" | "workspace"; pageId: string; comment?: unknown; commentId?: string; deleted?: boolean }
  | { type: "telegram_link"; chatId: string; botId: string; code?: string; link?: unknown; removedBridgeId?: string }
  | { type: "chat_app"; app: "slack" | "teams" }
  | { type: "mailbox"; chatId: string; agentId: string; mailbox: unknown }
  | { type: "skill"; skillId: string; deleted?: boolean }
  /** only for that person: they are no longer in this chat */
  | { type: "chat_left"; chatId: string; userId: string }
  /** a sign-in or key of this person ended: open connections that used it end too. Never sent to browsers. */
  | { type: "signed_out"; userId: string };

export type AgentState = "stopped" | "starting" | "idle" | "working" | "waiting_approval" | "crashed" | "sleeping" | "budget";
export interface AgentStatus {
  state: AgentState;
  detail: string;
  since: number;
  heartbeat: number;
  chatId?: string;
  /** only in what a person gets: it works in a chat they are not in, so there is no detail and no chatId */
  elsewhere?: boolean;
}

/** One normalised step from any engine (ACP session/update, gateway tool call, lifecycle). */
export interface ActivityEntry {
  ts: number;
  /** The chat the entry happened in; "" for engine output with no chat. Watch shows each person only the chats they can see. */
  chatId?: string;
  kind: "message" | "thought" | "tool" | "plan" | "usage" | "lifecycle" | "error" | "stderr" | "prompt";
  text: string;
  detail?: string;
  status?: string;
  toolCallId?: string;
  toolKind?: string;
  /** the skill this step used, so Watch can link to it */
  skill?: { id: string; title: string };
}

export class Bus extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(0);
  }
  emitEvent(e: BusEvent): void {
    this.emit("event", e);
  }
  onEvent(fn: (e: BusEvent) => void): () => void {
    this.on("event", fn);
    return () => this.off("event", fn);
  }
}
