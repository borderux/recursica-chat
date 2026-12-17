// SPDX-License-Identifier: AGPL-3.0-only
// The audit log: who removed a person or an agent, archived a chat, changed a role or changed an
// agent's settings, and when. Admins read it; nothing in the server changes or deletes a row.
//
// - Storage: one table of its own, never upstream's: audit_log, one row per event, append-only. It has
//   no foreign keys, so deleting a person, an agent or a chat keeps its rows. Each row keeps the names
//   as they were at the time, since the person or agent may be gone later. Two triggers refuse an
//   UPDATE, and a DELETE while the workspace has any people: only the hosted "delete workspace"
//   (hosting.ts eraseWorkspace), which empties every table and the people first, empties it.
// - Columns: at (ms); actor_type ("user", or "cli" for the server's command line run as root),
//   actor_id (a person's id, or the account that ran the command), actor_name, actor_handle; event;
//   target_type ("user", "agent" or "chat"), target_id, target_name, target_handle; detail (JSON).
// - Events, each recorded only after the change is made (a refused request records nothing):
//     member_removed_from_chat   POST /api/chats/:id/members { remove: true }; detail { chat }
//     member_deactivated         POST /api/users/:id/deactivate
//     member_reactivated         POST /api/users/:id/reactivate
//     member_deleted             cli.ts delete-person (deleteperson.ts); detail { removed }
//     chat_archived              POST /api/chats/:id/archive. The server never deletes a chat: archiving
//     chat_restored              is how a person takes one away. POST /api/chats/:id/restore
//     agent_deleted              DELETE /api/agents/:id (the agent is archived, its handle freed)
//     role_changed               PATCH /api/users/:id { role }; detail { old, new }
//     work_roles_changed         PUT /api/users/:id/work-roles (workroles.ts); detail { old, new }
//     agent_settings_changed     PATCH /api/agents/:id, and cli.ts agent-set, manage, unmanage
//                                (managed.ts) and agent-key; detail { changed, values }. A rename
//                                writes the row in its own transaction, with the handle (agentnames.ts)
// - Agent settings: `changed` names every setting that changed. `values` holds { old, new } only for
//   the settings in PLAIN_SETTINGS. The instructions show as their SHA-256 and length, never the text.
//   Any other setting, such as one that holds a key or a token, shows by name only.
// - The read route: GET /api/audit?before=<id>&limit=<n>, admins and the owner only, newest first,
//   at most 200 a page (default 50). `next` is the `before` of the next page, or null at the end.
import { createHash } from "node:crypto";
import { userInfo } from "node:os";
import type { Hono } from "hono";
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { now } from "./db.ts";
import { personHandle } from "./profile.ts";
import { workRolesOf, rolesOfPerson } from "./workroles.ts";

export type AuditEvent =
  | "member_removed_from_chat"
  | "member_deactivated"
  | "member_reactivated"
  | "member_deleted"
  | "chat_archived"
  | "chat_restored"
  | "agent_deleted"
  | "role_changed"
  | "work_roles_changed"
  | "agent_settings_changed";

export interface Who {
  type: "user" | "agent" | "chat" | "cli";
  id: string;
  name: string;
  handle?: string;
}

export interface AuditEntry {
  id: number;
  at: number;
  actor: Who;
  event: AuditEvent;
  target: Who;
  detail: Record<string, unknown>;
}

