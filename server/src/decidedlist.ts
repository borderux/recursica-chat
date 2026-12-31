// SPDX-License-Identifier: AGPL-3.0-only
// What an agent decided by itself, as a list on its question's card (taskcomments.ts; web/src/ui/decidedlist.tsx).
//
// - `decided: [{ id, group, label, value, question? | ask? }]`, a service's to give with a question: 1 to MAX_DECIDED, in
//   the order to show, those of one `group` (such as a page) under its name. Two ways to change one:
//   `question: { taskId, id }`, the question it took by itself (questiontakes.ts), which "Change" asks again; and `ask: true`:
//   "Change" opens a field for the person's words. A line with neither only says what it is.
// - The words are the card's own answer, { choice: "change", text, decided: "<id>" }, so a card with `ask` has a choice
//   "change" with `note: true`. Stored and given as `answer` with `decided`, `text`, and `said`, the line's label with the words.
// - A `question` that can't be asked again is left out where the card is read, and its line stays: it's gone, final, answered
//   by a person, or in another chat. Else it carries its `chatId`, and its `workRoles`.
// - Not with asMessage, groups or a pick. Storage: with what a question keeps (questioncards.ts Kept), and the answer's in
//   task_comments.decided_line. GET /api/service/features: questionDecided, always true.
import type { DB } from "./db.ts";
import { CommentRefusal, parseCommentBody, type Choice } from "./taskcomments.ts";
import { questionRolesField } from "./workroles.ts";

export const MAX_DECIDED = 40;
export const MAX_DECIDED_ID = 160;
export const MAX_DECIDED_LABEL = 200;
export const MAX_DECIDED_VALUE = 400;
const CHANGE = "change";

export interface DecidedLine {
  id: string;
  group: string;
  label: string;
  value: string;
  /** When read, also its chat and who may answer it. */
  question?: { taskId: string; id: string; chatId?: string; workRoles?: string[] };
  ask?: true;
}

const refuse = (why: string): never => {
  throw new CommentRefusal(400, why);
};
const absent = (v: unknown) => v === undefined || v === null;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const only = (v: Record<string, unknown>, keys: string[], what: string) => {
  const odd = Object.keys(v).find((k) => !keys.includes(k));
  if (odd) refuse(`${what} takes ${keys.join(", ")}, not ${odd.slice(0, 40)}`);
};
const oneLine = (v: unknown, what: string, most: number): string => {
  const t = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  if (!t || t.length > most) refuse(`${what} must be one line of 1 to ${most} characters`);
  return t;
};

/** The list from a request, checked; nothing without one. Throws a 400. */
export function parseDecided(raw: unknown, choices: readonly Choice[] | null, other: { asMessage?: boolean; groups?: boolean; pick?: boolean }): { decided?: DecidedLine[] } {
  if (absent(raw)) return {};
  if (!choices) refuse("decided is for a question, with choices");
  if (other.asMessage || other.groups || other.pick) refuse("decided goes with no asMessage, groups or pick");
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_DECIDED) refuse(`decided must be a list of 1 to ${MAX_DECIDED}`);
  const ids = new Set<string>();
  const decided = (raw as unknown[]).map((x, i): DecidedLine => {
    const at = `decided ${i + 1}`;
    if (!isObject(x)) return refuse(`${at} must be { id, group, label, value, question? or ask? }`);
    only(x, ["id", "group", "label", "value", "question", "ask"], at);
    const id = oneLine(x.id, `${at}'s id`, MAX_DECIDED_ID);
    if (ids.has(id)) refuse(`${at}: its id stands there twice`);
    ids.add(id);
    if (!absent(x.ask) && typeof x.ask !== "boolean") refuse(`${at}'s ask must be true or false`);
    if (!absent(x.question) && x.ask === true) refuse(`${at} takes question or ask, not both`);
    const line = { id, group: oneLine(x.group, `${at}'s group`, 80), label: oneLine(x.label, `${at}'s label`, MAX_DECIDED_LABEL), value: oneLine(x.value, `${at}'s value`, MAX_DECIDED_VALUE) };
    if (x.ask === true) return { ...line, ask: true };
    if (absent(x.question)) return line;
    if (!isObject(x.question)) return refuse(`${at}'s question must be { taskId, id }`);
    only(x.question, ["taskId", "id"], `${at}'s question`);
    return { ...line, question: { taskId: oneLine(x.question.taskId, `${at}'s question.taskId`, 80), id: oneLine(x.question.id, `${at}'s question.id`, 80) } };
  });
  if (decided.some((l) => l.ask) && !choices!.some((c) => c.value === CHANGE && c.note)) refuse('a line with ask needs a choice with the value "change" and note: true');
  return { decided };
}

/** The list as it's read: a question that can't be asked again is left out of its line. */
export function decidedField(db: DB, taskId: string, decided: readonly DecidedLine[] | undefined): { decided?: DecidedLine[] } {
  if (!decided) return {};
  const find = db.prepare(
    `SELECT t.chat_id AS chat, q.closed, q.work_roles AS roles, (SELECT 1 FROM task_comments a WHERE a.answer_to = q.id) AS answered FROM task_comments q JOIN tasks t ON t.id = q.task_id
     WHERE q.id = ? AND q.task_id = ? AND q.choices IS NOT NULL AND q.deleted_at IS NULL AND t.chat_id = (SELECT chat_id FROM tasks WHERE id = ?)`,
  );
  return {
    decided: decided.map(({ question, ...line }) => {
      const q = question && (find.get(question.id, question.taskId, taskId) as { chat: string; roles: string | null; closed: string | null; answered: 1 | null } | undefined);
      if (!q || q.answered) return line;
      const closed = q.closed ? (JSON.parse(q.closed) as { text?: string; final?: true }) : undefined;
      return closed && (!closed.text || closed.final) ? line : { ...line, question: { ...question!, chatId: q.chat, ...questionRolesField(db, q.roles) } };
    }),
  };
}

/** The person's words about one line, from an answer's request; nothing where it names none. Throws a 400. */
export function decidedAnswer(decided: readonly DecidedLine[] | undefined, raw: { decided?: unknown; choice?: unknown; text?: unknown }): { id: string; text: string; said: string } | undefined {
  if (raw.decided === undefined) return undefined;
  const line = decided?.find((l) => l.id === raw.decided && l.ask);
  if (!line) return refuse("decided must be the id of a line on this card that takes the person's words");
  if (raw.choice !== CHANGE) refuse('words about a line go with the choice "change"');
  const text = parseCommentBody(raw.text);
  return { id: line.id, text, said: `${line.label.replace(/[?:.\s]+$/, "")}: ${text}` };
}

export function storedDecided(raw: unknown): { id: string; text: string } | undefined {
  try {
    const v = typeof raw === "string" && raw ? JSON.parse(raw) : undefined;
    return isObject(v) ? (v as unknown as { id: string; text: string }) : undefined;
  } catch {
    return undefined;
  }
}
