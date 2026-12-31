// SPDX-License-Identifier: AGPL-3.0-only
// What a person's own words were about, when they wrote them in the chat's message field for a question or for one line of
// a card (web/src/writeto.ts): the small line above their message, such as "Changing: the brief".
//
// - `about`, a service's to give with a question: the thing in 1 to MAX_ABOUT characters, such as "the brief". Without it the
//   line has the question's title. GET /api/service/features: questionAbout, always true.
// - The words are the question's answer, as from a field on its card (taskcomments.ts answerQuestion). The person's message in the
//   chat has the line as meta.answers.asked, and a service gets the answer alone (answerbubble.ts).
// - A question that was answered or closed meanwhile takes no answer. POST /api/chats/:id/messages takes `about: { taskId,
//   commentId }`: an ordinary message, with meta.about { taskId, commentId, line }, and a service's request carries `about` too.
import type { DB } from "./db.ts";
import { keptOf } from "./questioncards.ts";
import { CommentRefusal, storedChoices, table, type Choice } from "./taskcomments.ts";

export const MAX_ABOUT = 60;
const LONGEST = 120;

export interface About {
  taskId: string;
  commentId: string;
  line: string;
}

/** `about` from a request, or nothing. Throws a 400. */
export function parseAbout(raw: unknown, isQuestion: boolean): { about?: string } {
  if (raw === undefined || raw === null) return {};
  if (!isQuestion) throw new CommentRefusal(400, "about is for a question, with choices");
  const t = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (!t || t.length > MAX_ABOUT) throw new CommentRefusal(400, `about must be one line of 1 to ${MAX_ABOUT} characters`);
  return { about: t };
}

const plain = (t: string) => t.replace(/[*_`#]+/g, "").replace(/\s+/g, " ").trim();
/** At most so many characters, whole words. */
const cut = (t: string) => (t.length <= LONGEST ? t : t.slice(0, LONGEST + 1).replace(/\s+\S*$/, "").slice(0, LONGEST));

/** The line: words that ask for a change say "Changing", an answer in own words "Answering". The web app's is the same (writeto.ts). */
export function aboutLine(q: { title?: string | null; body: string; about?: string }, how: { own?: boolean; line?: string }): string {
  if (how.line) return `Changing: ${cut(plain(how.line))}`;
  return `${how.own ? "Answering" : "Changing"}: ${q.about ?? cut(plain(q.title || q.body.trim().split("\n")[0]))}`;
}

/** The question a message says it's about, in this chat; undefined for anything else. */
export function messageAbout(db: DB, chatId: string, raw: unknown): About | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { taskId, commentId, decided } = raw as Record<string, unknown>;
  if (typeof taskId !== "string" || typeof commentId !== "string") return undefined;
  table(db);
  const q = db.prepare("SELECT q.title, q.body, q.choices FROM task_comments q JOIN tasks t ON t.id = q.task_id WHERE q.id = ? AND q.task_id = ? AND t.chat_id = ? AND q.choices IS NOT NULL AND q.deleted_at IS NULL").get(commentId, taskId, chatId) as { title: string | null; body: string; choices: string } | undefined;
  if (!q) return undefined;
  const choices = storedChoices(q.choices), kept = keptOf(choices);
  return { taskId, commentId, line: aboutLine({ ...q, about: kept.about }, { own: !takesChange(choices), line: kept.decided?.find((l) => l.id === decided)?.label }) };
}
const takesChange = (choices: readonly Choice[] | null) => !!choices?.some((c) => c.note);
/** A request's `about`, from its message. */
export const aboutField = (v: unknown): { about?: About } => (v ? { about: v as About } : {});
