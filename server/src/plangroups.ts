// SPDX-License-Identifier: AGPL-3.0-only
// Plan groups: a group of plans for one piece of work (one prototype, one study), across agents. A plan
// stays one run (its plan card and its tasks, serviceplans.ts and gateway.ts's propose_plan); a group
// only gathers plans. People see a plan group under the word in web/src/plangroupword.ts.
//
// - A service makes a group, or gets the one there is, by a key: POST /api/service/plan-groups
//   { key, name?, messageId? }. Keys are one namespace across services, so two services' plans for one piece of
//   work (say `design:week-plan`) land in one group. 201 with { group, created: true } when it's new,
//   200 with { group, created: false } when the key has one. The name is only for a new group: a
//   group's name never changes here. With no name, the group is named after its key's last part.
// - A plan joins a group when it's posted (POST /api/service/chats/:id/plans with planGroup: { key,
//   name? }) or afterwards (POST /api/service/plans/:id/plan-group { key, name? }). Either way the
//   group is made if the key has none. The plan is one the service's agent posted, in a chat the
//   service sees: 404 for a plan it can't see, 403 for one by an agent it doesn't drive. A plan is in
//   one group at most: joining another moves it.
// - The Board (board.ts) lists the groups a person may see, newest first, each with its plans that
//   person may see. A group is visible when at least one of its plans is; its other plans stay out.
// - A group may start from a person's message: messageId, with the key, names that message (a
//   person's, in a chat the service sees; 404 or 400 otherwise). When the group is new, the message's
//   author is asked to name it, once (plangroupnaming.ts). Until they answer, the name is the one given.
// - A plan posted or put in a group with a name keeps the group's name in its titles: the group's name
//   now, in place of the one sent, and the new one when it's renamed (plangrouptitles.ts).
// - Live: a `plan_group` event in the plan's chat when a plan joins a group, or its group is renamed,
//   so an open Board reloads.
//
// The tables are made here, as drivenagents.ts makes its own.
import type { Hono } from "hono";
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { now } from "./db.ts";
import { id } from "./crypto.ts";
import { drivenAgents, type ServiceAccount } from "./serviceaccounts.ts";
import type { ServiceScope } from "./serviceplans.ts";
import { askToName, namingTables, startMessage, type StartMessage } from "./plangroupnaming.ts";
import { groupTitleTables, joinWithGroupName, renameInTitles } from "./plangrouptitles.ts";
import { renameInQuestions } from "./questioncards.ts";

export const MAX_GROUP_KEY = 120;
export const MAX_GROUP_NAME = 200;
/** A key: lower-case letters, digits and : . _ / -, starting with a letter or digit (`design:week-plan`). */
const KEY = /^[a-z0-9][a-z0-9:._/-]*$/;

export interface PlanGroup {
  id: string;
  key: string;
  name: string;
  createdAt: number;
}

/** A group as the Board shows it: its plans are the ones the person may see, newest first. */
export interface BoardPlanGroup {
  id: string;
  name: string;
  createdAt: number;
  plans: string[];
}

export function planGroupTables(db: DB): void {
  db.exec(`CREATE TABLE IF NOT EXISTS plan_groups (
      id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, name TEXT NOT NULL, created_by TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS plan_group_plans (
      plan_id TEXT PRIMARY KEY, group_id TEXT NOT NULL, chat_id TEXT NOT NULL, added_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS plan_group_plans_group ON plan_group_plans(group_id);`);
  namingTables(db);
  groupTitleTables(db);
}

const groupOut = (r: any): PlanGroup => ({ id: r.id, key: r.key, name: r.name, createdAt: r.created_at });

/** A key from a request, trimmed; or the reason it's refused. */
export function parseGroupKey(v: unknown): string | { error: string } {
  if (typeof v !== "string" || !v.trim()) return { error: `the plan group's key is missing: text such as "design:example-page", up to ${MAX_GROUP_KEY} characters` };
  const k = v.trim();
  if (k.length > MAX_GROUP_KEY) return { error: `the plan group's key is longer than ${MAX_GROUP_KEY} characters` };
  if (!KEY.test(k)) return { error: "the plan group's key has lower-case letters, digits and : . _ / - only, and starts with a letter or digit" };
  return k;
}

/** An optional name from a request, trimmed: undefined when there's none; or the reason it's refused. */
export function parseGroupName(v: unknown, what = "the plan group's name"): string | undefined | { error: string } {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") return { error: `${what} is text, 1 to ${MAX_GROUP_NAME} characters` };
  const t = v.replace(/\s+/g, " ").trim();
  if (!t) return { error: `${what} is empty` };
  if (t.length > MAX_GROUP_NAME) return { error: `${what} is longer than ${MAX_GROUP_NAME} characters` };
  return t;
}

