// SPDX-License-Identifier: AGPL-3.0-only
// Work roles: what a person does on the team, such as "Reviewer" or "Approver", declared per install,
// so a service can ask a question that only people in some roles may answer. Separate from the access
// rank in users.role (owner, admin, builder, member), which this never reads or changes. The web app
// calls them "Roles".
//
// - The file: CIRCLECHAT_WORK_ROLES_FILE, { "roles": ["Role A", "Role B"], "newPeople"?: ["Role A"] }.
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
// - People's routes: GET /api/state carries `workRoles: { roles }` while on (api.ts). GET /api/users
//   carries each person's `workRoles` while on (api.ts). PUT /api/users/:id/work-roles { workRoles }
//   sets them: admins only, names on the list only (registerWorkRoles below).
// - Questions (taskcomments.ts): a service may post a question with `workRoles` beside `choices`. Each
//   name must be on the list, or 400. They're kept in a nullable column of task_comments, work_roles (a
//   JSON list), and show as `workRoles` on the question, in people's and services' routes and events.
//   An answer from a person who holds none of them is 403 with a plain reason (answerRefusal). No roles
//   (absent, empty, or all of them since taken out of the file): anyone who sees the task answers.
// - Services see a person's roles as `workRoles` on a comment's `author` and on a question's
//   `answer.by`, in their comment routes and their socket's task_comment events (taskcomments.ts,
//   drivenagents.ts), like verifiedDomain. Present only when the person holds a role and the feature is
//   on, and never on an agent.
import { existsSync, readFileSync } from "node:fs";
import type { Hono } from "hono";
import type { App } from "./app.ts";
import type { DB } from "./db.ts";

export interface WorkRolesConfig {
  roles: string[];
  newPeople: string[];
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
  for (const k of Object.keys(top)) if (k !== "roles" && k !== "newPeople") throw new Error(`unknown field "${k}"`);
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
  return { roles, newPeople };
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

/** What GET /api/state gains: `workRoles: { roles }` while on, else nothing. */
export function workRolesState(db: DB): { workRoles?: { roles: string[] } } {
  const c = workRolesOf(db);
  return c ? { workRoles: { roles: [...c.roles] } } : {};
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

/** A question's work roles that are on the list now, from its column. [] for none, and when off. */
export function questionRoles(db: DB, stored: unknown): string[] {
  const c = workRolesOf(db);
  if (!c || typeof stored !== "string" || !stored) return [];
  try {
    const v = JSON.parse(stored);
    return Array.isArray(v) ? onList(c, v.filter((x) => typeof x === "string")).known : [];
  } catch {
    return [];
  }
}

/** What a question's JSON gains: `workRoles` when it has some now, else nothing. */
export function questionRolesField(db: DB, stored: unknown): { workRoles?: string[] } {
  const r = questionRoles(db, stored);
  return r.length ? { workRoles: r } : {};
}

const article = (name: string) => (/^[aeiou]/i.test(name) ? `an ${name}` : `a ${name}`);
/** "x", "x or y", "x, y or z" */
export const orList = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} or ${xs[xs.length - 1]}`);

/** Why a person may not answer a question for these roles, in plain words. */
export const refusalText = (roles: string[]) => `This question is for ${orList(roles.map(article))}. An admin can give you a role on the People page.`;

/** Why this person may not answer a question with these stored roles, or "" when they may. */
export function answerRefusal(db: DB, stored: unknown, userId: string): string {
  const roles = questionRoles(db, stored);
  if (!roles.length) return "";
  const mine = new Set(rolesOfPerson(db, userId).map(key));
  return roles.some((r) => mine.has(key(r))) ? "" : refusalText(roles);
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

// ---------------------------------------------------------------- people's routes

/**
 * PUT /api/users/:id/work-roles { workRoles }, behind the session check: an admin (admin or owner) sets a
 * person's work roles, any number from the list, replacing the ones they hold. Off: 404. Not an admin:
 * 403. A name not on the list: 400. Returns { workRoles }, the person's roles now.
 */
export function registerWorkRoles(api: Hono<any>, app: App, can: { isAdmin: (u: any) => boolean }): void {
  const { db } = app;
  workRolesOf(db); // reads the file now, so new accounts get their roles from the first one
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
