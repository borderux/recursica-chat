// SPDX-License-Identifier: AGPL-3.0-only
// Work roles: what a person does on the team, such as "Reviewer" or "Approver", declared per install,
// so a service can ask a question that only people in some roles may answer. Separate from the access
// rank in users.role (owner, admin, builder, member), which this never reads or changes. The web app
// calls them "Roles".
//
// - The file: CIRCLECHAT_WORK_ROLES_FILE, { "roles": ["Role A", "Role B"], "newPeople"?: ["Role A"],
//   "unlisted"?: ["Role B"] }. `unlisted`: roles on `roles` that answer the questions they're on like any
//   other, but are never shown on a task (a question's "who can answer", its refusal, the assignee), such
//   as a role every question lists. A question whose roles are all unlisted shows them.
//   `roles`: 1 to 32 names, each 1 to 40 characters with no spaces at either end and no control
//   characters, unique ignoring case. `newPeople`: roles every account gets when it's created, each on
//   `roles`. Unset or missing: the feature is off, and nothing new shows anywhere. A file that can't be
//   read or doesn't pass the checks logs one error, and the feature is off (fail closed).
// - Storage: one table of its own, never upstream's: user_work_roles (user_id, role), one row per role a
//   person holds. A role later taken out of the file stays in the table but is ignored: not shown, and
//   it lets nobody answer. Names match ignoring case; the file's spelling is the one shown. The rows go
//   with the account (ON DELETE CASCADE, and deleteperson.ts).
// - New accounts: a TEMP trigger on users, kept on the server's connection while the feature is on,
//   gives each new account the `newPeople` roles, whatever made it (setup, an admin adding a person, a
//   seed file, any later way in). The roles it gives sit in a TEMP table, so nothing about them is
//   written into the database's schema.
// - The list is for signed-in people and services only, never the public GET /api/state:
//   GET /api/work-roles (a session) and GET /api/service/work-roles (a service's token) answer
//   { workRoles: { roles } }, or { workRoles: null } while off.
// - People's routes: GET /api/users carries each person's `workRoles` while on (api.ts).
//   PUT /api/users/:id/work-roles { workRoles } sets them: admins only, names on the list only
//   (registerWorkRoles below).
// - Questions (taskcomments.ts): a service may post a question with `workRoles` beside `choices`. Each
//   name must be on the list, or 400. They're kept in a nullable column of task_comments, work_roles (a
//   JSON list), and show as `workRoles` on the question, in people's and services' routes and events.
//   No role means no permission, and nothing falls back to "anyone may answer" (answerRefusal, 403
//   with a plain reason each time):
//     - while on, a person who holds no role answers no question at all;
//     - a question with no roles takes an answer from anyone who sees the task and holds any role;
//     - a question with roles takes one only from a person who holds one of them;
//     - a question whose roles are all gone from the file, or that has roles while the feature is
//       off, takes an answer from no one.
//   While off, a question with no roles takes anyone who sees the task, as before.
// - Services see a person's roles as `workRoles` on a comment's `author` and on a question's
//   `answer.by`, in their comment routes and their socket's task_comment events (taskcomments.ts,
//   drivenagents.ts), like verifiedDomain. Present only when the person holds a role and the feature is
//   on, and never on an agent.
// - The same goes for a request to an agent a service drives (drivenagents.ts): a person's @mention or
//   direct message carries their roles as `from.workRoles`, on the socket's service_request and in the
//   request routes, so the service can check who asked before it acts: the roles they hold when the
//   service reads the request.
import { existsSync, readFileSync } from "node:fs";
import type { Hono } from "hono";
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { deactivatedIds } from "./deactivate.ts";
import { personHandle } from "./profile.ts";

export interface WorkRolesConfig {
  roles: string[];
  newPeople: string[];
  /** Roles that answer the questions they're on like any other, but are never shown on a task. */
  unlisted?: string[];
}

export const MAX_ROLES = 32;
export const MAX_ROLE_NAME = 40;
const CONTROL = /[\u0000-\u001f\u007f]/;
const key = (s: string) => s.toLowerCase();

// ---------------------------------------------------------------- the file

