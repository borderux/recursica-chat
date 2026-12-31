// SPDX-License-Identifier: AGPL-3.0-only
// A question's card that stays where it is while its agent makes the change a person asked for on it, and
// then changes in place (taskcomments.ts asks and answers; web/src/ui/changing.tsx).
//
// - `stays: true`, a service's to give with a question: after an answer that asks for something else, any but
//   a choice with the value "approve" or `ends`, the message that carries the question says
//   meta.changing: the time of the answer. While the task is worked on, the web app keeps the card there, out of use, with the
//   work's clock and its Stop, and shows no other work of that agent beside it.
// - `replaces: <question id>`, on the next question on the same task by the same agent: the message that
//   carried the old question carries this one, so the card changes in its place and no new message is needed.
//   Sent again: 200 with the question that's there. The old one is over: answered, or, when nobody had
//   answered it yet, closed (questionclosed.ts). That is after a press. After words of the person's own, with the
//   answer or in the chat, the old card stays where it is, without its buttons, and the server gives the new question a
//   message of its own, last in the chat: the service sends the same either way.
// - `notice`, one line of 1 to MAX_NOTICE characters on a question: said on its card above the buttons, such
//   as why the change came to nothing.
// - `optional: true`: a question nobody has to answer, such as a text shown with a way to ask for a change. It
//   doesn't move its task to Needs you, isn't among the task's openQuestions, and can be answered as long as its
//   agent doesn't close it, also once the task is done.
// - `unchanged: true` beside it: nothing came of what the person wrote, so the same card opens again, not a second one.
// - A question on the task without `replaces` ends `changing`: the old card goes, as any answered one's does.
// - Storage: with what a question keeps (questioncards.ts Kept). GET /api/service/features: questionStays.
import { settle } from "./workclock.ts";
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { CommentRefusal, OWN, storedChoices } from "./taskcomments.ts";
import { keptIn } from "./questioncards.ts";
import { logReplaced } from "./questionreplaced.ts";

export const MAX_NOTICE = 200;
export interface Stays {
  stays?: true;
  replaces?: string;
  notice?: string;
  optional?: true;
  /** It's the card before it, open again: nothing came of what the person wrote. */
  unchanged?: true;
}

const refuse = (status: 400 | 409, why: string): never => {
  throw new CommentRefusal(status, why);
};
const absent = (v: unknown) => v === undefined || v === null;

/** The three fields from a request. Throws a 400, or a 409 for an old question that can't be replaced. */
export function parseStays(db: DB, taskId: string, agentId: string, raw: { stays?: unknown; replaces?: unknown; notice?: unknown; optional?: unknown; unchanged?: unknown }, isQuestion: boolean): Stays {
  const { stays, replaces, notice, optional, unchanged } = raw;
  if (!absent(unchanged) && (typeof unchanged !== "boolean" || (unchanged && absent(replaces)))) refuse(400, "unchanged must be true or false, beside replaces");
  if (absent(stays) && absent(replaces) && absent(notice) && absent(optional)) return {};
  if (!isQuestion) refuse(400, "stays, replaces, notice and optional are for a question, with choices");
  if (!absent(stays) && typeof stays !== "boolean") refuse(400, "stays must be true or false");
  if (!absent(optional) && typeof optional !== "boolean") refuse(400, "optional must be true or false");
  const line = typeof notice === "string" ? notice.replace(/\s+/g, " ").trim() : "";
  if (!absent(notice) && (!line || line.length > MAX_NOTICE)) refuse(400, `notice must be one line of 1 to ${MAX_NOTICE} characters`);
  if (!absent(replaces)) {
    const old = db.prepare("SELECT 1 FROM task_comments WHERE id = ? AND task_id = ? AND author_type = 'agent' AND author_id = ? AND choices IS NOT NULL AND deleted_at IS NULL").get(String(replaces), taskId, agentId);
    if (!old) refuse(409, "replaces must be an earlier question of the same agent on this task");
  }
  return { ...(stays === true ? { stays: true as const } : {}), ...(absent(replaces) ? {} : { replaces: String(replaces) }), ...(line ? { notice: line } : {}), ...(optional === true ? { optional: true as const } : {}), ...(unchanged === true ? { unchanged: true as const } : {}) };
}

/** The question on the task that replaced this one already, or undefined. */
export function replacedBy(db: DB, taskId: string, questionId: unknown): string | undefined {
  if (typeof questionId !== "string") return undefined;
  const rows = db.prepare("SELECT id, choices FROM task_comments WHERE task_id = ? AND choices IS NOT NULL AND deleted_at IS NULL").all(taskId) as { id: string; choices: string }[];
  return rows.find((r) => keptIn(r.choices).replaces === questionId)?.id;
}

const carriers = (db: DB, chatId: string, where: string, value: string) =>
  db.prepare(`SELECT id FROM messages m WHERE m.chat_id = ? AND CASE WHEN json_valid(m.meta) THEN ${where} END`).all(chatId, value) as { id: string }[];