const ready = new WeakSet<object>();
/** Creates the table and its triggers once per database. */
export function auditTables(db: DB): void {
  if (ready.has(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    actor_type TEXT NOT NULL,
    actor_id TEXT NOT NULL DEFAULT '',
    actor_name TEXT NOT NULL DEFAULT '',
    actor_handle TEXT NOT NULL DEFAULT '',
    event TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    target_name TEXT NOT NULL DEFAULT '',
    target_handle TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '{}'
  );
  CREATE INDEX IF NOT EXISTS audit_log_at ON audit_log(at);
  CREATE TRIGGER IF NOT EXISTS audit_log_no_update BEFORE UPDATE ON audit_log BEGIN
    SELECT RAISE(ABORT, 'audit_log is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS audit_log_no_delete BEFORE DELETE ON audit_log WHEN EXISTS (SELECT 1 FROM users) BEGIN
    SELECT RAISE(ABORT, 'audit_log is append-only');
  END;`);
  ready.add(db);
}

/** Appends one event. The only write to the table. */
export function recordAudit(db: DB, actor: Who, event: AuditEvent, target: Who, detail: Record<string, unknown> = {}, at = now()): void {
  auditTables(db);
  db.prepare(
    `INSERT INTO audit_log(at, actor_type, actor_id, actor_name, actor_handle, event, target_type, target_id, target_name, target_handle, detail)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(at, actor.type, actor.id, actor.name, actor.handle ?? "", event, target.type, target.id, target.name, target.handle ?? "", JSON.stringify(detail));
}

/** A person as they are now, for a row: their name and username. Undefined when there's no such person. */
export function personWho(db: DB, userId: string): Who | undefined {
  const u = db.prepare("SELECT id, name FROM users WHERE id = ?").get(userId) as { id: string; name: string } | undefined;
  if (!u) return undefined;
  return { type: "user", id: u.id, name: u.name, handle: personHandle(db, u.id) ?? "" };
}

/** An agent as it is now, archived ones too. */
export function agentWho(db: DB, agentId: string): Who | undefined {
  const a = db.prepare("SELECT id, name, handle FROM agents WHERE id = ?").get(agentId) as { id: string; name: string; handle: string } | undefined;
  return a ? { type: "agent", id: a.id, name: a.name, handle: a.handle } : undefined;
}

function chatWho(db: DB, chatId: string): Who | undefined {
  const c = db.prepare("SELECT id, name FROM chats WHERE id = ?").get(chatId) as { id: string; name: string } | undefined;
  return c ? { type: "chat", id: c.id, name: c.name } : undefined;
}

/** The server's command line, run as root: the account that ran sudo, when there is one. */
export function cliWho(env: NodeJS.ProcessEnv = process.env): Who {
  let account = env.SUDO_USER ?? "";
  if (!account) {
    try {
      account = userInfo().username;
    } catch {
      account = "";
    }
  }
  return { type: "cli", id: account, name: "server command line" };
}

// ---------------------------------------------------------------- agent settings

/** An agent setting's API name, by its column in the agents table. */
const SETTING_COLUMNS: Record<string, string> = {
  name: "name",
  handle: "handle",
  roleTitle: "role_title",
  style: "style",
  colour: "colour",
  engine: "engine",
  model: "model",
  instructions: "instructions",
  autonomy: "autonomy",
  sandbox: "sandbox",
  budgetCents: "budget_cents",
};
/** The settings whose old and new values the log keeps. Any other shows by name only. */
export const PLAIN_SETTINGS = new Set(["name", "handle", "roleTitle", "style", "colour", "engine", "model", "autonomy", "sandbox", "budgetCents", "starters", "managed", "key"]);

const fingerprint = (text: unknown) => {
  const s = String(text ?? "");
  return { sha256: createHash("sha256").update(s).digest("hex"), length: s.length };
};

/** An agent's settings as one object, by their API names. */
export function agentSettings(db: DB, agentId: string): Record<string, unknown> | undefined {
  const a = db.prepare("SELECT * FROM agents WHERE id = ?").get(agentId) as Record<string, unknown> | undefined;
  if (!a) return undefined;
  return Object.fromEntries(Object.entries(SETTING_COLUMNS).map(([name, col]) => [name, a[col]]));
}

/**
 * The detail of an agent_settings_changed row: the names of the settings that differ, and old and new
 * values for the plain ones only. Null when nothing changed.
 */
export function settingsDetail(before: Record<string, unknown>, after: Record<string, unknown>): { changed: string[]; values: Record<string, unknown> } | null {
  const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k])).sort();
  if (!changed.length) return null;
  const values: Record<string, unknown> = {};
  for (const k of changed) {
    if (k === "instructions") values[k] = { old: fingerprint(before[k]), new: fingerprint(after[k]) };
    else if (PLAIN_SETTINGS.has(k)) values[k] = { old: before[k] ?? null, new: after[k] ?? null };
  }
  return { changed, values };
}

// ---------------------------------------------------------------- reading

const rowToEntry = (r: any): AuditEntry => {
  let detail: Record<string, unknown> = {};
  try {
    detail = JSON.parse(r.detail);
  } catch {}
  return {
    id: r.id,
    at: r.at,
    actor: { type: r.actor_type, id: r.actor_id, name: r.actor_name, handle: r.actor_handle },
    event: r.event,
    target: { type: r.target_type, id: r.target_id, name: r.target_name, handle: r.target_handle },
    detail,
  };
};

/** A page of the log, newest first: rows before the given id, at most `limit` (1 to 200). */
export function auditPage(db: DB, before?: number, limit = 50): { entries: AuditEntry[]; next: number | null } {
  auditTables(db);
  const n = Math.min(Math.max(Math.floor(limit) || 50, 1), 200);
  const rows = (
    before && before > 0
      ? db.prepare("SELECT * FROM audit_log WHERE id < ? ORDER BY id DESC LIMIT ?").all(before, n + 1)
      : db.prepare("SELECT * FROM audit_log ORDER BY id DESC LIMIT ?").all(n + 1)
  ) as any[];
  const entries = rows.slice(0, n).map(rowToEntry);
  return { entries, next: rows.length > n ? entries[entries.length - 1].id : null };
}

// ---------------------------------------------------------------- the routes

/**
 * Behind the session check, and before every route it watches in api.ts: each watcher runs around the
 * route and records only after a 200, so a refused change records nothing. Also GET /api/audit.
 */
