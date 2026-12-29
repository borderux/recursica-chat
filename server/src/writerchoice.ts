// SPDX-License-Identifier: AGPL-3.0-only
// A choice that the person who wrote a message may always take, whatever their work roles (workroles.ts).
// A question about somebody's message, such as "is this for me?", takes its answer from people in some
// roles. The one who wrote it may still say it was for nobody.
//
// - A service's question (taskcomments.ts) gives such a choice `writerOf`: the id of a person's message in the
//   task's chat. Another message, or one from an agent, is 400. So is one on a question with a pick or a training
//   choice, or on a choice that takes a note, files, a list or a field: it's one press, and carries nothing else from that person.
// - It's kept and shown on the choice as `writer`, the person's id. The web app shows them that one button.
// - Every other choice of the question stays with its roles.
import type { DB } from "./db.ts";

/** Why a choice can't be the writer's; undefined once each choice with `writerOf` carries its `writer`. */
export function markWriters(db: DB, taskId: string, raw: unknown, choices: { value: string; writer?: string; note?: true; file?: true; list?: unknown; field?: unknown }[], more: boolean): string | undefined {
  for (const [i, c] of (raw as { writerOf?: unknown }[]).entries()) {
    if (c?.writerOf === undefined || c.writerOf === null) continue;
    if (more) return "a question with a pick or training has no choice of a message's writer";
    if (choices[i].note || choices[i].file || choices[i].list || choices[i].field) return `choice ${i + 1} has a writerOf, so it takes no note, no files, no list and no field`;
    const m = typeof c.writerOf === "string" ? (db.prepare("SELECT author_id FROM messages WHERE id = ? AND author_type = 'user' AND chat_id = (SELECT chat_id FROM tasks WHERE id = ?)").get(c.writerOf, taskId) as { author_id: string } | undefined) : undefined;
    if (!m) return `choice ${i + 1}'s writerOf must be a person's message in the task's chat`;
    choices[i].writer = m.author_id;
  }
  return undefined;
}

/** Whether this choice is this person's to take, whatever their roles. */
export const isWriters = (choices: readonly { value: string; writer?: string }[], value: unknown, userId: string): boolean => choices.some((c) => c.value === value && !!c.writer && c.writer === userId);
