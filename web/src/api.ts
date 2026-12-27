// SPDX-License-Identifier: AGPL-3.0-only
// One fetch wrapper for the CircleChat JSON API, plus the shapes it returns.
import type { MissingAgent } from "./missingagent.ts";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data: any = null;
  const text = await res.text();
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const msg = (data && data.error) || `Something went wrong (${res.status})`;
    if (res.status === 401 && path !== "/api/login") window.dispatchEvent(new CustomEvent("cc:signedout"));
    throw new ApiError(res.status, msg.charAt(0).toUpperCase() + msg.slice(1));
  }
  return data as T;
}

/** Files as a multipart body, with an optional message: people's uploads (server/src/uploads.ts). */
async function send<T = any>(path: string, files: File[], body?: string): Promise<T> {
  const form = new FormData();
  if (body !== undefined) form.append("body", body);
  for (const f of files) form.append("file", f, f.name);
  const res = await fetch(path, { method: "POST", credentials: "same-origin", body: form });
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const msg = (data && data.error) || `Something went wrong (${res.status})`;
    if (res.status === 401) window.dispatchEvent(new CustomEvent("cc:signedout"));
    throw new ApiError(res.status, msg.charAt(0).toUpperCase() + msg.slice(1));
  }
  return data as T;
}

export const api = {
  upload: send,
  get: <T = any>(p: string) => call<T>("GET", p),
  post: <T = any>(p: string, b: unknown = {}) => call<T>("POST", p, b),
  put: <T = any>(p: string, b: unknown = {}) => call<T>("PUT", p, b),
  patch: <T = any>(p: string, b: unknown = {}) => call<T>("PATCH", p, b),
  del: <T = any>(p: string) => call<T>("DELETE", p),
};