export function registerAudit(api: Hono<any>, app: App, can: { isAdmin: (u: any) => boolean }): void {
  const { db, svc } = app;
  auditTables(db);
  const actorOf = (c: any): Who | undefined => {
    const u = c.get("user");
    return u?.id ? (personWho(db, u.id) ?? { type: "user", id: u.id, name: String(u.name ?? "") }) : undefined;
  };
  const body = async (c: any): Promise<any> => {
    try {
      return await c.req.json();
    } catch {
      return {};
    }
  };
  const answer = async (c: any): Promise<any> => {
    try {
      return await c.res.clone().json();
    } catch {
      return {};
    }
  };

  api.get("/api/audit", (c) => {
    if (!can.isAdmin(c.get("user"))) return c.json({ error: "Only admins can read the audit log" }, 403);
    return c.json(auditPage(db, Number(c.req.query("before") ?? 0), Number(c.req.query("limit") ?? 50)));
  });

  // a person or an agent taken out of a chat
  api.use("/api/chats/:id/members", async (c, next) => {
    if (c.req.method !== "POST") return next();
    const b = await body(c);
    const type = b?.type === "agent" ? "agent" : "user";
    const chat = chatWho(db, c.req.param("id"));
    const target = !b?.remove || !chat ? undefined : type === "agent" ? (svc.agent(String(b.id)) ? agentWho(db, svc.agent(String(b.id))!.id) : undefined) : personWho(db, String(b.id));
    const was = !!target && svc.isMember(chat!.id, type, target.id);
    await next();
    const actor = actorOf(c);
    if (!was || !actor || c.res.status !== 200 || svc.isMember(chat!.id, type, target!.id)) return;
    recordAudit(db, actor, "member_removed_from_chat", target!, { chat: { id: chat!.id, name: chat!.name } });
  });

  // a person's account turned off, or on again
  for (const action of ["deactivate", "reactivate"] as const)
    api.use(`/api/users/:id/${action}`, async (c, next) => {
      if (c.req.method !== "POST") return next();
      const uid = c.req.param("id");
      const off = () => !!db.prepare("SELECT 1 FROM deactivated_users WHERE user_id = ?").get(uid);
      let wasOff = false;
      try {
        wasOff = off();
      } catch {} // the table is made at the server's start (deactivate.ts); never missing in practice
      const target = personWho(db, uid);
      await next();
      const actor = actorOf(c);
      if (!target || !actor || c.res.status !== 200 || wasOff === off()) return;
      recordAudit(db, actor, action === "deactivate" ? "member_deactivated" : "member_reactivated", target);
    });

  // a chat archived or restored
  for (const action of ["archive", "restore"] as const)
    api.use(`/api/chats/:id/${action}`, async (c, next) => {
      if (c.req.method !== "POST") return next();
      const target = chatWho(db, c.req.param("id"));
      await next();
      const actor = actorOf(c);
      if (!target || !actor || c.res.status !== 200 || !Number((await answer(c)).changed)) return;
      recordAudit(db, actor, action === "archive" ? "chat_archived" : "chat_restored", target);
    });

  // an agent deleted: the route archives it and frees its handle, so its name is read first
  api.use("/api/agents/:id", async (c, next) => {
    const m = c.req.method;
    if (m !== "DELETE" && m !== "PATCH") return next();
    const a = svc.agent(c.req.param("id"));
    const target = a ? agentWho(db, a.id) : undefined;
    const before = a ? agentSettings(db, a.id) : undefined;
    await next();
    const actor = actorOf(c);
    if (!a || !target || !actor || c.res.status !== 200) return;
    if (m === "DELETE") return recordAudit(db, actor, "agent_deleted", target);
    const detail = settingsDetail(before!, agentSettings(db, a.id) ?? {});
    // a rename wrote its row itself, with the other settings sent with it (agentnames.ts)
    if (detail && !detail.changed.includes("name")) recordAudit(db, actor, "agent_settings_changed", target, detail);
  });

  // a person's access role
  api.use("/api/users/:id", async (c, next) => {
    if (c.req.method !== "PATCH") return next();
    const uid = c.req.param("id");
    const roleOf = () => (db.prepare("SELECT role FROM users WHERE id = ?").get(uid) as { role: string } | undefined)?.role;
    const old = roleOf();
    const target = personWho(db, uid);
    await next();
    const actor = actorOf(c);
    const role = roleOf();
    if (!target || !actor || c.res.status !== 200 || old === undefined || role === old) return;
    recordAudit(db, actor, "role_changed", target, { old, new: role });
  });

  // a person's work roles (workroles.ts)
  api.use("/api/users/:id/work-roles", async (c, next) => {
    if (c.req.method !== "PUT" || !workRolesOf(db)) return next();
    const uid = c.req.param("id");
    const old = rolesOfPerson(db, uid);
    const target = personWho(db, uid);
    await next();
    const actor = actorOf(c);
    const now = rolesOfPerson(db, uid);
    if (!target || !actor || c.res.status !== 200 || JSON.stringify(old) === JSON.stringify(now)) return;
    recordAudit(db, actor, "work_roles_changed", target, { old, new: now });
  });
}
