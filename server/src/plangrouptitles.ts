// SPDX-License-Identifier: AGPL-3.0-only
// A plan group's name in its plans' titles (plangroups.ts). A service that suggests a group's name
// often writes the same name into its plan's title and its tasks' titles ("Write the brief of Week
// page"). The group's name can change after that: the person asked to name it may save another name
// (plangroupnaming.ts), and anyone who sees the group may rename it (planrenames.ts). The titles follow:
//
// - A plan posted with a group's name, where the group already has another name, is posted with the
//   group's name in place of the one the service sent, in its title and in each task's title.
// - After a post, each title that holds the group's name is recorded here, as it was set. When the
//   group is renamed, a title still exactly as recorded gets the new name. A title someone has changed
//   since is theirs: it is left alone and no longer followed.
// - Only the name the service sent with the plan is followed, as whole words: "app" isn't found in
//   "happy". A plan posted with no name (a group the service doesn't name) is never changed.
// - Messages in the chat aren't changed: what was said stays as it was said.
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { MAX_PLAN_TEXT } from "./serviceplans.ts";

export function groupTitleTables(db: DB): void {
  db.exec(`CREATE TABLE IF NOT EXISTS plan_group_titles (
      kind TEXT NOT NULL CHECK (kind IN ('task','plan')), id TEXT NOT NULL, group_id TEXT NOT NULL,
      title TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (kind, id)
    );
    CREATE INDEX IF NOT EXISTS plan_group_titles_group ON plan_group_titles(group_id);`);
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The name as whole words: not inside a longer word or number. */
const wordsOf = (name: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(name)}(?![\\p{L}\\p{N}])`, "gu");

/** Whether the text holds the name as whole words. */
export const holdsName = (text: string, name: string): boolean => !!name && wordsOf(name).test(text);

/** The text with each whole-word `from` as `to`, however long. */
export const swapWords = (text: string, from: string, to: string): string => (!from || from === to ? text : text.replace(wordsOf(from), () => to));

/** The text with each whole-word `from` as `to`, at most MAX_PLAN_TEXT characters. */
export function swapName(text: string, from: string, to: string): string {
  if (!from || from === to) return text;
  const out = swapWords(text, from, to);
  return out.length > MAX_PLAN_TEXT ? `${out.slice(0, MAX_PLAN_TEXT - 1).trimEnd()}…` : out;
}

/** A plan's title and steps, with the name the service sent swapped for the group's name. */
export function withGroupName<T extends { title: string; steps: string[] }>(plan: T, sent: string | undefined, name: string): T {
  if (!sent || sent === name) return plan;
  return { ...plan, title: swapName(plan.title, sent, name), steps: plan.steps.map((s) => swapName(s, sent, name)) };
}

const planCards = (db: DB, planId: string) => db.prepare("SELECT id, body FROM messages WHERE kind = 'plan' AND json_extract(meta, '$.planId') = ?").all(planId) as { id: string; body: string }[];

/**
 * Records the titles of a plan, its cards and its tasks, that hold the group's name, so they follow it.
 * Called after a plan is posted with a group's name, or put in the group with one.
 */
export function followGroupName(db: DB, groupId: string, planId: string, name: string): void {
  if (!name) return;
  const put = db.prepare("INSERT INTO plan_group_titles(kind, id, group_id, title, name) VALUES(?,?,?,?,?) ON CONFLICT(kind, id) DO UPDATE SET group_id = excluded.group_id, title = excluded.title, name = excluded.name");
  for (const m of planCards(db, planId)) if (holdsName(m.body, name)) put.run("plan", m.id, groupId, m.body, name);
  for (const t of db.prepare("SELECT id, title FROM tasks WHERE plan_id = ?").all(planId) as { id: string; title: string }[])
    if (holdsName(t.title, name)) put.run("task", t.id, groupId, t.title, name);
}

/**
 * A plan already posted, put in a group with a name (POST /api/service/plans/:id/plan-group): where its
 * titles hold the name the service sent and the group has another, they get the group's name; then
 * they follow it.
 */
export function joinWithGroupName(app: App, groupId: string, planId: string, sent: string | undefined, name: string): void {
  if (!sent) return;
  if (sent !== name) {
    for (const m of planCards(app.db, planId)) if (holdsName(m.body, sent)) setCard(app, m.id, swapName(m.body, sent, name));
    for (const t of app.db.prepare("SELECT id, title FROM tasks WHERE plan_id = ?").all(planId) as { id: string; title: string }[])
      if (holdsName(t.title, sent)) app.svc.updateTask(t.id, { title: swapName(t.title, sent, name) });
  }
  followGroupName(app.db, groupId, planId, name);
}

function setCard(app: App, messageId: string, body: string): void {
  app.db.prepare("UPDATE messages SET body = ? WHERE id = ?").run(body, messageId);
  const msg = app.svc.message(messageId);
  if (msg) app.bus.emitEvent({ type: "message_updated", chatId: msg.chatId, message: msg });
}

/** The group is renamed: each title still as it was set gets the new name. */
export function renameInTitles(app: App, groupId: string, name: string): void {
  const db = app.db;
  const rows = db.prepare("SELECT kind, id, title, name FROM plan_group_titles WHERE group_id = ?").all(groupId) as { kind: "task" | "plan"; id: string; title: string; name: string }[];
  const drop = db.prepare("DELETE FROM plan_group_titles WHERE kind = ? AND id = ?");
  const keep = db.prepare("UPDATE plan_group_titles SET title = ?, name = ? WHERE kind = ? AND id = ?");
  for (const r of rows) {
    const now = r.kind === "task" ? (db.prepare("SELECT title FROM tasks WHERE id = ?").get(r.id) as any)?.title : (db.prepare("SELECT body FROM messages WHERE id = ?").get(r.id) as any)?.body;
    // gone, or changed by someone since: no longer followed
    if (now !== r.title) {
      drop.run(r.kind, r.id);
      continue;
    }
    if (r.name === name) continue;
    const title = swapName(r.title, r.name, name);
    if (r.kind === "task") app.svc.updateTask(r.id, { title });
    else setCard(app, r.id, title);
    keep.run(title, name, r.kind, r.id);
  }
}
