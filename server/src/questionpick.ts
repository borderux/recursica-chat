// SPDX-License-Identifier: AGPL-3.0-only
// A question people answer from a dropdown list, one choice or more at once. A service's to ask
// (taskcomments.ts, POST /api/service/tasks/:id/comments); a question without `pick` is as before.
//
// - `pick: { many?: true, none?: "<value>", again?: true }` beside `choices`. Its choices are 1 to
//   MAX_PICK_CHOICES of `{ value, label, description?, unavailable? }`. `unavailable` is why a choice
//   can't be picked, one line: it's listed with that reason. At least one choice can be picked.
//   `many`: more than one may be picked. `none`: the value of the choice that goes with no other.
//   `button`: what the button under the list says, "Use this" without it. `beside`: 1 to MAX_BESIDE values
//   of choices that stand as buttons next to it and not in the list, such as "Use no project". One click
//   answers with that choice alone. A service sends these two only where features has pickButtons.
// - The answer: POST /api/tasks/:id/comments/:cid/answer { choices: ["s1", "s2"] }. The question's
//   `answer` carries `choices`, every value in the question's order, and `choice`, the first of them,
//   for a reader that knows one. The answer comment's body is every label, "A, B and C".
// - `again: true`: the answer can be changed later, by whoever may answer. Each new answer is a comment
//   of its own, and the newest counts. It sends the same events as a first answer. It moves a task no
//   further, since the task didn't wait for it. The same answer once more is refused (409).
// - Storage: two more nullable columns of task_comments, JSON: pick on a question, picks on an answer.
//   An answer a newer one took the place of keeps its row, its answer_to with "#" and its place after
//   it ("tcm_x#1"). So answer_to stays unique, every reader of answer_to finds the answer that counts,
//   and a server from before this file still opens the table.
// - GET /api/service/features carries questionPick, always true, so a service asks one only where it shows.
import type { DB } from "./db.ts";
import { CommentRefusal, type Choice } from "./taskcomments.ts";

export const MAX_PICK_CHOICES = 100;
export const MAX_UNAVAILABLE = 200;
export const MAX_PICK_BUTTON = 80;
export const MAX_BESIDE = 3;

export interface Pick {
  many?: true;
  none?: string;
  again?: true;
  button?: string;
  beside?: string[];
}

const refuse = (why: string): never => {
  throw new CommentRefusal(400, why);
};
const flag = (v: unknown, name: string): boolean => {
  if (v !== undefined && typeof v !== "boolean") refuse(`pick.${name} must be true or false`);
  return v === true;
};

/** A question's pick from a request, its choices still to check: undefined when there's none. Throws a 400. */
export function parsePick(raw: unknown, isQuestion: boolean): Pick | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isQuestion) refuse("pick is for a question, with choices");
  if (typeof raw !== "object" || Array.isArray(raw)) refuse("pick must be { many, none, again, button, beside }");
  const { many, none, again, button, beside, ...rest } = raw as Record<string, unknown>;
  if (Object.keys(rest).length) refuse("pick takes many, none, again, button and beside only");
  if (none !== undefined && typeof none !== "string") refuse("pick.none must be a choice's value");
  const says = typeof button === "string" ? button.trim() : "";
  if (button !== undefined && (!says || /[\r\n]/.test(says) || says.length > MAX_PICK_BUTTON)) refuse(`pick.button must be one line of 1 to ${MAX_PICK_BUTTON} characters`);
  if (beside !== undefined && (!Array.isArray(beside) || !beside.length || beside.length > MAX_BESIDE || beside.some((v) => typeof v !== "string") || new Set(beside).size !== beside.length)) refuse(`pick.beside must be 1 to ${MAX_BESIDE} choices' values, each once`);
  return { ...(flag(many, "many") ? { many: true as const } : {}), ...(none !== undefined ? { none: none as string } : {}), ...(flag(again, "again") ? { again: true as const } : {}), ...(says ? { button: says } : {}), ...(beside === undefined ? {} : { beside: beside as string[] }) };
}

const TAKES = ["value", "label", "description", "unavailable"];