// ---------------------------------------------------------------- shapes
export type Role = "owner" | "admin" | "builder" | "member";
export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  createdAt?: number;
  /** turned off by an admin: no sign-in, messages kept (server/src/deactivate.ts) */
  deactivated?: boolean;
  /** their work roles, while the feature is on (server/src/workroles.ts) */
  workRoles?: string[];
}
export type AgentState = "stopped" | "starting" | "idle" | "working" | "waiting_approval" | "crashed" | "sleeping" | "budget";
export interface AgentStatus {
  state: AgentState;
  detail: string;
  since: number;
  heartbeat: number;
  chatId?: string;
}
export interface Agent {
  id: string;
  /** its permanent key, or null (server/src/agentkeys.ts) */
  key?: string | null;
  handle: string;
  name: string;
  roleTitle: string;
  style: string;
  colour: string;
  engine: string;
  model: string;
  instructions: string;
  autonomy: "ask" | "act" | "auto";
  sandbox: "docker" | "local";
  email: string;
  budgetCents: number;
  createdBy: string;
  createdAt: number;
  status: AgentStatus;
  monthCostMicros: number;
  /** its job (roleTitle), instructions, model, autonomy, sandbox and budget come from a repository (server/src/managed.ts) */
  managed?: boolean;
  /** why it can't be renamed yet: no permanent key, and a sync or a service finds it by its mention (server/src/agentnames.ts) */
  renameNeedsKey?: string | null;
  /** suggestions an empty chat with the agent shows; none means the generic ones (server/src/starters.ts) */
  starters?: string[];
}
export interface Member {
  type: "user" | "agent";
  id: string;
}
export type MsgKind = "text" | "plan" | "approval" | "handoff" | "memory" | "system" | "error" | "trigger";
export interface Message {
  id: string;
  chatId: string;
  authorType: "user" | "agent" | "system";
  authorId: string;
  kind: MsgKind;
  body: string;
  meta: Record<string, any>;
  ts: number;
  /** the agent each @mention named when it was sent, by the handle as typed (server/src/agentkeys.ts) */
  mentioned?: Record<string, string>;
}
export interface Chat {
  id: string;
  kind: "group" | "dm" | "agents";
  name: string;
  createdAt: number;
  members: Member[];
  last?: Message | null;
  unread?: number;
  /** When it was archived, or null: an archived chat leaves the lists and is read-only. */
  archivedAt?: number | null;
}
export interface Approval {
  id: string;
  agentId: string;
  chatId: string;
  source: "acp" | "gateway";
  title: string;
  detail: any;
  options: { id: string; label: string }[];
  state: "pending" | "approved" | "denied" | "expired" | "cancelled";
  decision: string | null;
  decidedBy: string | null;
  reason: string | null;
  createdAt: number;
  expiresAt: number;
}
export interface Task {
  id: string;
  chatId: string;
  title: string;
  assigneeType: string;
  assigneeId: string;
  status: "todo" | "working" | "needs_you" | "checking" | "done" | "cancelled";
  planId: string;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  /** When it was archived, or null: an archived task leaves the lists, under the Archived filter. */
  archivedAt?: number | null;
  /** A short line set while the task runs, such as "Step 17 of 43" (server/src/taskprogress.ts). */
  progress?: string;
  /** Each declared setting's choice, defaults filled in, and the latest move to a cloud model (server/src/tasksettings.ts). */
  settings?: Record<string, string>;
  cloud?: { since: number; reason: string; text: string } | null;
  /** How many comments it has that aren't deleted (server/src/taskcomments.ts). */
  commentCount?: number;
  /** How many of its questions wait for an answer (server/src/taskcomments.ts). */
  openQuestions?: number;
  /** How many of those ask for an approval: a choice's value is "approve" (server/src/taskcomments.ts). */
  openApprovals?: number;
  /** The question that waits first: its title, and the roles that may answer it as people see them (none: anyone). */
  openQuestion?: { id: string; title?: string; roles: string[]; person?: { id: string; name: string } } | null;
  /** The answer that moved it on from Needs you, while that stands: who, the choice's label, when (server/src/taskanswered.ts). */
  answered?: { by: { type: "user"; id: string; name: string }; label: string; at: number; question?: string; decided?: string; own?: true } | null;
  /** Once it's done or cancelled: who finished it, how (done, cancelled, approved, answered) and when (server/src/taskfinished.ts). */
  /** While its agent's stop stands: one plain sentence, the full reason, whether "Try again" shows, and the agent it needs that isn't in the chat (server/src/taskstopped.ts). */
  stopped?: { summary: string; reason: string; retry: boolean; at: number; retried: null; missing?: MissingAgent } | null;
  /** A person clicked Try again, or added the agent it needed (`added`): who, when, and `waiting` while the task waits for its agent to start (server/src/taskstopped.ts). */
  retrying?: { by: { type: "user"; id: string; name: string }; at: number; waiting: boolean; added?: string } | null;
  finished?: { how: "done" | "cancelled" | "approved" | "answered"; by: { type: "user" | "agent"; id: string; name: string }; at: number } | null;
  /** What the person who added it from the Board wrote about it, and the plan group they added it to: "" when none (server/src/newtask.ts). */
  description?: string;
  planGroupId?: string;
}
/** A comment on a task (server/src/taskcomments.ts): plain text; a deleted one has no body. */
/** A file a question was answered with (server/src/designfiles.ts). */
export interface AnswerFile {
  id: string;
  name: string;
  size: number;
  sha256: string;
}
export interface TaskComment {
  id: string;
  taskId: string;
  author: { type: "user" | "agent"; id: string; name: string; handle?: string };
  body: string;
  /** the agent each @mention named when it was posted, by the handle as typed (server/src/agentkeys.ts) */
  mentioned?: Record<string, string>;
  createdAt: number;
  deleted: boolean;
  /** A question's choices, its answer once there is one; on an answer, what it answers and the value chosen. */
  choices?: { value: string; label: string; note?: true; file?: true; description?: string; recommended?: true; reason?: string; decided?: string; ends?: true; small?: true; unavailable?: string; menu?: string; now?: true }[] | null;
  /** On an answer in the person's own words, `choice` is "own" and `text` holds it. A file choice's answer holds its `files`. */
  answer?: { by: { type: "user" | "agent"; id: string; name: string; handle?: string }; choice: string; choices?: string[]; at: number; text?: string; files?: AnswerFile[]; trains?: boolean } | null;
  /** On a question: its short title, and whether people may answer in their own words. */
  title?: string;
  ownAnswer?: true;
  /** On a question: what its team reads, folded away under the card's "Details". */
  details?: string;
  answerTo?: string | null;
  choice?: string | null;
  /** On a question for some work roles: who may answer it (server/src/workroles.ts). */
  workRoles?: string[];
  /** On a question that asks whether its answer trains the agent: the checkbox's label (server/src/trainingchoice.ts). The answer then carries `trains`. */
  training?: { label: string };
  /** On a question asked as one of a series, one at a time: its place in it; and the picture it is about, with the spot to mark (server/src/questionseries.ts). */
  series?: { id: string; at: number; of: number };
  picture?: { file: string; alt: string; spot?: { x: number; y: number; w: number; h: number } };
  /** On a question answered from a dropdown: more than one, the choice that goes with no other, and whether its answer can be changed (server/src/questionpick.ts). */
  pick?: { many?: true; none?: string; again?: true };
  /** On a question its agent closed because nobody answered in time: when, the choice it went on with, and whether that leaves it open (server/src/questionclosed.ts). Its `answer` stays null. */
  closed?: { at: number; choice?: string; leftOpen?: true; passedOn?: true };
  /** On a question a person may pass on to somebody else: the button's words, and the roles to choose from; the one person it's for; and who passed it on, and to whom (server/src/questionpassing.ts). */
  passOn?: { label: string; to: { value: string; label: string; workRoles: string[]; expected?: true }[] };
  forPerson?: { type: "user" | "agent"; id: string; name: string; handle?: string };
  passedOn?: { at: number; by: { id: string; name: string; handle?: string }; to?: { value: string; label: string }; people: { id: string; name: string; handle?: string }[]; added?: true };
}
export interface Memory {
  id: string;
  scope: "team" | "chat" | "agent";
  scopeId: string;
  text: string;
  source: string;
  byType: "user" | "agent";
  byId: string;
  createdAt: number;
  forgottenAt: number | null;
  forgottenBy: string | null;
}
export interface ActivityEntry {
  ts: number;
  kind: "message" | "thought" | "tool" | "plan" | "usage" | "lifecycle" | "error" | "stderr" | "prompt";
  text: string;
  status?: string;
  toolCallId?: string;
  toolKind?: string;
  /** The chat the entry happened in; "" or absent for engine output with no chat. */
  chatId?: string;
}
export interface Delivery {
  id: string;
  agentId: string;
  chatId: string;
  fromType: string;
  fromId: string;
  text: string;
  hop: number;
  state: string;
  createdAt: number;
}
export interface Grant {
  type: "workspace" | "chat" | "agent";
  id?: string;
}

