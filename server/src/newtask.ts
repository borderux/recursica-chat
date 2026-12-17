// SPDX-License-Identifier: AGPL-3.0-only
// A task a person adds from the Board: the "+" in the To do column opens a form (web/src/screens/
// NewTask.tsx) with a title, a description, the chat, an assignee and, optionally, the plan group or
// plan it belongs to (people see a plan group under the web app's word, plangroupword.ts). The server decides every check; the web app only offers what it may pick.
//
// - The form's choices: GET /api/board/new-task?chat=<id> { people, agents, plans, planGroups }: the chat's
//   people (not deactivated) and agents, and the plans whose card is in that chat, and the plan groups
//   of those plans, newest first. For a person in the chat only.
// - Adding: POST /api/board/tasks { chatId, title, description?, assignee?: { type: "user" | "agent",
//   id }, planId?, planGroupId? }. 201 with { task }; the task lands in To do. The refusals, in the
//   order they're checked: a title of 1 to 500 characters and a description of at most 10000 (400);
//   the chat (404); the person is in it, with no stepping into an agents-only chat (403); the chat isn't
//   archived (409); a person may write in it, as for a message (403, agentdms.ts); the assignee is in
//   the chat: a person who isn't deactivated, or one of its agents (400); a plan or a plan group, not
//   both (400); the plan's card is in the chat (400); the plan group has a plan in the chat (400).
// - Asking the agent: a task assigned to an agent asks that agent exactly as a message in the chat from
//   the person would, and never more. The person's message "@agent <title>" (and the description) is
//   posted in the chat, so everyone there sees what was asked, and it goes to the assigned agent alone,
//   from the person, through the chat's delivery (services.ts deliver): a driven agent's service gets it
//   as an ordinary request from that person (drivenagents.ts), and runs every check it runs on a chat
//   request. Who may ask which agent is the chat's rule: the person and the agent are both in the chat.
//   The message carries meta.taskId, the task's id.
// - Storage: one table of its own, never upstream's: task_details (task_id, description,
//   plan_group_id), one row per task that has either. The task JSON carries `description` ("" when
//   none) and `planGroupId` ("" when none) everywhere it goes (services.ts task()).
// - Upstream's POST /api/tasks keeps working, with one check added: an assignee must be in the chat
//   (assigneeRefusal), so no route assigns a task to someone outside it.
import type { Hono } from "hono";
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { personMayWrite, DM_CLOSED } from "./agentdms.ts";
import { deactivatedIds } from "./deactivate.ts";
import { planCard, planGroupTables } from "./plangroups.ts";
import { planWord } from "./planword.ts";

export const MAX_TITLE = 500;
export const MAX_DESCRIPTION = 10_000;

