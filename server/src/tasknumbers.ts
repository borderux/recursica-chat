// SPDX-License-Identifier: AGPL-3.0-only
// Whole numbers an agent works by and a person may change while it works, such as how many minutes it waits for an
// answer. They belong to the task's plan group in its chat, so every task of the group has the same; a task in no
// group has its own, which the group takes over once the task joins one. The web app shows them in the task's window (web/src/ui/tasknumbers.tsx).
//
// - PUT /api/service/tasks/:id/numbers/:key { label, min, max, after?, value, by?, workRoles? }, for a task of an agent the
//   service drives. `after`: small words behind the field. `by`: the id of the person in the chat who chose the value,
//   such as on a card. `workRoles`: who may change it, by the same rule as a question's (workroles.ts); left out, whoever may
//   answer questions. Sent each time, and `by` needs one of them too (403). 200 { number }. Sent again, it changes the words and the limits, and the value only while no
//   person chose one, or with `by`. 403 for a number another service made. 400 for anything else wrong, also for limits
//   that a person's value doesn't fit.
// - GET /api/service/tasks/:id/numbers, for a service with an agent in the task's chat: { numbers: [{ key, label, min,
//   max, after?, value, by? }] }, `by` the person who chose it. The agent reads it each time it needs it: a change wakes nobody.
// - GET /api/tasks/:id/numbers, and PUT /api/tasks/:id/numbers/:key { value }, for everybody who sees the task:
//   reading it, and changing it for those who may (403 for the others, who see the number without a field).
// - A change sends plan_group for a group, else task. GET /api/service/features: taskNumbers, always true.
import type { Hono } from "hono";
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { now } from "./db.ts";
import { groupOfPlan } from "./plangroups.ts";
import { MAX_GROUP_LABEL, numberIn, numberLimits } from "./questiongroups.ts";
import { drivenAgents } from "./serviceaccounts.ts";
import { CommentRefusal } from "./taskcomments.ts";
import { answerRefusal, parseQuestionRoles, questionRolesField, WorkRolesRefusal } from "./workroles.ts";

export const MAX_TASK_NUMBERS = 8;
const KEY = /^[a-z0-9][a-z0-9-]{0,39}$/;

export interface TaskNumber {
  key: string;
  label: string;
  min: number;
  max: number;
  after?: string;
  value: number;
  /** The person who chose it; absent while it's the agent's own. */
  by?: string;
  /** Who may change it; absent for whoever may answer questions. */
  workRoles?: string[];
}

const table = (db: DB) =>
  db.exec(
    `CREATE TABLE IF NOT EXISTS task_numbers (
      owner TEXT NOT NULL, key TEXT NOT NULL, label TEXT NOT NULL, min INTEGER NOT NULL, max INTEGER NOT NULL, after TEXT,
      value INTEGER NOT NULL, by_user TEXT, work_roles TEXT, service_id TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (owner, key)
    );`,
  );
const refuse = (status: 400 | 403 | 404, why: string): never => {
  throw new CommentRefusal(status, why);
};
type Task = { id: string; chatId: string; planId?: string };
/** Whose numbers they are: the plan group's in this chat, else the task's. */
const ownerOf = (db: DB, t: Task) => {
  const group = t.planId ? groupOfPlan(db, t.planId) : undefined;
  // a task that joined its group later brings its numbers along, where the group has none of that name
  if (group) db.prepare("UPDATE OR IGNORE task_numbers SET owner = ? WHERE owner = ?").run(`group:${group.id}:${t.chatId}`, `task:${t.id}`);
  return { group: group?.id, owner: group ? `group:${group.id}:${t.chatId}` : `task:${t.id}` };
};
const out = (db: DB, r: any): TaskNumber => ({ key: r.key, label: r.label, min: r.min, max: r.max, ...(r.after ? { after: r.after } : {}), value: r.value, ...(r.by_user ? { by: r.by_user } : {}), ...questionRolesField(db, r.work_roles) });

export function numbersOf(db: DB, t: Task): TaskNumber[] {
  table(db);
  return (db.prepare("SELECT * FROM task_numbers WHERE owner = ? ORDER BY created_at, rowid").all(ownerOf(db, t).owner) as any[]).map((r) => out(db, r));
}
const rowOf = (db: DB, t: Task, key: string) => {
  table(db);
  return db.prepare("SELECT * FROM task_numbers WHERE owner = ? AND key = ?").get(ownerOf(db, t).owner, key) as any;
};
function changed(app: App, t: Task, key: string): TaskNumber {
  const { group } = ownerOf(app.db, t);
  if (group) app.bus.emitEvent({ type: "plan_group", chatId: t.chatId, groupId: group });
  else app.bus.emitEvent({ type: "task", chatId: t.chatId, task: app.svc.task(t.id) });
  return out(app.db, rowOf(app.db, t, key));
}

/** Who may change a number, as a question's roles are stored. Throws a 400. */
function rolesFrom(db: DB, raw: unknown): string | null {
  try {
    return parseQuestionRoles(db, raw, true);
  } catch (e) {
    if (e instanceof WorkRolesRefusal) throw new CommentRefusal(e.status, e.message);
    throw e;
  }
}
/** Throws a 403 for a person who may not answer a question for these roles. */
function mayChange(db: DB, roles: string | null, userId: string): void {
  if (answerRefusal(db, roles, userId)) refuse(403, "You can't change this. It needs somebody who may answer the questions here.");
}

