// SPDX-License-Identifier: AGPL-3.0-only
// A question passed on to somebody else: a person who may answer it, but doesn't know, picks a role or one
// person to ask instead (taskcomments.ts asks and answers questions). A service's to offer, with its own
// words and its own list. A question without `passOn` is as before.
//
// - Asking: a service's question may take, beside its choices,
//     passOn: { label, to: [{ value, label, workRoles, expected? }] }
//   `label`: the button's words, 1 to 40 characters. `to`: 1 to 12 roles to choose from, in the order shown;
//   `workRoles`: the work roles (workroles.ts) that count as it, any of them. A name this server doesn't have
//   counts as nobody having it. `expected: true`, on one at most: the role likely to know. One person by name
//   can always be picked too. An approval (a choice whose value is "approve") takes no passOn.
// - A question may also be for one person: forPerson: "<user id>", somebody in the task's chat, and then it
//   takes no workRoles. Only they may answer it, and they need a role as for every question. It shows as
//   `forPerson: { type, id, name, handle }`.
// - GET /api/tasks/:id/comments/:cid/pass-on, for a person who may answer it: { mayAdd, roles: [{ value, label,
//   expected?, you?, here, outside }], people: { here, outside } }, each person { id, name, handle, canAnswer }. `here`:
//   in the chat. `outside`: not in it, only for a person who may add members to this chat, and for a role only
//   when nobody in the chat has it. `you: true`: the person asking has the role. Never the person asking, nor a deactivated one. No service and no agent
//   reads this list: they see only who is in their chats.
// - POST the same path { to?, person?, add? }. `to`: a role's value; `person`: one person's id; `add: true`: that
//   person isn't in the chat, so add them first, as POST /api/chats/:id/members does. The right to add is checked
//   again here. With `to` alone, it goes to everyone in the chat with that role; to nobody, and the matter stays
//   open for that role, when no one there has it.
// - Passing on isn't an answer, and it ends the question, in one statement: it takes only one with no answer that
//   isn't closed, so an answer and a passing never both count (409 for the second). The question then carries
//     passedOn: { at, by, to?: { value, label }, people, added?: true }, and closed: { at, passedOn: true }.
//   Its service asks the people anew, and may close it once more with the choice it goes on with (questionclosed.ts).
// - Storage: three nullable columns of task_comments: pass_on, passed_on and for_person.
// - It sends the chat's event when somebody was added, then task_comment and task. No agent wakes.
// - GET /api/service/features carries questionPassing, always true.
import type { Hono } from "hono";
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { now } from "./db.ts";
import { deactivatedIds } from "./deactivate.ts";
import { deliverWaiting } from "./notinchat.ts";
import { moveOnAnswer } from "./taskanswered.ts";
import { CHOICE_VALUE, CommentRefusal, announce, authorOf, openQuestionsOf, storedChoices, table, type Author, type Choice, type TaskComment } from "./taskcomments.ts";
import { answerRefusal, rolesOfPerson, workRolesOf } from "./workroles.ts";

export const MAX_PASS_ROLES = 12;
export const MAX_PASS_LABEL = 40;
const APPROVE = "approve";

export interface PassRole {
  value: string;
  label: string;
  workRoles: string[];
  expected?: true;
}
export interface PassOn {
  label: string;
  to: PassRole[];
}
/** What the passed_on column holds: people by id, so a changed name shows as it is now. */
interface StoredPassed {
  at: number;
  by: string;
  to?: { value: string; label: string };
  people: string[];
  added?: true;
}
export interface PassedOn {
  at: number;
  by: Author;
  to?: { value: string; label: string };
  people: Author[];
  added?: true;
}
export interface PassPerson {
  id: string;
  name: string;
  handle: string;
  /** They hold a role that lets them answer. */
  canAnswer: boolean;
}