const made = new WeakSet<DB>();
function tables(db: DB): void {
  if (made.has(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS task_details (
      task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
      description TEXT NOT NULL DEFAULT '', plan_group_id TEXT NOT NULL DEFAULT ''
    );`);
  made.add(db);
}

/** What a task's JSON gains here (services.ts task()): its description and the plan group it was added to. */
export function taskDetailsOf(db: DB, row: { id: string }): { description: string; planGroupId: string } {
  tables(db);
  const r = db.prepare("SELECT description, plan_group_id FROM task_details WHERE task_id = ?").get(row.id) as any;
  return { description: r?.description ?? "", planGroupId: r?.plan_group_id ?? "" };
}

/** Why an assignee can't take a task in this chat, or null when it can. */
export function assigneeRefusal(app: App, chatId: string, type: unknown, aid: unknown): string | null {
  if (!type && !aid) return null;
  if (typeof aid !== "string" || !aid) return "Pick who the task is for.";
  if (type === "agent") return app.svc.chatAgents(chatId).some((a) => a.id === aid) ? null : "That agent isn't in this chat.";
  if (type === "user") {
    if (!app.svc.isMember(chatId, "user", aid)) return "That person isn't in this chat.";
    return deactivatedIds(app.db).has(aid) ? "That person's account is deactivated." : null;
  }
  return 'The assignee\'s type is "user" or "agent".';
}

/** The plans whose card is in a chat, newest first. */
function plansIn(db: DB, chatId: string): { id: string; title: string; startedAt: number }[] {
  const rows = db.prepare("SELECT json_extract(meta, '$.planId') AS pid, body, ts FROM messages WHERE kind = 'plan' AND chat_id = ? ORDER BY ts DESC").all(chatId) as any[];
  const seen = new Set<string>();
  const out: { id: string; title: string; startedAt: number }[] = [];
  for (const r of rows) {
    const pid = r.pid ? String(r.pid) : "";
    if (!pid || seen.has(pid)) continue;
    seen.add(pid);
    out.push({ id: pid, title: String(r.body ?? "").slice(0, 200), startedAt: Number(r.ts) });
  }
  return out;
}

/** The plan groups with a plan in a chat, newest first. */
function groupsIn(db: DB, chatId: string): { id: string; name: string }[] {
  planGroupTables(db);
  return (
    db
      .prepare("SELECT DISTINCT g.id, g.name, g.created_at FROM plan_groups g JOIN plan_group_plans p ON p.group_id = g.id WHERE p.chat_id = ? ORDER BY g.created_at DESC, g.rowid DESC")
      .all(chatId) as any[]
  ).map((g) => ({ id: g.id as string, name: g.name as string }));
}

type Refusal = { status: 400 | 403 | 404 | 409; error: string };

/** The chat a person may add a task in, or why not. */
function chatFor(app: App, userId: string, chatId: unknown): { chat: any } | Refusal {
  const chat = typeof chatId === "string" && chatId ? app.svc.chat(chatId) : undefined;
  if (!chat) return { status: 404, error: "no such chat" };
  if (!app.svc.isMember(chat.id, "user", userId)) return { status: 403, error: "You're not in that chat" };
  return { chat };
}

/** Checks a new task. Returns what to make, or the refusal. */
export function checkNewTask(app: App, userId: string, b: any): Refusal | { chat: any; title: string; description: string; assignee: { type: "user" | "agent"; id: string } | null; planId: string; planGroupId: string } {
  const title = typeof b?.title === "string" ? b.title.trim() : "";
  if (!title) return { status: 400, error: "A task needs a title." };
  if (title.length > MAX_TITLE) return { status: 400, error: `A title is at most ${MAX_TITLE} characters.` };
  if (b.description != null && typeof b.description !== "string") return { status: 400, error: "The description is text." };
  const description = (b.description ?? "").trim();
  if (description.length > MAX_DESCRIPTION) return { status: 400, error: `A description is at most ${MAX_DESCRIPTION} characters.` };
  const found = chatFor(app, userId, b.chatId);
  if ("error" in found) return found;
  const { chat } = found;
  if (chat.archivedAt) return { status: 409, error: "This chat is archived. Restore it to write in it." };
  if (!personMayWrite(chat)) return { status: 403, error: DM_CLOSED };
  const a = b.assignee ?? null;
  if (a !== null && (typeof a !== "object" || Array.isArray(a))) return { status: 400, error: "The assignee is { type, id }." };
  const no = a ? assigneeRefusal(app, chat.id, a.type, a.id) : null;
  if (no) return { status: 400, error: no };
  const planId = typeof b.planId === "string" ? b.planId : "";
  const planGroupId = typeof b.planGroupId === "string" ? b.planGroupId : "";
  if (planId && planGroupId) return { status: 400, error: `Link the task to a plan group or a ${planWord}, not both.` };
  if (planId && planCard(app.db, planId)?.chatId !== chat.id) return { status: 400, error: `That ${planWord} isn't in this chat.` };
  if (planGroupId && !groupsIn(app.db, chat.id).some((g) => g.id === planGroupId)) return { status: 400, error: `That plan group has no ${planWord} in this chat.` };
  return { chat, title, description, assignee: a ? { type: a.type, id: a.id } : null, planId, planGroupId };
}

/** The text that asks the agent: what the person would write in the chat. */
export const askText = (handle: string, title: string, description: string) => `@${handle} ${title}${description ? `\n\n${description}` : ""}`;

/** Adds a checked task: the task, its details, and for an agent, the ask in the chat. */
export function addTask(app: App, userId: string, n: Exclude<ReturnType<typeof checkNewTask>, Refusal>): any {
  const { svc, db } = app;
  tables(db);
  const task = svc.createTask({ chatId: n.chat.id, title: n.title, assigneeType: n.assignee?.type ?? "", assigneeId: n.assignee?.id ?? "", planId: n.planId, createdBy: userId });
  if (n.description || n.planGroupId) {
    db.prepare("INSERT INTO task_details(task_id, description, plan_group_id) VALUES(?,?,?)").run(task.id, n.description, n.planGroupId);
  }
  const out = svc.task(task.id);
  if (n.description || n.planGroupId) svc.bus.emitEvent({ type: "task", chatId: n.chat.id, task: out });
  if (n.assignee?.type === "agent") {
    const agent = svc.agent(n.assignee.id);
    if (agent) {
      // the person's message, seen by everyone in the chat, for the assigned agent alone
      const text = askText(agent.handle, n.title, n.description);
      const msg = svc.insertMessage({ chatId: n.chat.id, authorType: "user", authorId: userId, kind: "text", body: text, meta: { taskId: task.id } });
      svc.deliver({ agentId: agent.id, chatId: n.chat.id, fromType: "user", fromId: userId, text, hop: 0, goalId: msg.id, sourceMessageId: msg.id });
      svc.markRead(n.chat.id, userId);
    }
  }
  return out;
}

export function registerNewTask(api: Hono<any>, app: App): void {
  tables(app.db);
  planGroupTables(app.db);
  api.get("/api/board/new-task", (c) => {
    const u = c.get("user");
    const found = chatFor(app, u.id, c.req.query("chat"));
    if ("error" in found) return c.json({ error: found.error }, found.status);
    const { chat } = found;
    const off = deactivatedIds(app.db);
    const person = app.db.prepare("SELECT id, name FROM users WHERE id = ?");
    const people = (chat.members as { type: string; id: string }[])
      .filter((m) => m.type === "user" && !off.has(m.id))
      .map((m) => person.get(m.id) as { id: string; name: string } | undefined)
      .filter((p): p is { id: string; name: string } => !!p)
      .map((p) => ({ id: p.id, name: p.name }));
    const agents = app.svc.chatAgents(chat.id).map((a) => ({ id: a.id, handle: a.handle, name: a.name }));
    return c.json({ people, agents, plans: plansIn(app.db, chat.id).map(({ id, title }) => ({ id, title })), planGroups: groupsIn(app.db, chat.id) });
  });
  api.post("/api/board/tasks", async (c) => {
    const u = c.get("user");
    const b = await c.req.json().catch(() => null);
    const n = checkNewTask(app, u.id, b ?? {});
    if ("error" in n) return c.json({ error: n.error }, n.status);
    return c.json({ task: addTask(app, u.id, n) }, 201);
  });
}
