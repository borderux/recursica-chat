// SPDX-License-Identifier: AGPL-3.0-only
// A task its agent stopped because another agent it needs isn't in the chat (taskstopped.ts). The
// service names that agent by its key alone, such as "reviewer": this file finds who that is on the
// server now, whether they're in the chat, and who may add them, so the card says it by the name people
// see, offers "Add <name> to this chat", and offers no Try again that can only fail.
//
// - PUT /api/service/tasks/:id/stopped takes `missing`: { agent, job }.
//   - agent: the needed agent's key (agentkeys.ts), or its handle on a server where it has no key.
//   - job: what it's called when the server has no such agent, such as "the reviewer".
//   - With it, the stop's `summary` says AGENT ("{agent}") where the name goes: "{agent} isn't in this
//     chat, so I can't ask for the review." The name is put in each time the task is read, so it is the
//     agent's name now.
// - Storage: one table of its own, task_missing_agent, a row beside the task's row in task_stopped.
// - While the agent isn't in the chat, the task's `stopped` carries `missing`:
//   { id, handle, name, key, people, group }. `id` is "" when the server has no such agent. `people` are the
//   people in the chat, who may add it, as POST /api/chats/:id/members allows; empty when no one may:
//   in a chat that isn't a group, or an archived one. `retry` is false meanwhile.
// - Once the agent is in the chat, however it was added, `missing` is gone, the sentence says it's here,
//   and Try again is back. Each open card changes at once: the chat's own event sends its stopped tasks.
import type { App } from "./app.ts";
import { type DB } from "./db.ts";
import { agentNamed, keyOf } from "./agentkeys.ts";

/** Where the name goes in the summary of a stop that names a missing agent. */
export const AGENT = "{agent}";
const MAX_JOB = 60;
const WORD = /^[a-z0-9][a-z0-9_.-]{0,36}$/;

/** What a service sends: the agent's key or handle, and what to call it when the server has none. */
export interface Needed {
  agent: string;
  job: string;
}

/** The missing agent as the task carries it. */
export interface MissingAgent {
  /** The agent's id here, or "" when the server has no such agent. */
  id: string;
  key: string;
  handle: string;
  /** The name people see, or the job when the server has no such agent. */
  name: string;
  /** Whether anyone could be added to the chat: a group chat that isn't archived. */
  group: boolean;
  /** The people in the chat: each may add the agent. Empty when `group` is false. */
  people: { id: string; name: string }[];
}

const ready = new WeakSet<object>();
function table(db: DB): void {
  if (ready.has(db)) return;
  db.exec("CREATE TABLE IF NOT EXISTS task_missing_agent (task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE, agent TEXT NOT NULL, job TEXT NOT NULL);");
  ready.add(db);
}

/** Checks a stop's `missing` against its summary. Returns what's wrong, or the agent. */
export function parseNeeded(raw: unknown, summary: string): Needed | undefined | { problem: string } {
  const slots = summary.split(AGENT).length - 1;
  if (raw === undefined || raw === null) return slots ? { problem: `summary says ${AGENT} and missing names no agent` } : undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) return { problem: "missing is { agent, job }" };
  const m = raw as Record<string, unknown>;
  for (const k of Object.keys(m)) if (k !== "agent" && k !== "job") return { problem: `unknown field "missing.${k}"` };
  const agent = typeof m.agent === "string" ? m.agent.trim().replace(/^@/, "").toLowerCase() : "";
  if (!WORD.test(agent)) return { problem: "missing.agent is an agent's key or handle" };
  const job = typeof m.job === "string" ? m.job.trim() : "";
  if (!job || job.length > MAX_JOB || /[\r\n]/.test(job)) return { problem: `missing.job is 1 to ${MAX_JOB} characters, on one line` };
  if (!slots) return { problem: `with missing, summary says ${AGENT} where the agent's name goes` };
  return { agent, job };
}

/** Keeps the agent a task's stop needs, in place of the last stop's; none clears it. */
export function keepNeeded(db: DB, taskId: string, needed?: Needed): void {
  table(db);
  db.prepare("DELETE FROM task_missing_agent WHERE task_id = ?").run(taskId);
  if (needed) db.prepare("INSERT INTO task_missing_agent(task_id, agent, job) VALUES(?,?,?)").run(taskId, needed.agent, needed.job);
}

