// SPDX-License-Identifier: AGPL-3.0-only
// Whether a person has given a plan group's name already, so the app doesn't ask for it again
// (plangroupnaming.ts). They have when, in the message that started it or since then in that chat or on
// one of its tasks, they wrote the name alone (or picked it), wrote it in quotes, or wrote "call it" or
// "name it" before it. A name whose words only occur in what they asked for is still a suggestion.
import type { App } from "./app.ts";
import { table as taskCommentsTable } from "./taskcomments.ts";

const words = (s: string) =>
  s
    .replace(/[“”«»]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** Whether these words give the name. */
export function givesName(text: string, name: string): boolean {
  const t = words(text);
  const n = words(name);
  if (!n) return false;
  if (t.replace(/^["']|["'.!]+$/g, "").trim() === n.replace(/[.!]+$/, "")) return true;
  if (t.includes(`"${n}"`) || t.includes(`'${n}'`)) return true;
  const esc = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b(call|name) (it|this|that)( to)?:? ${esc}(?![\\p{L}\\p{N}])`, "u").test(t);
}

export function gaveName(app: App, start: { messageId: string; chatId: string; userId: string }, name: string): boolean {
  taskCommentsTable(app.db);
  const from = app.svc.message(start.messageId)?.ts ?? 0;
  const said = app.db
    .prepare(
      `SELECT body FROM messages WHERE chat_id = ? AND author_type = 'user' AND author_id = ? AND ts >= ?
       UNION ALL
       SELECT c.body FROM task_comments c JOIN tasks t ON t.id = c.task_id
         WHERE t.chat_id = ? AND c.author_type = 'user' AND c.author_id = ? AND c.created_at >= ? AND c.deleted_at IS NULL`,
    )
    .all(start.chatId, start.userId, from, start.chatId, start.userId, from) as { body: string }[];
  return said.some((r) => givesName(r.body ?? "", name));
}
