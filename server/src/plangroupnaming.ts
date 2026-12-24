// SPDX-License-Identifier: AGPL-3.0-only
// Naming a plan group that started from a person's message (plangroups.ts). A service says which
// message started it (messageId, with the group's key); when the group is new, the author of that
// message, and only they, is asked what to call it, pre-filled with the name the service suggested.
// Nothing waits on them: until they answer, the suggestion is the group's name. When they gave that name
// themselves, they aren't asked again (plangroupnamed.ts).
//
// - The message is a person's (400 otherwise), in a chat the service's agents are in (404 otherwise).
// - One naming per group, kept in plan_group_namings: pending until its person answers.
// - GET /api/plan-groups/namings: the signed-in person's pending namings, oldest first. The web app
//   asks for them when it opens, and shows the first (web/src/ui/plangroupnaming.tsx).
// - POST /api/plan-groups/:id/naming { name } names the group; { keep: true } keeps the name it has.
//   Only the person asked may answer (403), once (409); a group with no naming is 404.
// - Live: a `plan_group_naming` event, to that person only (eventfilter.ts), when they're asked and
//   when they answer, so an open app shows the question at once and every tab closes it. Renaming the
//   group themselves (planrenames.ts) answers it too.
import type { Hono } from "hono";
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { now } from "./db.ts";
import type { ServiceAccount } from "./serviceaccounts.ts";
import type { ServiceScope } from "./serviceplans.ts";
import { gaveName } from "./plangroupnamed.ts";
import { groupById, parseGroupName, renameGroup, type PlanGroup } from "./plangroups.ts";

/** How much of the person's message the question quotes. */
export const EXCERPT = 140;

export interface StartMessage {
  messageId: string;
  chatId: string;
  userId: string;
  body: string;
}

export interface Naming {
  groupId: string;
  /** the group's name now: the suggestion until the person answers */
  name: string;
  suggested: string;
  messageId: string;
  chatId: string;
  /** the start of the person's message */
  excerpt: string;
  createdAt: number;
  state: "pending" | "answered";
}

export function namingTables(db: DB): void {
  db.exec(`CREATE TABLE IF NOT EXISTS plan_group_namings (
      group_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, message_id TEXT NOT NULL, chat_id TEXT NOT NULL,
      suggested TEXT NOT NULL, excerpt TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','answered')),
      created_at INTEGER NOT NULL, answered_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS plan_group_namings_user ON plan_group_namings(user_id, state);`);
}

/** The person's message a group starts from, if the service may name it; or why not. */
export function startMessage(app: App, scope: ServiceScope, s: ServiceAccount, messageId: string): StartMessage | { error: string; status: 400 | 404 } {
  const m = app.svc.message(messageId);
  if (!m) return { error: "no such message", status: 404 };
  try {
    scope.chatFor(s, m.chatId);
  } catch {
    return { error: "no such message", status: 404 };
  }
  if (m.authorType !== "user") return { error: "a plan group starts from a person's message: that message isn't one", status: 400 };
  return { messageId: m.id, chatId: m.chatId, userId: m.authorId, body: m.body ?? "" };
}

const excerptOf = (body: string) => {
  const t = body.replace(/\s+/g, " ").trim();
  return t.length > EXCERPT ? `${t.slice(0, EXCERPT - 1).trimEnd()}…` : t;
};

function namingOut(db: DB, r: any): Naming {
  const g = groupById(db, r.group_id);
  return { groupId: r.group_id, name: g?.name ?? r.suggested, suggested: r.suggested, messageId: r.message_id, chatId: r.chat_id, excerpt: r.excerpt, createdAt: r.created_at, state: r.state };
}
const row = (db: DB, gid: string) => db.prepare("SELECT * FROM plan_group_namings WHERE group_id = ?").get(gid) as any;

/** Asks the message's author to name a new group, once; not when they gave this name already. */
export function askToName(app: App, group: PlanGroup, start: StartMessage): void {
  if (gaveName(app, start, group.name)) return;
  const made = app.db
    .prepare("INSERT OR IGNORE INTO plan_group_namings(group_id, user_id, message_id, chat_id, suggested, excerpt, created_at) VALUES(?,?,?,?,?,?,?)")
    .run(group.id, start.userId, start.messageId, start.chatId, group.name, excerptOf(start.body), now());
  if (made.changes) app.bus.emitEvent({ type: "plan_group_naming", userId: start.userId, naming: namingOut(app.db, row(app.db, group.id)) });
}

/** A person's pending namings, oldest first. */
export function pendingNamings(db: DB, userId: string): Naming[] {
  return (db.prepare("SELECT * FROM plan_group_namings WHERE user_id = ? AND state = 'pending' ORDER BY created_at, rowid").all(userId) as any[]).map((r) => namingOut(db, r));
}

export class NamingRefusal extends Error {
  status: 400 | 403 | 404 | 409;
  constructor(status: 400 | 403 | 404 | 409, msg: string) {
    super(msg);
    this.status = status;
  }
}

/** The person's answer: a name, or keep the one there is. */
export function answerNaming(app: App, userId: string, gid: string, b: any): { group: PlanGroup; naming: Naming } {
  const r = row(app.db, gid);
  if (!r) throw new NamingRefusal(404, "this plan group has nothing to name");
  if (r.user_id !== userId) throw new NamingRefusal(403, "only the person whose message started it names it");
  if (r.state !== "pending") throw new NamingRefusal(409, "it's named already");
  let name: string | undefined;
  if (b?.keep !== true) {
    const n = parseGroupName(b?.name, "the name");
    if (n === undefined) throw new NamingRefusal(400, "send { name } for a new name, or { keep: true } to keep the one it has");
    if (typeof n === "object") throw new NamingRefusal(400, n.error);
    name = n;
  }
  app.db.prepare("UPDATE plan_group_namings SET state = 'answered', answered_at = ? WHERE group_id = ?").run(now(), gid);
  const group = (name !== undefined ? renameGroup(app, gid, name) : groupById(app.db, gid))!;
  const naming = namingOut(app.db, row(app.db, gid));
  app.bus.emitEvent({ type: "plan_group_naming", userId, naming });
  return { group, naming };
}

/** The person asked renamed the group themselves (planrenames.ts): that answers their question. */
export function answeredByRename(app: App, userId: string, gid: string): void {
  const r = row(app.db, gid);
  if (!r || r.user_id !== userId || r.state !== "pending") return;
  app.db.prepare("UPDATE plan_group_namings SET state = 'answered', answered_at = ? WHERE group_id = ?").run(now(), gid);
  app.bus.emitEvent({ type: "plan_group_naming", userId, naming: namingOut(app.db, row(app.db, gid)) });
}

/** The signed-in person's routes. */
export function registerPlanGroupNamings(api: Hono<any>, app: App): void {
  namingTables(app.db);
  api.get("/api/plan-groups/namings", (c) => c.json({ namings: pendingNamings(app.db, c.get("user").id) }));
  api.post("/api/plan-groups/:id/naming", async (c) => {
    let b: any;
    try {
      b = await c.req.json();
    } catch {
      return c.json({ error: "the body must be JSON" }, 400);
    }
    try {
      return c.json(answerNaming(app, c.get("user").id, c.req.param("id"), b));
    } catch (e) {
      if (e instanceof NamingRefusal) return c.json({ error: e.message }, e.status);
      throw e;
    }
  });
}