export type BusEvent =
  | { type: "hello" }
  | { type: "message"; chatId: string; message: Message }
  | { type: "message_updated"; chatId: string; message: Message }
  | { type: "agent_status"; agentId: string; status: AgentStatus }
  | { type: "agent_activity"; agentId: string; chatId: string; entry: ActivityEntry; append?: boolean }
  | { type: "typing"; chatId: string; agentId: string; on: boolean }
  | { type: "approval"; approval: Approval }
  | { type: "task"; chatId: string; task: Task }
  | { type: "task_comment"; chatId: string; taskId: string; comment: TaskComment }
  | { type: "memory"; memory: Memory }
  | { type: "chat"; chat: Chat }
  | { type: "delivery"; delivery: Delivery }
  | { type: "agent_renamed"; agentId: string; name: string; handle: string }
  | { type: "person"; userId: string; deactivated: boolean }
  | { type: "plan_group"; chatId: string; groupId: string }
  | { type: "plan_group_naming"; userId: string; naming: PlanGroupNaming }
  // an earlier message that named this person before they were in its chat (server/src/notinchat.ts)
  | { type: "mention"; chatId: string; userId: string; message: Message };

/** A person asked to name a plan group their message started (server/src/plangroupnaming.ts). */
export interface PlanGroupNaming {
  groupId: string;
  name: string;
  suggested: string;
  messageId: string;
  chatId: string;
  excerpt: string;
  createdAt: number;
  state: "pending" | "answered";
}