const refuse = (why: string): never => {
  throw new CommentRefusal(400, why);
};
const given = (v: unknown) => v !== undefined && v !== null;
const parsed = <T>(stored: unknown): T | undefined => {
  if (typeof stored !== "string" || !stored) return undefined;
  try {
    return JSON.parse(stored) as T;
  } catch {
    return undefined;
  }
};
const line = (raw: unknown, what: string): string => {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s || s.length > MAX_PASS_LABEL || /[\r\n]/.test(s)) refuse(`${what} must be one line of 1 to ${MAX_PASS_LABEL} characters`);
  return s;
};

// ---------------------------------------------------------------- asking

/** A question's passOn from a request, or undefined. Throws a 400. */
export function parsePassOn(raw: unknown, choices: readonly Choice[] | null): PassOn | undefined {
  if (!given(raw)) return undefined;
  if (!choices) refuse("passOn is for a question, with choices");
  if (choices!.some((c) => c.value === APPROVE)) refuse("an approval can't be passed on: it takes no passOn");
  const p = raw as Record<string, unknown>;
  if (typeof raw !== "object" || Array.isArray(raw) || !Array.isArray(p.to)) refuse("passOn is { label, to }, to a list of roles");
  const to = p.to as any[];
  if (to.length < 1 || to.length > MAX_PASS_ROLES) refuse(`passOn has 1 to ${MAX_PASS_ROLES} roles, not ${to.length}`);
  const out: PassRole[] = [];
  to.forEach((r, i) => {
    const what = `passOn role ${i + 1}`;
    if (!r || typeof r !== "object") refuse(`${what} must be an object`);
    if (typeof r.value !== "string" || !CHOICE_VALUE.test(r.value)) refuse(`${what}'s value must be 1 to 40 of a-z, 0-9 and "-", starting with a letter or digit`);
    if (out.some((x) => x.value === r.value)) refuse(`${what}'s value, ${r.value}, is used twice`);
    if (!Array.isArray(r.workRoles) || !r.workRoles.length || r.workRoles.length > MAX_PASS_ROLES || r.workRoles.some((x: unknown) => typeof x !== "string" || !x)) refuse(`${what}'s workRoles must be a list of role names`);
    if (given(r.expected) && typeof r.expected !== "boolean") refuse(`${what}'s expected must be true or false`);
    if (r.expected === true && out.some((x) => x.expected)) refuse("at most one passOn role is expected");
    out.push({ value: r.value, label: line(r.label, `${what}'s label`), workRoles: [...r.workRoles], ...(r.expected === true ? { expected: true as const } : {}) });
  });
  return { label: line(p.label, "passOn's label"), to: out };
}

/** The one person a question is for, from a request: a user id, or undefined. Throws a 400. */
export function parseForPerson(app: App, chatId: string, raw: unknown, isQuestion: boolean, hasRoles: boolean): string | undefined {
  if (!given(raw)) return undefined;
  if (!isQuestion) refuse("forPerson is for a question, with choices");
  if (typeof raw !== "string") refuse("forPerson must be a person's id");
  if (hasRoles) refuse("a question is for some roles or for one person, not both");
  if (!app.svc.isMember(chatId, "user", raw as string) || deactivatedIds(app.db).has(raw as string)) refuse("forPerson must be a person in the task's chat");
  return raw as string;
}

/** Why this person may not answer a question for one person, or "" when they may. */
export function personRefusal(db: DB, forPerson: unknown, userId: string): string {
  if (typeof forPerson !== "string" || !forPerson || forPerson === userId) return "";
  return `This question is for ${authorOf(db, "user", forPerson).name || "someone else"}.`;
}

// ---------------------------------------------------------------- what a question shows

/** A question's passOn, forPerson and passedOn from its row. */
export function passingFields(db: DB, r: { pass_on?: unknown; passed_on?: unknown; for_person?: unknown }): { passOn?: PassOn; forPerson?: Author; passedOn?: PassedOn } {
  const passOn = parsed<PassOn>(r.pass_on);
  const p = parsed<StoredPassed>(r.passed_on);
  return {
    ...(passOn ? { passOn } : {}),
    ...(r.for_person ? { forPerson: authorOf(db, "user", String(r.for_person)) } : {}),
    ...(p ? { passedOn: { at: p.at, by: authorOf(db, "user", p.by), ...(p.to ? { to: p.to } : {}), people: p.people.map((id) => authorOf(db, "user", id)), ...(p.added ? { added: true as const } : {}) } } : {}),
  };
}

