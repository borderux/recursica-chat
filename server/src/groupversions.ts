// SPDX-License-Identifier: AGPL-3.0-only
// The versions of a goal (a plan group, plangroups.ts), and the button that saves one. Off for the whole
// server unless CIRCLECHAT_GROUP_VERSIONS=on: then these routes answer 404, no table is made, and the web
// app shows nothing of it.
//
// What a version is, and saving one, are the service's. This server keeps what the service sent last, shows
// it, and tells it who pressed. A press approves nothing.
//
// - PUT /api/service/plan-groups/versions, for a goal with a plan of an agent the service drives:
//     { key, chatId, agent,
//       open: { number, state? } | null,   the version that has changes nobody saved; null when there's none.
//                                       `state`: the service's own mark for what it holds now, given back with a press
//       saved: [{ number, name?, by?, at, approved?, url? }],   every saved one, at most MAX_SAVED
//       workRoles?: [...],              who may press, as on a message's buttons; left out, everyone in the chat
//       notSaved?: { number, why } }    a press that came to nothing, and why, in one line
//   It takes the place of what was sent before. `by` is the id of the person who saved it, for one saved
//   without the button. Left out, `by` and `name` stay as they were, or are the press's.
// - GET /api/service/plan-groups/versions?key= → the state, for a press the service missed.
// - POST /api/plan-groups/:id/save-version { number, state?, name? }, for a person in the chat. The first press
//   counts, until the service answers with that number in `saved` or `notSaved`, whatever else it sends: a
//   later one is 409. So is one for a version that isn't the open one, or whose `state` isn't the one the
//   person's page showed. On the service's socket: { type: "version_save", id, key, chatId, number, state?,
//   name?, by: { type, id, handle, name, workRoles }, at }. `id` is the press's own.
// - GET /api/chats/:id/group-versions → { groups }, the goal that changed last first, for whoever sees the chat.
// - Live: the `plan_group` event of the goal's chat.
// - GET /api/service/features and GET /api/state carry groupVersions: true, only while on.
import type { Hono } from "hono";
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { now } from "./db.ts";
import { id } from "./crypto.ts";
import { groupById, groupByKey, parseGroupKey, type PlanGroup } from "./plangroups.ts";
import { pressRefusal } from "./messagebuttons.ts";
import { personHandle } from "./profile.ts";
import { drivenAgents, type ServiceAccount } from "./serviceaccounts.ts";
import type { ServiceScope } from "./serviceplans.ts";
import { parseQuestionRoles, rolesOfPerson, WorkRolesRefusal } from "./workroles.ts";

export const MAX_SAVED = 50;
export const MAX_VERSION_NAME = 60;
export const MAX_NOT_SAVED = 200;
const MAX_STATE = 64;
const MAX_URL = 2000;

/** Whether goals have versions people can save. Throws on a value it doesn't know. */
export function groupVersions(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.CIRCLECHAT_GROUP_VERSIONS ?? "").trim().toLowerCase();
  if (!raw || raw === "off") return false;
  if (raw === "on") return true;
  throw new Error(`CIRCLECHAT_GROUP_VERSIONS: "${raw}" isn't supported (use on or off, or leave it unset)`);
}
const OFF = { error: "goal versions are off" };

interface Saved {
  number: number;
  name?: string;
  /** the person's id: their name is looked up when it's shown */
  by?: string;
  at: number;
  approved?: true;
  url?: string;
}
interface Open {
  number: number;
  state?: string;
}
interface Asked extends Open {
  id: string;
  name?: string;
  by: string;
  at: number;
}
interface Kept {
  open: Open | null;
  saved: Saved[];
  workRoles?: string[];
  asked?: Asked;
  notSaved?: { number: number; why: string };
}
interface Row {
  group: PlanGroup;
  chatId: string;
  agentId: string;
  serviceId: string;
  kept: Kept;
}

class Refused extends Error {}
const no = (why: string): never => {
  throw new Refused(why);
};
const given = (v: unknown) => v !== undefined && v !== null;