/** A pick question's choice may take only these fields. Throws a 400. */
export function checkPickChoice(c: Record<string, unknown>, n: number): void {
  const other = Object.keys(c).find((k) => !TAKES.includes(k) && c[k] !== undefined && c[k] !== null && c[k] !== false);
  if (other) refuse(`choice ${n} has ${other}: with pick, a choice takes value, label, description and unavailable only`);
}

/** Why a choice can't be picked, from a request: undefined when it can. Throws a 400. */
export function parseUnavailable(raw: unknown, n: number): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  const t = typeof raw === "string" ? raw.trim() : "";
  if (!t || /[\r\n]/.test(t)) refuse(`choice ${n}'s unavailable must be its reason, one line`);
  if (t.length > MAX_UNAVAILABLE) refuse(`choice ${n}'s unavailable is ${t.length} characters, over ${MAX_UNAVAILABLE}`);
  return t;
}

/** The pick and its choices fit each other. Throws a 400. */
export function checkPick(pick: Pick, choices: readonly Choice[]): void {
  if (!choices.some((c) => !c.unavailable)) refuse("no choice can be picked: leave at least one without unavailable");
  for (const v of pick.beside ?? []) {
    const c = choices.find((x) => x.value === v);
    if (!c) refuse(`pick.beside, ${v}, isn't one of the choices`);
    if (c!.unavailable) refuse("a choice pick.beside names can't be unavailable");
  }
  if (!choices.some((c) => !c.unavailable && !pick.beside?.includes(c.value))) refuse("the list has no choice that can be picked: leave at least one that isn't in pick.beside");
  if (pick.none === undefined) return;
  const none = choices.find((c) => c.value === pick.none);
  if (!none) refuse(`pick.none, ${pick.none}, isn't one of the choices`);
  if (none!.unavailable) refuse("the choice pick.none names can't be unavailable");
}

function parsed<T>(stored: unknown): T | undefined {
  if (typeof stored !== "string" || !stored) return undefined;
  try {
    return JSON.parse(stored) as T;
  } catch {
    return undefined;
  }
}
export const storedPick = (stored: unknown) => parsed<Pick>(stored);
export const storedPicks = (stored: unknown) => parsed<string[]>(stored);

/** The choices a person picked, from a request, in the question's order. Throws a 400. */
export function pickedChoices(raw: unknown, pick: Pick, choices: readonly Choice[]): Choice[] {
  if (!Array.isArray(raw) || !raw.length || raw.some((v) => typeof v !== "string")) refuse("choices must be a list of one or more of the question's values");
  const values = raw as string[];
  if (new Set(values).size !== values.length) refuse("a choice is in the answer twice");
  for (const v of values) {
    const c = choices.find((x) => x.value === v);
    if (!c) refuse(`choices must be from: ${choices.map((x) => x.value).join(", ")}`);
    if (c!.unavailable) refuse(`"${c!.label}" can't be picked: ${c!.unavailable}`);
  }
  if (values.length > 1 && !pick.many) refuse("This question takes one choice");
  if (values.length > 1 && pick.none !== undefined && values.includes(pick.none)) refuse(`"${choices.find((c) => c.value === pick.none)!.label}" goes with no other choice`);
  const alone = values.length > 1 ? choices.find((c) => values.includes(c.value) && pick.beside?.includes(c.value)) : undefined;
  if (alone) refuse(`"${alone.label}" goes with no other choice`);
  return choices.filter((c) => values.includes(c.value));
}

/** Labels in one line: "A", "A and B", "A, B and C". */
export const joined = (labels: readonly string[]) => (labels.length < 2 ? labels.join("") : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`);

/** An earlier answer's question: answer_to without its place, "tcm_x#1" is an answer to tcm_x. */
export const questionOf = (answerTo: unknown): string | null => (typeof answerTo === "string" && answerTo ? answerTo.split("#")[0] : null);

/**
 * Makes room for a new answer to a question: the one that counts now becomes an earlier one, its row
 * kept. In the caller's transaction, right before the new answer goes in.
 */
export function setAside(db: DB, questionId: string, priorId: string): void {
  const n = (db.prepare("SELECT COUNT(*) AS n FROM task_comments WHERE substr(answer_to, 1, ?) = ?").get(questionId.length + 1, `${questionId}#`) as { n: number }).n;
  db.prepare("UPDATE task_comments SET answer_to = ? WHERE id = ?").run(`${questionId}#${n + 1}`, priorId);
}