/** A service's number, made or changed. */
export function putNumber(app: App, t: Task, serviceId: string, key: string, raw: unknown, at = now()): TaskNumber {
  const { db } = app;
  if (!KEY.test(key)) refuse(400, 'the key must be 1 to 40 of a-z, 0-9 and "-", starting with a letter or digit');
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) refuse(400, "the body must be { label, min, max, after?, value, by?, workRoles? }");
  const b = raw as Record<string, unknown>;
  const odd = Object.keys(b).find((k) => !["label", "min", "max", "after", "value", "by", "workRoles"].includes(k));
  if (odd) refuse(400, `a number takes label, min, max, after, value, by and workRoles, not ${odd.slice(0, 40)}`);
  const label = typeof b.label === "string" ? b.label.replace(/\s+/g, " ").trim() : "";
  if (!label || label.length > MAX_GROUP_LABEL) refuse(400, `label must be one line of 1 to ${MAX_GROUP_LABEL} characters`);
  const limits = numberLimits(b, "the number");
  const value = numberIn(b.value, limits, "value");
  const by = b.by === undefined || b.by === null ? undefined : b.by;
  if (by !== undefined && (typeof by !== "string" || !app.svc.isMember(t.chatId, "user", by))) refuse(400, "by must be the id of a person in the task's chat");
  const roles = rolesFrom(db, b.workRoles);
  if (by !== undefined) mayChange(db, roles, by as string);
  const had = rowOf(db, t, key);
  if (had && had.service_id !== serviceId) refuse(403, "another service made this number");
  const keeps = !!had?.by_user && by === undefined;
  if (keeps && (had.value < limits.min || had.value > limits.max)) refuse(400, `a person chose ${had.value}, which isn't from ${limits.min} to ${limits.max}`);
  const { owner } = ownerOf(db, t);
  if (!had && numbersOf(db, t).length >= MAX_TASK_NUMBERS) refuse(400, `at most ${MAX_TASK_NUMBERS} numbers fit`);
  const next = { label, ...limits, value: keeps ? (had.value as number) : value, by: keeps ? (had.by_user as string) : ((by as string | undefined) ?? null) };
  if (had && had.label === next.label && had.min === next.min && had.max === next.max && (had.after ?? undefined) === next.after && had.value === next.value && had.by_user === next.by && had.work_roles === roles) return out(db, had);
  db.prepare(
    `INSERT INTO task_numbers(owner, key, label, min, max, after, value, by_user, work_roles, service_id, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(owner, key) DO UPDATE SET label = excluded.label, min = excluded.min, max = excluded.max, after = excluded.after, value = excluded.value, by_user = excluded.by_user, work_roles = excluded.work_roles, updated_at = excluded.updated_at`,
  ).run(owner, key, next.label, next.min, next.max, next.after ?? null, next.value, next.by, roles, serviceId, at, at);
  return changed(app, t, key);
}

/** A person's change. */
export function chooseNumber(app: App, t: Task, key: string, userId: string, raw: unknown, at = now()): TaskNumber {
  const had = rowOf(app.db, t, key);
  if (!had) refuse(404, "no such number");
  mayChange(app.db, had.work_roles, userId);
  if (!Number.isInteger(raw) || (raw as number) < had.min || (raw as number) > had.max) refuse(400, `Enter a number from ${had.min} to ${had.max}`);
  app.db.prepare("UPDATE task_numbers SET value = ?, by_user = ?, updated_at = ? WHERE owner = ? AND key = ?").run(raw as number, userId, at, had.owner, key);
  return changed(app, t, key);
}

const answer = (c: any, run: () => unknown) => {
  try {
    return c.json(run());
  } catch (e) {
    if (e instanceof CommentRefusal) return c.json({ error: e.message }, e.status);
    throw e;
  }
};

export function registerTaskNumbers(api: Hono<any>, app: App): void {
  const task = (c: any): Task => {
    const t = app.svc.task(c.req.param("id"));
    if (!t || t.archivedAt || !app.svc.chatsForUser(c.get("user").id).some((x: any) => x.id === t.chatId)) refuse(404, "no such task");
    return t;
  };
  api.get("/api/tasks/:id/numbers", (c) => answer(c, () => ({ numbers: numbersOf(app.db, task(c)) })));
  api.put("/api/tasks/:id/numbers/:key", async (c) => {
    const b = await c.req.json().catch(() => undefined);
    return answer(c, () => ({ number: chooseNumber(app, task(c), c.req.param("key"), (c.get("user") as any).id, b?.value) }));
  });
}

/** The service's two routes (drivenagents.ts registers them with its others). */
export function registerServiceTaskNumbers(api: Hono<any>, app: App, chatIds: (serviceId: string) => Set<string>): void {
  const task = (c: any): any => {
    const t = app.svc.task(c.req.param("id"));
    if (!t || t.archivedAt || !chatIds(c.get("service").id).has(t.chatId)) refuse(404, "no such task");
    return t;
  };
  api.get("/api/service/tasks/:id/numbers", (c) => answer(c, () => ({ numbers: numbersOf(app.db, task(c)) })));
  api.put("/api/service/tasks/:id/numbers/:key", async (c) => {
    const b = await c.req.json().catch(() => undefined);
    return answer(c, () => {
      const t = task(c);
      const s = c.get("service") as { id: string; name: string };
      if (!drivenAgents(app.db, s.id).some((a) => a.id === (t.assigneeType === "agent" ? t.assigneeId : "") || a.id === t.createdBy)) refuse(403, `${s.name} may give numbers only to the tasks of the agents it drives`);
      return { number: putNumber(app, t, s.id, c.req.param("key"), b) };
    });
  });
}
