// SPDX-License-Identifier: AGPL-3.0-only
// In-process event bus. The websocket layer forwards these to browsers.
import { EventEmitter } from "node:events";

export type BusEvent =
  | { type: "message"; chatId: string; message: unknown }
  | { type: "message_updated"; chatId: string; message: unknown }
  | { type: "agent_status"; agentId: string; status: AgentStatus }
  | { type: "agent_activity"; agentId: string; chatId: string; entry: ActivityEntry; append?: boolean }
  | { type: "typing"; chatId: string; agentId: string; on: boolean }
  | { type: "approval"; approval: unknown }
  | { type: "task"; chatId: string; task: unknown }
  | { type: "task_comment"; chatId: string; taskId: string; comment: unknown }
  | { type: "memory"; memory: unknown }
  | { type: "chat"; chat: unknown }
  | { type: "delivery"; delivery: unknown }
  // an agent got another name, and with it another handle (agentnames.ts): for everyone, as the agents list is
  | { type: "agent_renamed"; agentId: string; name: string; handle: string }
  // a person's account was made, turned off or turned on again (api.ts, deactivate.ts): for everyone, as the people list is
  | { type: "person"; userId: string; deactivated: boolean }
  // a plan joined a plan group, or the group changed, as seen from the plan's chat (plangroups.ts)
  | { type: "plan_group"; chatId: string; groupId: string }
  // a person is asked to name a plan group, or answered: to that person only (plangroupnaming.ts)
  | { type: "plan_group_naming"; userId: string; naming: unknown }
  // an earlier message that named a person who wasn't in its chat, now that they are: to that person only (notinchat.ts)
  | { type: "mention"; chatId: string; userId: string; message: unknown };

export type AgentState = "stopped" | "starting" | "idle" | "working" | "waiting_approval" | "crashed" | "sleeping" | "budget";
export interface AgentStatus {
  state: AgentState;
  detail: string;
  since: number;
  heartbeat: number;
  chatId?: string;
}

/** One normalised step from any engine (ACP session/update, gateway tool call, lifecycle). */
export interface ActivityEntry {
  ts: number;
  kind: "message" | "thought" | "tool" | "plan" | "usage" | "lifecycle" | "error" | "stderr" | "prompt";
  text: string;
  status?: string;
  toolCallId?: string;
  toolKind?: string;
  /** The chat the entry happened in; "" for engine output with no chat. Watch shows each person only the chats they can see. */
  chatId?: string;
}

export class Bus extends EventEmitter {
  emitEvent(e: BusEvent): void {
    this.emit("event", e);
  }
  onEvent(fn: (e: BusEvent) => void): () => void {
    this.on("event", fn);
    return () => this.off("event", fn);
  }
}