/** Checks a work roles file's contents. Throws with the first problem found. */
export function parseWorkRoles(raw: unknown): WorkRolesConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("the file must be an object");
  const top = raw as Record<string, unknown>;
  for (const k of Object.keys(top)) if (k !== "roles" && k !== "newPeople" && k !== "unlisted") throw new Error(`unknown field "${k}"`);
  if (!Array.isArray(top.roles)) throw new Error('"roles" must be a list of names');
  if (top.roles.length < 1 || top.roles.length > MAX_ROLES) throw new Error(`"roles" needs 1 to ${MAX_ROLES} names, not ${top.roles.length}`);
  const seen = new Map<string, string>();
  const roles = top.roles.map((r, i) => {
    if (typeof r !== "string" || !r.length || r.length > MAX_ROLE_NAME || r.trim() !== r || CONTROL.test(r))
      throw new Error(`role ${i + 1} must be 1 to ${MAX_ROLE_NAME} characters, with no spaces at either end`);
    if (seen.has(key(r))) throw new Error(`the role "${r}" is listed twice`);
    seen.set(key(r), r);
    return r;
  });
  let newPeople: string[] = [];
  if (top.newPeople !== undefined) {
    if (!Array.isArray(top.newPeople)) throw new Error('"newPeople" must be a list of role names');
    const given = new Set<string>();
    newPeople = top.newPeople.map((r, i) => {
      const name = typeof r === "string" ? seen.get(key(r)) : undefined;
      if (!name) throw new Error(`newPeople ${i + 1}, ${JSON.stringify(r)}, isn't one of "roles"`);
      if (given.has(name)) throw new Error(`newPeople lists "${name}" twice`);
      given.add(name);
      return name;
    });
  }
  let unlisted: string[] = [];
  if (top.unlisted !== undefined) {
    if (!Array.isArray(top.unlisted)) throw new Error('"unlisted" must be a list of role names');
    unlisted = top.unlisted.map((r, i) => {
      const name = typeof r === "string" ? seen.get(key(r)) : undefined;
      if (!name) throw new Error(`unlisted ${i + 1}, ${JSON.stringify(r)}, isn't one of "roles"`);
      return name;
    });
    if (new Set(unlisted).size !== unlisted.length) throw new Error("unlisted lists a role twice");
  }
  return { roles, newPeople, ...(unlisted.length ? { unlisted } : {}) };
}

/** A question's roles as people see them: the unlisted ones left out, unless they're all it has. */
export function shownRoles(c: WorkRolesConfig | null, roles: string[]): string[] {
  const hidden = new Set((c?.unlisted ?? []).map(key));
  const shown = roles.filter((r) => !hidden.has(key(r)));
  return shown.length ? shown : roles;
}

/**
 * The install's work roles, from CIRCLECHAT_WORK_ROLES_FILE. Unset: null, the feature is off. A file
 * that's missing, can't be read or doesn't pass the checks logs one error, and the feature is off.
 */
export function loadWorkRoles(env: NodeJS.ProcessEnv = process.env, log: (line: string) => void = console.error): WorkRolesConfig | null {
  const file = env.CIRCLECHAT_WORK_ROLES_FILE ?? "";
  if (!file) return null;
  if (!existsSync(file)) {
    log(`Work roles: ${file} doesn't exist, so work roles are off.`);
    return null;
  }
  try {
    return parseWorkRoles(JSON.parse(readFileSync(file, "utf8")));
  } catch (e) {
    log(`Work roles: ${file} can't be used, so work roles are off: ${(e as Error).message}`);
    return null;
  }
}

const configs = new WeakMap<DB, { c: WorkRolesConfig | null }>();

/** This server's work roles, or null when off: read from the environment the first time they're needed. */
export function workRolesOf(db: DB): WorkRolesConfig | null {
  let held = configs.get(db);
  if (!held) {
    held = { c: loadWorkRoles() };
    configs.set(db, held);
    newPeopleTrigger(db, held.c);
  }
  return held.c;
}

/** Sets the work roles directly, in place of the file (tests, and a server that loads them itself). null: off. */
export function useWorkRoles(db: DB, c: WorkRolesConfig | null): void {
  configs.set(db, { c });
  newPeopleTrigger(db, c);
}

// ---------------------------------------------------------------- the tables