export interface GroupRequest {
  key: string;
  name?: string;
  /** the person's message the group starts from */
  messageId?: string;
}

/** A group's request ({ key, name?, messageId? }), checked; or the reason it's refused. */
export function parseGroupRequest(b: any): GroupRequest | { error: string } {
  if (!b || typeof b !== "object" || Array.isArray(b)) return { error: "the plan group is { key, name?, messageId? }" };
  const key = parseGroupKey(b.key);
  if (typeof key !== "string") return key;
  const name = parseGroupName(b.name);
  if (typeof name === "object") return name;
  const out: GroupRequest = { key };
  if (name !== undefined) out.name = name;
  if (b.messageId !== undefined) {
    if (typeof b.messageId !== "string" || !b.messageId.trim() || b.messageId.length > 100) return { error: "messageId is the id of the person's message the plan group starts from" };
    out.messageId = b.messageId.trim();
  }
  return out;
}

/**
 * A service's group request, checked against what the service may see: its starting message, if any.
 * Call it before making anything, then joinGroup.
 */
export function checkGroupRequest(app: App, scope: ServiceScope, s: ServiceAccount, req: GroupRequest): { req: GroupRequest; start?: StartMessage } | { error: string; status: 400 | 404 } {
  if (!req.messageId) return { req };
  const start = startMessage(app, scope, s, req.messageId);
  return "error" in start ? start : { req, start };
}

/** The group a checked request names, made now if new (and then its naming asked for), with the plan in it if one is given. */
export function joinGroup(app: App, checked: { req: GroupRequest; start?: StartMessage }, s: ServiceAccount, plan?: { id: string; chatId: string }): { group: PlanGroup; created: boolean } {
  const { group, created } = ensureGroup(app.db, checked.req, s.id);
  if (plan) attachPlan(app, group.id, plan.id, plan.chatId);
  if (created && checked.start) askToName(app, group, checked.start);
  return { group, created };
}

/** A new name for a group; each chat of its plans hears of it. */
export function renameGroup(app: App, gid: string, name: string): PlanGroup | undefined {
  const was = groupById(app.db, gid)?.name ?? "";
  app.db.prepare("UPDATE plan_groups SET name = ? WHERE id = ?").run(name, gid);
  // titles that hold its name follow it (plangrouptitles.ts)
  renameInTitles(app, gid, name);
  // and so do the questions on its plans' tasks (questioncards.ts)
  renameInQuestions(app, gid, was, name);
  const chats = app.db.prepare("SELECT DISTINCT chat_id FROM plan_group_plans WHERE group_id = ?").all(gid) as any[];
  for (const r of chats) app.bus.emitEvent({ type: "plan_group", chatId: r.chat_id, groupId: gid });
  return groupById(app.db, gid);
}

/** The name a group gets when none is given: its key's last part (`design:week-plan` is "week-plan"). */
export const nameFromKey = (key: string) => key.split(/[:/]/).filter(Boolean).pop() || key;

export function groupByKey(db: DB, key: string): PlanGroup | undefined {
  const r = db.prepare("SELECT * FROM plan_groups WHERE key = ?").get(key);
  return r ? groupOut(r) : undefined;
}
export function groupById(db: DB, gid: string): PlanGroup | undefined {
  const r = db.prepare("SELECT * FROM plan_groups WHERE id = ?").get(gid);
  return r ? groupOut(r) : undefined;
}

/** The group with this key, made now if there is none. A name is used only for a new group. */
export function ensureGroup(db: DB, req: { key: string; name?: string }, createdBy = ""): { group: PlanGroup; created: boolean } {
  const had = groupByKey(db, req.key);
  if (had) return { group: had, created: false };
  const g: PlanGroup = { id: id("pg_"), key: req.key, name: req.name ?? nameFromKey(req.key), createdAt: now() };
  db.prepare("INSERT INTO plan_groups(id, key, name, created_by, created_at) VALUES(?,?,?,?,?)").run(g.id, g.key, g.name, createdBy, g.createdAt);
  return { group: g, created: true };
}

/** Puts a plan in a group (moving it from any other), and tells the plan's chat. */
export function attachPlan(app: App, groupId: string, planId: string, chatId: string): void {
  app.db
    .prepare("INSERT INTO plan_group_plans(plan_id, group_id, chat_id, added_at) VALUES(?,?,?,?) ON CONFLICT(plan_id) DO UPDATE SET group_id = excluded.group_id, chat_id = excluded.chat_id, added_at = excluded.added_at")
    .run(planId, groupId, chatId, now());
  app.bus.emitEvent({ type: "plan_group", chatId, groupId });
}