// ---------------------------------------------------------------- who it can go to

const lower = (s: string) => s.toLowerCase();
const holds = (db: DB, id: string, role: PassRole) => {
  const want = new Set(role.workRoles.map(lower));
  return rolesOfPerson(db, id).some((r) => want.has(lower(r)));
};
/** Whether a person may add members to this chat: as POST /api/chats/:id/members and its buttons do (web/src/notinchat.ts). */
function mayAdd(app: App, chatId: string, userId: string): boolean {
  const chat = app.svc.chat(chatId);
  return !!chat && chat.kind === "group" && !chat.archivedAt && app.svc.isMember(chatId, "user", userId);
}
/** Everyone with an account on this server but the person asking and the deactivated: in the chat, and outside it. */
function peopleFor(app: App, chatId: string, asker: string): { here: PassPerson[]; outside: PassPerson[] } {
  const off = deactivatedIds(app.db);
  const on = !!workRolesOf(app.db);
  const out = { here: [] as PassPerson[], outside: [] as PassPerson[] };
  for (const { id } of app.db.prepare("SELECT id FROM users ORDER BY name, id").all() as { id: string }[]) {
    if (id === asker || off.has(id)) continue;
    const { name, handle } = authorOf(app.db, "user", id);
    out[app.svc.isMember(chatId, "user", id) ? "here" : "outside"].push({ id, name, handle, canAnswer: !on || rolesOfPerson(app.db, id).length > 0 });
  }
  return out;
}

/** The question, when this person may pass it on; a refusal otherwise. */
function passable(app: App, taskId: string, questionId: string, userId: string): { q: any; passOn: PassOn } {
  const { db } = app;
  table(db);
  const q = db.prepare("SELECT * FROM task_comments WHERE id = ? AND task_id = ? AND deleted_at IS NULL").get(questionId, taskId) as any;
  if (!q || !storedChoices(q.choices)) throw new CommentRefusal(404, "no such question");
  const passOn = parsed<PassOn>(q.pass_on);
  if (!passOn) throw new CommentRefusal(400, "This question can't be passed on");
  const refused = answerRefusal(db, q.work_roles, userId) || personRefusal(db, q.for_person, userId);
  if (refused) throw new CommentRefusal(403, refused);
  if (db.prepare("SELECT 1 FROM task_comments WHERE answer_to = ?").get(questionId)) throw new CommentRefusal(409, "This question was answered already");
  if (q.passed_on) throw new CommentRefusal(409, passedText(app.db, q.passed_on));
  if (q.closed) throw new CommentRefusal(409, "This question is closed");
  return { q, passOn };
}

/** What a person is told who answers a question that was passed on; "" for one that wasn't. */
export function passedText(db: DB, stored: unknown): string {
  const p = parsed<StoredPassed>(stored);
  if (!p) return "";
  return `This question was passed on by ${authorOf(db, "user", p.by).name || "someone"}, so it takes no answer here.`;
}

/** Who a question can be passed on to, for the person who may. */
export function passList(app: App, taskId: string, questionId: string, userId: string) {
  const { passOn } = passable(app, taskId, questionId, userId);
  const chatId = app.svc.task(taskId).chatId;
  const can = mayAdd(app, chatId, userId);
  const all = peopleFor(app, chatId, userId);
  return {
    mayAdd: can,
    roles: passOn.to.map((r) => {
      const here = all.here.filter((p) => holds(app.db, p.id, r));
      return { value: r.value, label: r.label, ...(r.expected ? { expected: true as const } : {}), ...(holds(app.db, userId, r) ? { you: true as const } : {}), here, outside: can && !here.length ? all.outside.filter((p) => holds(app.db, p.id, r)) : [] };
    }),
    people: { here: all.here, outside: can ? all.outside : [] },
  };
}