function only(v: unknown, what: string, keys: readonly string[]): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) no(`${what} is { ${keys.join(", ")} }`);
  const other = Object.keys(v as object).find((k) => !keys.includes(k));
  if (other) no(`${what} takes ${keys.join(", ")} only, not ${other}`);
  return v as Record<string, unknown>;
}
const whole = (v: unknown, what: string): number => (Number.isSafeInteger(v) && (v as number) > 0 ? (v as number) : no(`${what} is a whole number from 1`));
function line(v: unknown, what: string, max: number): string {
  const t = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  return t && t.length <= max ? t : no(`${what} is one line of 1 to ${max} characters`);
}
function address(v: unknown, what: string): string {
  const u = typeof v === "string" && v.length <= MAX_URL && URL.canParse(v) ? new URL(v) : undefined;
  return u && /^https?:$/.test(u.protocol) && !u.username && !u.password ? u.href : no(`${what} is an http or https address`);
}

const stateOf = (v: unknown, what: string) => (given(v) ? { state: line(v, what, MAX_STATE) } : {});

/** What the service sent, checked. Throws why it's refused. */
function parseState(db: DB, b: Record<string, unknown>): Omit<Kept, "asked"> {
  const o = b.open === null ? null : only(b.open, "open", ["number", "state"]);
  const open = o && { number: whole(o.number, "open.number"), ...stateOf(o.state, "open.state") };
  if (!Array.isArray(b.saved) || b.saved.length > MAX_SAVED) no(`saved is a list of at most ${MAX_SAVED} versions`);
  const saved = (b.saved as unknown[]).map((raw, i): Saved => {
    const what = `saved, version ${i + 1},`;
    const v = only(raw, what, ["number", "name", "by", "at", "approved", "url"]);
    if (given(v.approved) && typeof v.approved !== "boolean") no(`${what} approved is true or false`);
    if (given(v.by) && !(typeof v.by === "string" && db.prepare("SELECT 1 FROM users WHERE id = ?").get(v.by))) no(`${what} by isn't the id of a person here`);
    return {
      number: whole(v.number, `${what} number`),
      at: whole(v.at, `${what} at`),
      ...(given(v.name) ? { name: line(v.name, `${what} name`, MAX_VERSION_NAME) } : {}),
      ...(given(v.by) ? { by: v.by as string } : {}),
      ...(v.approved === true ? { approved: true as const } : {}),
      ...(given(v.url) ? { url: address(v.url, `${what} url`) } : {}),
    };
  });
  if (new Set(saved.map((v) => v.number)).size !== saved.length) no("saved has a number twice");
  if (open && saved.some((v) => v.number === open.number)) no(`version ${open.number} is open and saved at once`);
  // an empty list may be a service that found no role: it never opens the button to all (messagebuttons.ts)
  if (Array.isArray(b.workRoles) && !b.workRoles.length) no("workRoles names no role: leave it out when everyone in the chat may save a version");
  const roles = parseQuestionRoles(db, b.workRoles, true);
  const ns = given(b.notSaved) ? only(b.notSaved, "notSaved", ["number", "why"]) : undefined;
  return {
    open,
    saved: saved.sort((x, y) => y.number - x.number),
    ...(roles ? { workRoles: JSON.parse(roles) as string[] } : {}),
    ...(ns ? { notSaved: { number: whole(ns.number, "notSaved.number"), why: line(ns.why, "notSaved.why", MAX_NOT_SAVED) } } : {}),
  };
}

/** What is kept once the service has sent `next`: who saved a version and its name stay, or are the press's. */
export function keepVersions(next: Omit<Kept, "asked">, was?: Kept): Kept {
  const saved = next.saved.map((v) => {
    const had = was?.saved.find((x) => x.number === v.number) ?? (was?.asked?.number === v.number ? was.asked : undefined);
    const name = v.name ?? had?.name;
    const by = v.by ?? had?.by;
    return { ...v, ...(name ? { name } : {}), ...(by ? { by } : {}) };
  });
  // news about anything else leaves a press waiting
  const waits = was?.asked && !saved.some((v) => v.number === was.asked!.number) && next.notSaved?.number !== was.asked.number;
  return { ...next, saved, ...(waits ? { asked: was!.asked } : {}) };
}

export function groupVersionTables(db: DB): void {
  db.exec(`CREATE TABLE IF NOT EXISTS group_versions (
      group_id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, agent_id TEXT NOT NULL, service_id TEXT NOT NULL, state TEXT NOT NULL, changed_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS group_versions_chat ON group_versions(chat_id);`);
}

