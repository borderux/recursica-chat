// SPDX-License-Identifier: AGPL-3.0-only
// One agent brings one other into a chat, for work a person asked for: a designer brings in the reviewer
// when the first review is due. Off unless root allows that pair on the server's command line:
//
//   node server/src/cli.ts agent-brings <agent> <other>   <agent> may bring <other>, and no one else
//   node server/src/cli.ts agent-brings <agent> --off     it may bring no one
//   node server/src/cli.ts agent-brings                   the pairs that are on
//
// An agent is named by its key (agentkeys.ts) or its handle. The pair is kept in agent_brings.
//
// - POST /api/service/chats/:id/bring { agent, bring, taskId, text } → 201 { messageId }. text is the agent's
//   one line, 1 to 200 characters, shown as its message with "Undo" beside it.
// - 200 { already: true } when that agent is in the chat: no second line.
// - 403 reason "not_allowed": any other pair. There is no way for a service to add agents in general.
// - 409 with a reason, and nothing happens:
//   - "no_place": a direct chat, an agents' chat, or an archived one;
//   - "no_task": taskId isn't an open task of `agent` in this chat;
//   - "no_request": the task's goal didn't start from a person's message in this chat that came to `agent`;
//   - "removed": a person took that agent out of this chat before. That stays, also after a restart, until a
//     person adds it again.
// - The agent that comes sees what it sees when a person adds it. Nothing else is sent to it.
// - POST /api/messages/:messageId/undo-bring, for a person in the chat: takes the agent out again and
//   cancels its open tasks in this chat, as that person's cancel. 409 once it's undone or the agent is gone.
// - GET /api/service/features says bringAgents: the keys the service's agents may bring.
import type { Hono } from "hono";
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { now } from "./db.ts";
import { agentNamed, keyOf } from "./agentkeys.ts";
import { parseText, VOICE_OFF, agentVoice } from "./agentvoice.ts";
import type { ServiceScope } from "./serviceplans.ts";
import { drivenAgents, serviceTables, type ServiceAccount } from "./serviceaccounts.ts";
import { recordStatusBy } from "./taskstatusby.ts";

export const MAX_BRING_LINE = 200;

const ready = new WeakSet<object>();
function table(db: DB): void {
  if (ready.has(db)) return;
  serviceTables(db);
  db.exec(`CREATE TABLE IF NOT EXISTS agent_brings (agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE, bring_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS agent_taken_out (chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE, agent_id TEXT NOT NULL, by_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (chat_id, agent_id));`);
  ready.add(db);
}

/** The keys of the agents a service's agents may bring, for the features. */
export function mayBring(db: DB, sid: string): string[] {
  table(db);
  const rows = db.prepare("SELECT b.bring_id FROM agent_brings b JOIN service_agents s ON s.agent_id = b.agent_id JOIN agents a ON a.id = b.bring_id AND a.archived = 0 WHERE s.service_id = ?").all(sid) as { bring_id: string }[];
  return rows.map((r) => keyOf(db, r.bring_id) ?? "").filter(Boolean);
}

/** A person took an agent out of a chat, or put it in: whether another agent may bring it again. */
export function tookOut(db: DB, chatId: string, agentId: string, by: string, out: boolean): void {
  table(db);
  if (out) db.prepare("INSERT OR REPLACE INTO agent_taken_out(chat_id, agent_id, by_id, at) VALUES(?,?,?,?)").run(chatId, agentId, by, now());
  else db.prepare("DELETE FROM agent_taken_out WHERE chat_id = ? AND agent_id = ?").run(chatId, agentId);
}

/** The command line's agent-brings. Returns what to print. Throws with a message. */
export function bringCommand(db: DB, args: string[]): string {
  table(db);
  const usage = "usage: cli.ts agent-brings [<agent> <other> | <agent> --off]";
  const named = (w: string) => {
    const a = agentNamed(db, w.replace(/^@/, ""));
    if (!a) throw new Error(`no agent @${w.replace(/^@/, "")}`);
    return a as { id: string; handle: string };
  };
  if (!args.length) {
    const rows = db.prepare("SELECT a.handle AS agent, b.handle AS other FROM agent_brings x JOIN agents a ON a.id = x.agent_id JOIN agents b ON b.id = x.bring_id ORDER BY a.handle").all() as any[];
    return rows.length ? rows.map((r) => `@${r.agent} may bring @${r.other} into a chat`).join("\n") : "No agent may bring another.";
  }
  if (args.length !== 2 || !args[0] || !args[1]) throw new Error(usage);
  const a = named(args[0]);
  if (args[1] === "--off") return db.prepare("DELETE FROM agent_brings WHERE agent_id = ?").run(a.id).changes ? `@${a.handle} may bring no one now.` : `@${a.handle} brought no one.`;
  const b = named(args[1]);
  if (a.id === b.id) throw new Error("an agent doesn't bring itself");
  db.prepare("INSERT OR REPLACE INTO agent_brings(agent_id, bring_id) VALUES(?,?)").run(a.id, b.id);
  return `@${a.handle} may bring @${b.handle} into a chat, and no one else.`;
}