/** The people in a chat, by name; never a deactivated one. */
function peopleIn(db: DB, chatId: string): { id: string; name: string }[] {
  return db
    .prepare(
      "SELECT u.id, u.name FROM chat_members m JOIN users u ON u.id = m.member_id WHERE m.chat_id = ? AND m.member_type = 'user' AND u.id NOT IN (SELECT user_id FROM deactivated_users) ORDER BY u.name, u.id",
    )
    .all(chatId) as { id: string; name: string }[];
}

/**
 * The agent a task's stop needs, as it is now: its name, whether it's in the chat (`here`), and who may
 * add it. Undefined when the stop names none.
 */
export function neededNow(db: DB, taskId: string): { here: boolean; agent: MissingAgent } | undefined {
  table(db);
  const r = db
    .prepare("SELECT n.agent, n.job, t.chat_id, c.kind, c.archived_at FROM task_missing_agent n JOIN tasks t ON t.id = n.task_id JOIN chats c ON c.id = t.chat_id WHERE n.task_id = ?")
    .get(taskId) as { agent: string; job: string; chat_id: string; kind: string; archived_at: number | null } | undefined;
  if (!r) return undefined;
  const a = agentNamed(db, r.agent) as { id: string; handle: string; name: string } | undefined;
  const here = !!a && !!db.prepare("SELECT 1 FROM chat_members WHERE chat_id = ? AND member_type = 'agent' AND member_id = ?").get(r.chat_id, a.id);
  const group = r.kind === "group" && !r.archived_at;
  return { here, agent: { id: a?.id ?? "", key: a ? (keyOf(db, a.id) ?? "") : "", handle: a?.handle ?? "", name: a?.name ?? r.job, group, people: group ? peopleIn(db, r.chat_id) : [] } };
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A stop's sentence with the agent's name in it; once the agent is in the chat, that it is. */
export function summaryWith(summary: string, needed: { here: boolean; agent: MissingAgent } | undefined): string {
  if (!needed) return summary;
  if (needed.here) return `${needed.agent.name} is in this chat now, so the work can go on.`;
  return capital(summary.split(AGENT).join(needed.agent.name));
}

/** "Person A", "Person A or Person B", "Person A, Person B or 3 others". */
export function anyOf(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length <= 3) return `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
  return `${names.slice(0, 2).join(", ")} or ${names.length - 2} others`;
}

/** Why this person can't add the agent, in words that say who can; "" when they can. */
export function cantAdd(m: MissingAgent, userId: string): string {
  if (!m.id) return `This server has no agent for this job yet: ${m.name}. An admin can add one.`;
  if (!m.group) return `No one can be added to this chat. Ask for this again in a group chat with ${m.name} in it.`;
  if (m.people.some((p) => p.id === userId)) return "";
  return m.people.length ? `Only someone in this chat can add ${m.name}: ${anyOf(m.people.map((p) => p.name))}.` : `Only someone in this chat can add ${m.name}, and no person is in it.`;
}

/** Sends each stopped task that needs an agent, whenever who is in its chat changes, or an agent's name does: its card says it at once. */
export function followMembers(app: App): void {
  table(app.db);
  const rows = app.db.prepare("SELECT n.task_id AS id FROM task_missing_agent n JOIN tasks t ON t.id = n.task_id WHERE (t.chat_id = ? OR ? = '') AND t.archived_at IS NULL");
  app.svc.bus.onEvent((e) => {
    // a renamed agent is named on the card too
    const chatId = e.type === "chat" ? (e.chat as { id?: string } | undefined)?.id : e.type === "agent_renamed" ? "" : undefined;
    if (chatId === undefined) return;
    for (const { id } of rows.all(chatId, chatId) as { id: string }[]) {
      const task = app.svc.task(id);
      if (task?.stopped) app.svc.bus.emitEvent({ type: "task", chatId: task.chatId, task });
    }
  });
}