const ready = new WeakSet<object>();
/** Creates the table once per database. */
export function workRolesTables(db: DB): void {
  if (ready.has(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS user_work_roles (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    PRIMARY KEY(user_id, role)
  );`);
  ready.add(db);
}

/** The TEMP trigger that gives new accounts the newPeople roles: there while some are set, gone otherwise. */
function newPeopleTrigger(db: DB, c: WorkRolesConfig | null): void {
  db.exec("DROP TRIGGER IF EXISTS temp.user_work_roles_new_people; DROP TABLE IF EXISTS temp.work_roles_new_people;");
  if (!c?.newPeople.length) return;
  workRolesTables(db);
  db.exec("CREATE TEMP TABLE work_roles_new_people (role TEXT PRIMARY KEY)");
  const put = db.prepare("INSERT INTO temp.work_roles_new_people(role) VALUES(?)");
  for (const r of c.newPeople) put.run(r);
  db.exec(`CREATE TEMP TRIGGER user_work_roles_new_people AFTER INSERT ON main.users BEGIN
    INSERT OR IGNORE INTO main.user_work_roles(user_id, role) SELECT NEW.id, role FROM temp.work_roles_new_people;
  END;`);
}

/** The roles on the list that match these names, in the list's order and spelling; and the names that don't. */
function onList(c: WorkRolesConfig, names: string[]): { known: string[]; unknown: string[] } {
  const want = new Set(names.map(key));
  const known = c.roles.filter((r) => want.has(key(r)));
  const listed = new Set(c.roles.map(key));
  return { known, unknown: names.filter((n) => !listed.has(key(n))) };
}

/** A person's work roles: those on the list now, in its order. [] when off. */
export function rolesOfPerson(db: DB, userId: string): string[] {
  const c = workRolesOf(db);
  if (!c) return [];
  workRolesTables(db);
  const held = (db.prepare("SELECT role FROM user_work_roles WHERE user_id = ?").all(userId) as any[]).map((r) => String(r.role));
  return onList(c, held).known;
}

/**
 * Sets a person's work roles to these, from the list. Rows for roles no longer on the list stay as they
 * are (ignored while they're off it). Returns the person's roles now.
 */
export function setRolesOfPerson(db: DB, userId: string, names: string[]): string[] {
  const c = workRolesOf(db);
  if (!c) return [];
  workRolesTables(db);
  const listed = new Set(c.roles.map(key));
  const held = (db.prepare("SELECT role FROM user_work_roles WHERE user_id = ?").all(userId) as any[]).map((r) => String(r.role));
  const del = db.prepare("DELETE FROM user_work_roles WHERE user_id = ? AND role = ?");
  const put = db.prepare("INSERT INTO user_work_roles(user_id, role) VALUES(?, ?)");
  db.exec("BEGIN");
  try {
    for (const r of held) if (listed.has(key(r))) del.run(userId, r);
    for (const r of onList(c, names).known) put.run(userId, r);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return rolesOfPerson(db, userId);
}

// ---------------------------------------------------------------- what people's routes gain

/** GET /api/work-roles and GET /api/service/work-roles: `{ workRoles: { roles, unlisted } }`, or `{ workRoles: null }` while off. */
export function workRolesList(db: DB): { workRoles: { roles: string[]; unlisted: string[] } | null } {
  const c = workRolesOf(db);
  return { workRoles: c ? { roles: [...c.roles], unlisted: [...(c.unlisted ?? [])] } : null };
}

/** What each person in GET /api/users gains: their `workRoles` while on, else nothing. */
export function personWorkRoles(db: DB, userId: string): { workRoles?: string[] } {
  return workRolesOf(db) ? { workRoles: rolesOfPerson(db, userId) } : {};
}

// ---------------------------------------------------------------- questions

/** A request about work roles that can't be done: the status to answer with, and why. */
export class WorkRolesRefusal extends Error {
  readonly status: 400 | 403 | 404;
  constructor(status: 400 | 403 | 404, message: string) {
    super(message);
    this.status = status;
  }
}

const names = (raw: unknown, what: string): string[] => {
  if (!Array.isArray(raw) || raw.some((r) => typeof r !== "string")) throw new WorkRolesRefusal(400, `${what} must be a list of role names`);
  return raw as string[];
};
/** The 400 for names that aren't on the list. */
const notOnList = (c: WorkRolesConfig, unknown: string[]) =>
  new WorkRolesRefusal(
    400,
    `${unknown.map((x) => `"${x.slice(0, MAX_ROLE_NAME + 10)}"`).join(", ")} ${unknown.length === 1 ? "isn't a role" : "aren't roles"} on this server. The roles are: ${c.roles.join(", ")}.`,
  );

/**
 * A question's work roles from a service's request, as JSON for the work_roles column, or null for none
 * (absent, null or empty). Only on a question, and every name on the list; otherwise a 400.
 */
export function parseQuestionRoles(db: DB, raw: unknown, isQuestion: boolean): string | null {
  if (raw === undefined || raw === null) return null;
  const given = names(raw, "workRoles");
  if (!given.length) return null;
  if (!isQuestion) throw new WorkRolesRefusal(400, "workRoles go only on a question, beside its choices");
  const c = workRolesOf(db);
  if (!c) throw new WorkRolesRefusal(400, "Work roles are off on this server, so a question can't be for a role. Send it without workRoles.");
  const { known, unknown } = onList(c, given);
  if (unknown.length) throw notOnList(c, unknown);
  return JSON.stringify(known);
}

/** The names in a question's work_roles column, as they were posted. [] for none. */
function storedRoles(stored: unknown): string[] {
  if (typeof stored !== "string" || !stored) return [];
  try {
    const v = JSON.parse(stored);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** A question's work roles that are on the list now, from its column. [] for none, and when off. */
export function questionRoles(db: DB, stored: unknown): string[] {
  const c = workRolesOf(db);
  return c ? onList(c, storedRoles(stored)).known : [];
}

/** What a question's JSON gains: `workRoles` when it has some now, else nothing. */
export function questionRolesField(db: DB, stored: unknown): { workRoles?: string[] } {
  const r = questionRoles(db, stored);
  return r.length ? { workRoles: r } : {};
}

const article = (name: string) => (/^[aeiou]/i.test(name) ? `an ${name}` : `a ${name}`);
/** "x", "x or y", "x, y or z" */
export const orList = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} or ${xs[xs.length - 1]}`);

/**
 * Why a person may not answer a question for these roles, in plain words: which role can, then the people
 * in the chat who hold one (`people`), or that nobody there does. `people` undefined: the chat isn't known,
 * so nothing is said of who is in it. web/src/workroles.ts says the same on the card.
 */
export const refusalText = (roles: string[], people?: string[]) => {
  const who = orList(roles.map(article));
  const then = !people ? "" : people.length ? ` ${orList(people)} can confirm it.` : ` Nobody in this chat is ${who}. Someone in this chat can add one.`;
  return `Only ${who} can confirm this.${then}`;
};

/**
 * The names of the people in a chat who may answer a question for these roles: its members who hold one,
 * never anyone outside the chat, nor a deactivated person. By name, else username.
 */
function whoCan(db: DB, chatId: string, roles: string[]): string[] {
  const want = new Set(roles.map(key));
  const off = deactivatedIds(db);
  const rows = db.prepare("SELECT u.id, u.name FROM chat_members m JOIN users u ON u.id = m.member_id WHERE m.chat_id = ? AND m.member_type = 'user' ORDER BY u.name, u.id").all(chatId) as { id: string; name: string }[];
  return rows.filter((p) => !off.has(p.id) && rolesOfPerson(db, p.id).some((r) => want.has(key(r)))).map((p) => p.name.trim() || `@${personHandle(db, p.id) ?? ""}`);
}

/** Why a person who holds no role may not answer a question that is for no role in particular. */
export const NO_ROLE_TEXT = "You have no role yet, so you can't answer questions. An admin can give you a role on the People page.";

/** Why no one may answer a question whose roles are all gone from this server. */
export const goneText = (roles: string[]) =>
  `This question is for ${orList(roles)}, ${roles.length === 1 ? "a role" : "roles"} no longer on this server, so no one can answer it.`;

/**
 * Why this person may not answer a question with these stored roles, or "" when they may. Fails
 * closed: nothing falls back to anyone.
 * - the question's roles are all gone from the file, or the feature is off: no one;
 * - while on, a person who holds no role: no question;
 * - a question with roles: only a person who holds one of them. It says who in the task's chat does,
 *   to a person with no role too.
 */
export function answerRefusal(db: DB, stored: unknown, userId: string, chatId?: string): string {
  const asked = storedRoles(stored);
  const c = workRolesOf(db);
  const roles = c ? onList(c, asked).known : [];
  if (asked.length && !roles.length) return goneText(asked);
  if (!c) return "";
  const mine = new Set(rolesOfPerson(db, userId).map(key));
  if (!roles.length) return mine.size ? "" : NO_ROLE_TEXT;
  return roles.some((r) => mine.has(key(r))) ? "" : refusalText(shownRoles(c, roles), chatId ? whoCan(db, chatId, roles) : undefined);
}

// ---------------------------------------------------------------- what services see

type Who = { type: string; id: string };
const withRoles = <T extends Who>(db: DB, who: T): T => {
  if (who.type !== "user") return who;
  const r = rolesOfPerson(db, who.id);
  return r.length ? { ...who, workRoles: r } : who;
};

/**
 * A comment as a service sees it: `workRoles` on its author, and on its answer's `by`, for a person who
 * holds any while the feature is on. A copy: the comment given is left as it was.
 */
export function rolesForService<C extends { author: Who; answer?: { by: Who } | null }>(db: DB, comment: C): C {
  if (!comment || typeof comment !== "object" || !comment.author || !workRolesOf(db)) return comment;
  return {
    ...comment,
    author: withRoles(db, comment.author),
    ...(comment.answer ? { answer: { ...comment.answer, by: withRoles(db, comment.answer.by) } } : {}),
  };
}

/**
 * What a service request's `from` gains (drivenagents.ts): the person's `workRoles`, when the sender is
 * a person who holds any while the feature is on. Nothing for an agent, a trigger or a service.
 */
export function senderRoles(db: DB, fromType: string, fromId: string): { workRoles?: string[] } {
  if (fromType !== "user" || !workRolesOf(db)) return {};
  const r = rolesOfPerson(db, fromId);
  return r.length ? { workRoles: r } : {};
}

/**
 * What a person gains among a chat's `members` as a service sees them (drivenagents.ts): their name, and
 * while the feature is on their `workRoles`, a list, empty when they hold none or are deactivated.
 */
export function memberRoles(db: DB, userId: string): { name: string; workRoles?: string[] } {
  const name = String((db.prepare("SELECT name FROM users WHERE id = ?").get(userId) as { name?: string } | undefined)?.name ?? "");
  return workRolesOf(db) ? { name, workRoles: deactivatedIds(db).has(userId) ? [] : rolesOfPerson(db, userId) } : { name };
}

// ---------------------------------------------------------------- the routes

/** GET /api/service/work-roles, for a service's token (registered with the service routes, drivenagents.ts). */
export function registerServiceWorkRoles(api: Hono<any>, app: App): void {
  api.get("/api/service/work-roles", (c) => c.json(workRolesList(app.db)));
}

/**
 * Behind the session check. GET /api/work-roles: the list, or null while off. PUT
 * /api/users/:id/work-roles { workRoles }: an admin (admin or owner) sets a person's work roles, any
 * number from the list, replacing the ones they hold. Off: 404. Not an admin: 403. A name not on the
 * list: 400. Returns { workRoles }, the person's roles now.
 */
export function registerWorkRoles(api: Hono<any>, app: App, can: { isAdmin: (u: any) => boolean }): void {
  const { db } = app;
  workRolesOf(db); // reads the file now, so new accounts get their roles from the first one
  api.get("/api/work-roles", (c) => c.json(workRolesList(db)));
  api.put("/api/users/:id/work-roles", async (c) => {
    let body: any;
    try {
      body = await c.req.json();
    } catch {
      body = undefined;
    }
    try {
      const cfg = workRolesOf(db);
      if (!cfg) throw new WorkRolesRefusal(404, "Work roles are off on this server");
      if (!can.isAdmin(c.get("user"))) throw new WorkRolesRefusal(403, "Only admins can set a person's roles");
      const uid = c.req.param("id");
      if (!db.prepare("SELECT 1 FROM users WHERE id = ?").get(uid)) throw new WorkRolesRefusal(404, "no such person");
      const given = names(body && typeof body === "object" ? body.workRoles : undefined, "workRoles");
      const { unknown } = onList(cfg, given);
      if (unknown.length) throw notOnList(cfg, unknown);
      return c.json({ workRoles: setRolesOfPerson(db, uid, given) });
    } catch (e) {
      if (e instanceof WorkRolesRefusal) return c.json({ error: e.message }, e.status);
      throw e;
    }
  });
}