/** Whether the goal the task is part of started from a person's message in its chat that came to the agent. */
function askedByPerson(db: DB, t: { planId: string; chatId: string }, agentId: string): boolean {
  if (!t.planId) return false;
  return !!db
    .prepare(
      `SELECT 1 FROM plan_group_plans p JOIN plan_group_namings n ON n.group_id = p.group_id
         JOIN messages m ON m.id = n.message_id AND m.author_type = 'user' AND m.chat_id = p.chat_id
         JOIN service_requests r ON r.message_id = m.id AND r.agent_id = ? AND r.from_type = 'user' AND r.chat_id = p.chat_id
       WHERE p.plan_id = ? AND p.chat_id = ? LIMIT 1`,
    )
    .get(agentId, t.planId, t.chatId);
}

/** The service's route. Called from drivenagents.ts, before the session check. */
export function registerServiceBring(api: Hono<any>, app: App, scope: ServiceScope): void {
  const { db, svc } = app;
  table(db);
  api.post(
    "/api/service/chats/:id/bring",
    scope.handled(async (c: any) => {
      if (!agentVoice()) return c.json({ error: VOICE_OFF }, 404);
      const b: any = await c.req.json().catch(() => null);
      const s = c.get("service") as ServiceAccount;
      const chat = svc.chat(scope.chatFor(s, c.req.param("id")).id) as any;
      const agent = scope.agentFor(s, b?.agent);
      const no = (status: 400 | 403 | 409, error: string, reason?: string) => c.json({ error, ...(reason ? { reason } : {}) }, status);
      const other = typeof b?.bring === "string" ? (agentNamed(db, b.bring.replace(/^@/, "")) as { id: string; handle: string; archived?: number } | undefined) : undefined;
      const pair = db.prepare("SELECT bring_id FROM agent_brings WHERE agent_id = ?").get(agent.id) as { bring_id: string } | undefined;
      if (!other || other.archived || pair?.bring_id !== other.id) return no(403, `@${agent.handle} may not bring that agent into a chat`, "not_allowed");
      const text = parseText(b.text, "text", 1, MAX_BRING_LINE);
      if (typeof text !== "string") return no(400, text.error);
      if (!svc.isMember(chat.id, "agent", agent.id)) return no(409, `@${agent.handle} isn't in that chat`);
      if (chat.kind !== "group" || chat.archivedAt) return no(409, "an agent can be brought only into a group chat that isn't archived", "no_place");
      const t = typeof b.taskId === "string" ? svc.task(b.taskId) : undefined;
      if (!t || t.chatId !== chat.id || t.archivedAt || t.assigneeType !== "agent" || t.assigneeId !== agent.id || t.status === "done" || t.status === "cancelled")
        return no(409, `taskId isn't an open task of @${agent.handle} in this chat`, "no_task");
      if (!askedByPerson(db, t, agent.id)) return no(409, "no person's message in this chat started that work", "no_request");
      // no await from here on: two at once are taken one after the other, and the second finds it there
      if (svc.isMember(chat.id, "agent", other.id)) return c.json({ already: true });
      if (db.prepare("SELECT 1 FROM agent_taken_out WHERE chat_id = ? AND agent_id = ?").get(chat.id, other.id)) return no(409, `a person took @${other.handle} out of this chat`, "removed");
      svc.addMember(chat.id, "agent", other.id);
      const m = svc.insertMessage({ chatId: chat.id, authorType: "agent", authorId: agent.id, kind: "text", body: text, meta: { brought: { agentId: other.id, taskId: t.id } } });
      return c.json({ messageId: m.id }, 201);
    }),
  );
}

/** The person's route. Called from api.ts after the session check. */
export function registerUndoBring(api: Hono<any>, app: App, can: { seesChat: (u: any, chatId: string) => boolean }): void {
  const { db, svc } = app;
  table(db);
  api.post("/api/messages/:messageId/undo-bring", (c: any) => {
    const u = c.get("user");
    const m = svc.message(c.req.param("messageId"));
    const brought = m?.meta?.brought as { agentId: string; taskId: string; undone?: object } | undefined;
    if (!m || !can.seesChat(u, m.chatId) || !brought || m.authorType !== "agent") return c.json({ error: "no such message" }, 404);
    if (!svc.isMember(m.chatId, "user", u.id)) return c.json({ error: "Only people in this chat can undo this." }, 403);
    if (brought.undone) return c.json({ error: "Someone undid this already." }, 409);
    if (!svc.isMember(m.chatId, "agent", brought.agentId)) return c.json({ error: "That agent isn't in this chat any more." }, 409);
    svc.updateMessageMeta(m.id, { brought: { ...brought, undone: { by: u.id, at: now() } } });
    // its work here ends first, while its service still sees the chat
    for (const t of svc.tasks(m.chatId))
      if (t.assigneeType === "agent" && t.assigneeId === brought.agentId && t.status !== "done" && t.status !== "cancelled") {
        recordStatusBy(db, t.id, "cancelled", u.id);
        svc.updateTask(t.id, { status: "cancelled" });
      }
    tookOut(db, m.chatId, brought.agentId, u.id, true);
    svc.removeMember(m.chatId, "agent", brought.agentId);
    return c.json({ ok: true });
  });
}