/** The group a plan is in, if any. */
export function groupOfPlan(db: DB, planId: string): PlanGroup | undefined {
  const r = db.prepare("SELECT g.* FROM plan_groups g JOIN plan_group_plans p ON p.group_id = g.id WHERE p.plan_id = ?").get(planId);
  return r ? groupOut(r) : undefined;
}

/**
 * The groups of these plans, newest first, each with only these plans, in the order given. `planIds`
 * are the plans a person may see (the Board's), so a group none of them is in stays out.
 */
export function groupsForPlans(db: DB, planIds: string[]): BoardPlanGroup[] {
  if (!planIds.length) return [];
  const marks = planIds.map(() => "?").join(",");
  const rows = db.prepare(`SELECT plan_id, group_id FROM plan_group_plans WHERE plan_id IN (${marks})`).all(...planIds) as any[];
  const groupOf = new Map(rows.map((r) => [r.plan_id as string, r.group_id as string]));
  const gids = [...new Set(groupOf.values())];
  if (!gids.length) return [];
  // newest first; two made in the same millisecond, the later made first
  const groups = db.prepare(`SELECT id, name, created_at FROM plan_groups WHERE id IN (${gids.map(() => "?").join(",")}) ORDER BY created_at DESC, rowid DESC`).all(...gids) as any[];
  const out = new Map<string, BoardPlanGroup>(groups.map((g) => [g.id, { id: g.id, name: g.name, createdAt: g.created_at, plans: [] }]));
  for (const pid of planIds) {
    const gid = groupOf.get(pid);
    if (gid) out.get(gid)?.plans.push(pid);
  }
  return [...out.values()];
}

/** A plan's card: its chat and its author. */
export function planCard(db: DB, planId: string): { chatId: string; authorType: string; authorId: string; messageId: string; body: string } | undefined {
  const r = db.prepare("SELECT id, chat_id, author_type, author_id, body FROM messages WHERE kind = 'plan' AND json_extract(meta, '$.planId') = ? ORDER BY ts LIMIT 1").get(planId) as any;
  return r ? { chatId: r.chat_id, authorType: r.author_type, authorId: r.author_id, messageId: r.id, body: r.body } : undefined;
}

/** The service's plan-group routes (drivenagents.ts lends its scope checks, as for serviceplans.ts). */
export function registerServicePlanGroups(api: Hono<any>, app: App, scope: ServiceScope): void {
  const { db } = app;
  const me = (c: any) => c.get("service") as ServiceAccount;
  const body = async (c: any) => {
    try {
      return await c.req.json();
    } catch {
      return undefined;
    }
  };

  // make a group by its key, or get the one there is
  api.post(
    "/api/service/plan-groups",
    scope.handled(async (c) => {
      const b = await body(c);
      if (b === undefined) return c.json({ error: "the body must be JSON" }, 400);
      const req = parseGroupRequest(b);
      if ("error" in req) return c.json({ error: req.error }, 400);
      const checked = checkGroupRequest(app, scope, me(c), req);
      if ("error" in checked) return c.json({ error: checked.error }, checked.status);
      const { group, created } = joinGroup(app, checked, me(c));
      return c.json({ group, created }, created ? 201 : 200);
    }),
  );

  // put a plan the service's agent posted in a group, by the group's key
  api.post(
    "/api/service/plans/:id/plan-group",
    scope.handled(async (c) => {
      const s = me(c);
      const card = planCard(db, c.req.param("id"));
      if (!card) return c.json({ error: "no such plan" }, 404);
      scope.chatFor(s, card.chatId); // 404 for a chat none of its agents is in
      if (card.authorType !== "agent" || !drivenAgents(db, s.id).some((a) => a.id === card.authorId))
        return c.json({ error: `${s.name} may put only its own agents' plans in a plan group` }, 403);
      const b = await body(c);
      if (b === undefined) return c.json({ error: "the body must be JSON" }, 400);
      const req = parseGroupRequest(b);
      if ("error" in req) return c.json({ error: req.error }, 400);
      const checked = checkGroupRequest(app, scope, s, req);
      if ("error" in checked) return c.json({ error: checked.error }, checked.status);
      const { group, created } = joinGroup(app, checked, s, { id: c.req.param("id"), chatId: card.chatId });
      joinWithGroupName(app, group.id, c.req.param("id"), checked.req.name, group.name);
      return c.json({ group, created, plan: { id: c.req.param("id"), messageId: card.messageId } });
    }),
  );
}