/** Passes a question on, once. The caller has checked that the person sees the task. Returns the question. */
export function passQuestion(app: App, taskId: string, questionId: string, userId: string, raw: { to?: unknown; person?: unknown; add?: unknown }, at = now()): TaskComment {
  const { db, svc } = app;
  const { passOn } = passable(app, taskId, questionId, userId);
  const chatId = svc.task(taskId).chatId;
  if (given(raw.add) && typeof raw.add !== "boolean") refuse("add must be true or false");
  const role = given(raw.to) ? passOn.to.find((r) => r.value === raw.to) : undefined;
  if (given(raw.to) && !role) refuse(`to must be one of: ${passOn.to.map((r) => r.value).join(", ")}`);
  if (!role && !given(raw.person)) refuse("say who it goes to: a role, or a person");
  if (raw.add === true && !given(raw.person)) refuse("add goes with a person");
  const all = peopleFor(app, chatId, userId);
  let people = role ? all.here.filter((p) => holds(db, p.id, role)).map((p) => p.id) : [];
  let added: string | undefined;
  if (given(raw.person)) {
    const p = [...all.here, ...all.outside].find((x) => x.id === raw.person);
    if (!p) throw new CommentRefusal(404, "no such person");
    if (role && !holds(db, p.id, role)) refuse(`${p.name} doesn't have the role ${role.label}`);
    if (!p.canAnswer) refuse(`${p.name} has no role yet, so they can't answer questions. An admin can give them one on the People page.`);
    if (!all.here.includes(p)) {
      if (raw.add !== true) refuse(`${p.name} isn't in this chat`);
      if (!mayAdd(app, chatId, userId)) throw new CommentRefusal(403, "You can't add people to this chat");
      // somebody there has the role by now: they are asked, and nobody new sees the chat
      if (role && people.length) throw new CommentRefusal(409, "Someone in this chat has that role now. Look at the list again.");
      added = p.id;
    }
    people = role ? [...new Set([...people, p.id])] : [p.id];
  }
  const stored: StoredPassed = { at, by: userId, ...(role ? { to: { value: role.value, label: role.label } } : {}), people, ...(added ? { added: true as const } : {}) };
  // one statement: it takes the question only while it has no answer and isn't closed. Nobody is added before it has
  const done = db
    .prepare("UPDATE task_comments SET passed_on = ?, closed = ? WHERE id = ? AND closed IS NULL AND passed_on IS NULL AND deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM task_comments a WHERE a.answer_to = ?)")
    .run(JSON.stringify(stored), JSON.stringify({ at, passedOn: true }), questionId, questionId);
  if (!Number(done.changes)) throw new CommentRefusal(409, "This question was answered or closed just now");
  if (added) {
    svc.addMember(chatId, "user", added);
    deliverWaiting(db, svc, svc.bus, chatId, "user", added); // as POST /api/chats/:id/members does
  }
  if (openQuestionsOf(db, taskId) === 0) moveOnAnswer(app, taskId, null, at);
  return announce(app, taskId, questionId);
}

/** GET and POST /api/tasks/:id/comments/:cid/pass-on, for signed-in people (taskcomments.ts registerTaskComments). */
export function registerQuestionPassing(api: Hono<any>, app: App, seesTask: (user: { id: string }, taskId: string) => { id: string }): void {
  const path = "/api/tasks/:id/comments/:cid/pass-on";
  const answer = (c: any, f: () => unknown) => {
    try {
      return c.json(f());
    } catch (e) {
      if (e instanceof CommentRefusal) return c.json({ error: e.message, ...e.more }, e.status);
      throw e;
    }
  };
  api.get(path, (c) => answer(c, () => passList(app, seesTask(c.get("user"), c.req.param("id")).id, c.req.param("cid"), c.get("user").id)));
  api.post(path, async (c) => {
    const b = await c.req.json().catch(() => undefined);
    const raw = b && typeof b === "object" ? b : {};
    return answer(c, () => ({ comment: passQuestion(app, seesTask(c.get("user"), c.req.param("id")).id, c.req.param("cid"), c.get("user").id, raw) }));
  });
}