function rowOf(db: DB, group: PlanGroup | undefined): Row | undefined {
  const r = group && (db.prepare("SELECT * FROM group_versions WHERE group_id = ?").get(group.id) as any);
  return r ? { group: group!, chatId: r.chat_id, agentId: r.agent_id, serviceId: r.service_id, kept: JSON.parse(r.state) as Kept } : undefined;
}
function write(app: App, r: Row): void {
  app.db
    .prepare("INSERT INTO group_versions(group_id, chat_id, agent_id, service_id, state, changed_at) VALUES(?,?,?,?,?,?) ON CONFLICT(group_id) DO UPDATE SET chat_id = excluded.chat_id, agent_id = excluded.agent_id, state = excluded.state, changed_at = excluded.changed_at")
    .run(r.group.id, r.chatId, r.agentId, r.serviceId, JSON.stringify(r.kept), now());
  app.bus.emitEvent({ type: "plan_group", chatId: r.chatId, groupId: r.group.id });
}

const nameOf = (db: DB, uid: string) => (db.prepare("SELECT name FROM users WHERE id = ?").get(uid) as { name: string } | undefined)?.name ?? "";

/** A press as the service hears of it. */
const pressOut = (db: DB, r: Row, a: Asked) => ({
  id: a.id,
  key: r.group.key,
  chatId: r.chatId,
  number: a.number,
  ...(a.state ? { state: a.state } : {}),
  ...(a.name ? { name: a.name } : {}),
  by: { type: "user", id: a.by, handle: personHandle(db as any, a.by) ?? "", name: nameOf(db, a.by), workRoles: rolesOfPerson(db, a.by) },
  at: a.at,
});
const forService = (db: DB, r: Row) => {
  const { asked, ...kept } = r.kept;
  return { key: r.group.key, chatId: r.chatId, ...kept, asked: asked ? pressOut(db, r, asked) : null };
};
/** A goal's versions as people see them. `may`: this person may save the open one. */
const forPerson = (app: App, r: Row, uid: string) => {
  const who = (uid: string | undefined) => (uid ? { by: { id: uid, name: nameOf(app.db, uid) } } : {});
  const { asked, workRoles: _, ...kept } = r.kept;
  return {
    groupId: r.group.id,
    name: r.group.name,
    ...kept,
    saved: kept.saved.map(({ by, ...v }) => ({ ...v, ...who(by) })),
    ...(asked ? { asked: { number: asked.number, ...(asked.name ? { name: asked.name } : {}), ...who(asked.by) } } : {}),
    may: !saveRefusal(app, r, uid),
  };
};

/** Why this person can't save the open version, or undefined when they can. */
function saveRefusal(app: App, r: Row, uid: string): { why: string; status: 403 | 409 } | undefined {
  if (!app.svc.isMember(r.chatId, "user", uid)) return { why: "Only people in this chat can save a version.", status: 403 };
  const role = pressRefusal(app.db, r.kept, uid);
  if (role) return { why: role, status: 403 };
  if ((app.svc.chat(r.chatId) as any)?.archivedAt) return { why: "This chat is archived. Restore it first.", status: 409 };
  // nobody would save it: say so
  if (!app.svc.isMember(r.chatId, "agent", r.agentId) || !drivenAgents(app.db, r.serviceId).some((a) => a.id === r.agentId)) return { why: "The agent isn't in this chat any more, so nothing would be saved.", status: 409 };
  return undefined;
}