/** Whether a choice is answered with the person's own words. */
const typed = (choices: unknown, value: string) => value === OWN || !!storedChoices(choices)?.find((c) => c.value === value)?.note;

/** A person asked for a change on a card that stays, with a press: words of their own are a message, and the card is over. */
export function changing(app: App, chatId: string, questionId: string, choices: unknown, picked: { value: string; ends?: true }, at: number): void {
  if (!keptIn(choices).stays || picked.value === "approve" || picked.ends || typed(choices, picked.value)) return;
  for (const { id } of carriers(app.db, chatId, "json_extract(m.meta, '$.question.commentId') = ?", questionId)) app.svc.updateMessageMeta(id, { changing: at });
}

/** Whether a person said something since a question was asked: with it, or in the chat while nobody had answered it. */
function answeredInWords(db: DB, chatId: string, q: { id: string; choices: unknown; created_at: number }): boolean {
  const a = db.prepare("SELECT choice FROM task_comments WHERE answer_to = ?").get(q.id) as { choice: string } | undefined;
  if (a) return typed(q.choices, a.choice);
  return !!db.prepare("SELECT 1 FROM messages WHERE chat_id = ? AND author_type = 'user' AND kind = 'text' AND ts > ? AND NOT (CASE WHEN json_valid(meta) THEN json_extract(meta, '$.answers') IS NOT NULL ELSE 0 END) LIMIT 1").get(chatId, q.created_at);
}

/** A question in a message of its own, last in the chat, as the message that carried the one before it. */
function sayNext(app: App, before: string, questionId: string): void {
  const m = app.svc.message(before)!;
  const q = app.db.prepare("SELECT title, body FROM task_comments WHERE id = ?").get(questionId) as { title: string | null; body: string };
  app.svc.insertMessage({ chatId: m.chatId, authorType: m.authorType, authorId: m.authorId, kind: "text", body: q.title || q.body, meta: { question: { ...m.meta.question, commentId: questionId }, ...(m.meta.about ? { about: m.meta.about } : {}) } });
}

/** The next question of a series, once the one before it is answered: a message of its own, below that answer. */
export function nextOfSeries(app: App, t: { id: string; chatId: string }, questionId: string, seriesId: string): void {
  const before = app.db
    .prepare("SELECT m.id FROM messages m JOIN task_comments q ON q.id = CASE WHEN json_valid(m.meta) THEN json_extract(m.meta, '$.question.commentId') END WHERE m.chat_id = ? AND q.task_id = ? AND q.id <> ? AND json_extract(q.series, '$.id') = ? ORDER BY m.ts DESC LIMIT 1")
    .get(t.chatId, t.id, questionId, seriesId) as { id: string } | undefined;
  if (before) sayNext(app, before.id, questionId);
}

/**
 * A new question on the task: it takes the old one's place, or the card that waited for one goes. When the person had
 * said what they want in words, the old one stays where it is, whole, and the new one is a message of its own.
 */
export function takePlace(app: App, t: { id: string; chatId: string }, questionId: string, replaces: string | undefined, at: number, unchanged = false): void {
  const { db, svc } = app;
  for (const { id } of carriers(db, t.chatId, "json_extract(m.meta, '$.changing') IS NOT NULL AND json_extract(m.meta, '$.question.taskId') = ?", t.id)) svc.updateMessageMeta(id, { changing: undefined });
  if (!replaces) return;
  const old = db.prepare("SELECT id, choices, created_at FROM task_comments WHERE id = ?").get(replaces) as { id: string; choices: unknown; created_at: number };
  const inWords = !unchanged && answeredInWords(db, t.chatId, old);
  // nobody had answered the old one, and nobody can any more (questionreplaced.ts)
  const over = db.prepare("UPDATE task_comments SET closed = ? WHERE id = ? AND closed IS NULL AND NOT EXISTS (SELECT 1 FROM task_comments a WHERE a.answer_to = ?)").run(JSON.stringify({ at, by: questionId }), replaces, replaces);
  if (Number(over.changes)) logReplaced(replaces, questionId, (db.prepare("SELECT author_id FROM task_comments WHERE id = ?").get(questionId) as { author_id: string }).author_id);
  const last = inWords ? carriers(db, t.chatId, "json_extract(m.meta, '$.question.commentId') = ?", replaces).at(-1) : undefined;
  if (last) return sayNext(app, last.id, questionId);
  const title = (qid: string) => (db.prepare("SELECT title FROM task_comments WHERE id = ?").get(qid) as { title: string | null }).title ?? "";
  for (const { id } of carriers(db, t.chatId, "json_extract(m.meta, '$.question.commentId') = ?", replaces)) {
    const m = svc.message(id)!;
    // a message that says only its question's title says the new one's
    if (m.body.trim() === title(replaces) && title(questionId)) db.prepare("UPDATE messages SET body = ? WHERE id = ?").run(title(questionId), id);
    // it's the newest thing said, below what people wrote meanwhile
    settle(db, m, at);
    svc.updateMessageMeta(id, { question: { ...m.meta.question, commentId: questionId }, askedAt: undefined });
  }
}
