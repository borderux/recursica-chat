// SPDX-License-Identifier: AGPL-3.0-only
// The person's message a plan group started from (plangroups.ts). A service names it (messageId, with the
// group's key), and it's kept when the group is new, in plan_group_namings.
//
// - The message is a person's (400 otherwise), in a chat the service's agents are in (404 otherwise).
// - Nobody is asked for the group's name: the agent picks it and says so, and whoever wants another one
//   renames the group (planrenames.ts). The table's name and its state are from when a window asked.
//   Every row is "answered", so an older server put back asks nobody either.
// - bringagent.ts reads it, to know that a person asked for the work.
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { now } from "./db.ts";
import type { ServiceAccount } from "./serviceaccounts.ts";
import type { ServiceScope } from "./serviceplans.ts";
import type { PlanGroup } from "./plangroups.ts";

export interface StartMessage {
  messageId: string;
  chatId: string;
  userId: string;
  body: string;
}

export function namingTables(db: DB): void {
  db.exec(`CREATE TABLE IF NOT EXISTS plan_group_namings (
      group_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, message_id TEXT NOT NULL, chat_id TEXT NOT NULL,
      suggested TEXT NOT NULL, excerpt TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','answered')),
      created_at INTEGER NOT NULL, answered_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS plan_group_namings_user ON plan_group_namings(user_id, state);
    UPDATE plan_group_namings SET state = 'answered' WHERE state = 'pending';`);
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

/** Keeps the message a new group started from. */
export function keepStart(app: App, group: PlanGroup, start: StartMessage): void {
  app.db
    .prepare("INSERT OR IGNORE INTO plan_group_namings(group_id, user_id, message_id, chat_id, suggested, state, created_at) VALUES(?,?,?,?,?,'answered',?)")
    .run(group.id, start.userId, start.messageId, start.chatId, group.name, now());
}