/** The service's two routes (serviceplans.ts's scope checks). Called from drivenagents.ts, before the session check. */
export function registerServiceGroupVersions(api: Hono<any>, app: App, scope: ServiceScope): void {
  const { db, svc } = app;
  if (groupVersions()) groupVersionTables(db);
  const me = (c: any) => c.get("service") as ServiceAccount;
  api.get("/api/service/plan-groups/versions", (c) => {
    if (!groupVersions()) return c.json(OFF, 404);
    const r = rowOf(db, groupByKey(db, c.req.query("key") ?? ""));
    return r && r.serviceId === me(c).id ? c.json(forService(db, r)) : c.json({ error: "no versions for that key" }, 404);
  });
  api.put(
    "/api/service/plan-groups/versions",
    scope.handled(async (c) => {
      if (!groupVersions()) return c.json(OFF, 404);
      const s = me(c);
      const raw = await c.req.json().catch(() => undefined);
      try {
        const b = only(raw, "the body", ["key", "chatId", "agent", "open", "saved", "workRoles", "notSaved"]);
        const key = parseGroupKey(b.key);
        if (typeof key !== "string") return c.json(key, 400);
        const chat = scope.chatFor(s, String(b.chatId ?? ""));
        const agent = scope.agentFor(s, b.agent as string);
        if (!svc.isMember(chat.id, "agent", agent.id)) return c.json({ error: `@${agent.handle} isn't in that chat` }, 409);
        const group = groupByKey(db, key);
        const mine = new Set(drivenAgents(db, s.id).map((a) => a.id));
        const plans = group ? (db.prepare("SELECT m.author_id FROM plan_group_plans p JOIN messages m ON m.kind = 'plan' AND json_extract(m.meta, '$.planId') = p.plan_id WHERE p.group_id = ? AND p.chat_id = ?").all(group.id, chat.id) as { author_id: string }[]) : [];
        const was = rowOf(db, group);
        if (!group || !plans.some((p) => mine.has(p.author_id)) || (was && was.serviceId !== s.id)) return c.json({ error: `no plan group ${key} with a plan of ${s.name}'s agents in that chat` }, 404);
        const next: Row = { group, chatId: chat.id, agentId: agent.id, serviceId: s.id, kept: keepVersions(parseState(db, b), was?.kept) };
        // the same once more changes nothing, so nobody's page loads again
        if (!was || was.chatId !== next.chatId || was.agentId !== next.agentId || JSON.stringify(was.kept) !== JSON.stringify(next.kept)) write(app, next);
        return c.json(forService(db, next));
      } catch (e) {
        if (e instanceof Refused || e instanceof WorkRolesRefusal) return c.json({ error: e.message }, 400);
        throw e;
      }
    }),
  );
}

/** The people's two routes. Called from api.ts after the session check. */
export function registerGroupVersions(api: Hono<any>, app: App, can: { seesChat: (u: any, chatId: string) => boolean }): void {
  const { db } = app;
  api.get("/api/chats/:id/group-versions", (c: any) => {
    if (!groupVersions()) return c.json(OFF, 404);
    const u = c.get("user");
    const chatId = c.req.param("id");
    if (!app.svc.chat(chatId) || !can.seesChat(u, chatId)) return c.json({ error: "no such chat" }, 404);
    const ids = db.prepare("SELECT group_id FROM group_versions WHERE chat_id = ? ORDER BY changed_at DESC, rowid DESC").all(chatId) as { group_id: string }[];
    return c.json({ groups: ids.map((x) => rowOf(db, groupById(db, x.group_id))).filter((r) => !!r).map((r) => forPerson(app, r!, u.id)) });
  });
  api.post("/api/plan-groups/:id/save-version", async (c: any) => {
    if (!groupVersions()) return c.json(OFF, 404);
    const u = c.get("user");
    const raw = await c.req.json().catch(() => undefined);
    // no await from here on: two presses at once are taken one after the other
    const r = rowOf(db, groupById(db, c.req.param("id")));
    if (!r || !can.seesChat(u, r.chatId)) return c.json({ error: "no such plan group" }, 404);
    let asked: Asked;
    try {
      const b = only(raw, "the body", ["number", "state", "name"]);
      const name = typeof b.name === "string" && !b.name.trim() ? undefined : b.name;
      asked = { id: id("vs_"), number: whole(b.number, "number"), ...stateOf(b.state, "state"), ...(given(name) ? { name: line(name, "The version's name", MAX_VERSION_NAME) } : {}), by: u.id, at: now() };
    } catch (e) {
      if (e instanceof Refused) return c.json({ error: e.message }, 400);
      throw e;
    }
    const why = saveRefusal(app, r, u.id);
    if (why) return c.json({ error: why.why }, why.status);
    if (r.kept.asked) return c.json({ error: "Someone is saving this version already." }, 409);
    if (r.kept.open?.number !== asked.number) return c.json({ error: `Version ${asked.number} isn't open any more.` }, 409);
    if (r.kept.open.state !== asked.state) return c.json({ error: `Version ${asked.number} has just changed. Look at it once more, then save it.` }, 409);
    const { notSaved: _, ...kept } = r.kept;
    const next = { ...r, kept: { ...kept, asked } };
    write(app, next);
    app.driven.versionSave(r.serviceId, pressOut(db, next, asked));
    return c.json({ group: forPerson(app, next, u.id) });
  });
}
