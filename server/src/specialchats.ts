// SPDX-License-Identifier: AGPL-3.0-only
// Special chats: a group chat kept for one job, such as the one a nightly run posts its report in. Its
// tasks stay off the Board (board.ts), and so out of the Needs you count, which counts the Board's cards.
// Everything else is as in any chat: its messages, its own Tasks list, and a link to one of its tasks.
//
// - The mark is the chat's own, never its name: set when the chat is made (POST /api/chats { special }),
//   or later by a person in it (PATCH /api/chats/:id { special }), as for a rename. Group chats only.
// - The chat's JSON carries `special`.
// - Storage: one table of its own, never upstream's: special_chats, one row per special chat.
import type { DB } from "./db.ts";

const ready = new WeakSet<object>();
function tables(db: DB): void {
  if (ready.has(db)) return;
  db.exec("CREATE TABLE IF NOT EXISTS special_chats (chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE);");
  ready.add(db);
}

export function isSpecial(db: DB, chatId: string): boolean {
  tables(db);
  return !!db.prepare("SELECT 1 FROM special_chats WHERE chat_id = ?").get(chatId);
}

/** Marks a chat as special, or takes the mark off. The caller has checked who asks, and tells the open pages. */
export function setSpecial(db: DB, chatId: string, on: boolean): void {
  tables(db);
  db.prepare(on ? "INSERT OR IGNORE INTO special_chats(chat_id) VALUES(?)" : "DELETE FROM special_chats WHERE chat_id = ?").run(chatId);
}
