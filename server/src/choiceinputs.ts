// SPDX-License-Identifier: AGPL-3.0-only
// A choice that needs one more thing asks for it right on the question's card: something from a list, or a
// short text (taskcomments.ts, web/src/ui/choiceinput.tsx). A service's to ask; a choice without these is as before.
//
// - `list: { label, button, empty, items: [{ value, label }] }` on a choice, or `field: { label, button, empty,
//   max? }`, never both. `label` names it, `button` sends it, `empty` is said when nothing was picked or
//   written. 1 to MAX_ITEMS items; `max` is the most characters of the text, MAX_FIELD without it.
// - `said`, with either: the line afterwards, with `{answer}` once, such as "Added to {answer}". The card then
//   says "Added to Example study, chosen by Person A". The answer comment's body is that line.
// - The answer: POST /api/tasks/:id/comments/:cid/answer { choice, value }. For a list `value` is one of the
//   question's own items, for a field the text. The question's `answer` carries `given: { value, label }`:
//   the item, or the text as both.
// - Once the agent has done it: PATCH /api/service/tasks/:id/comments/:cid { said, why? } puts another line in
//   the first one's place, such as "Added to {answer}" after "Adding to {answer}". `why`, one line, says why
//   something came out otherwise: "Not added to {answer}", why "The folder can't be reached". Only the question's own agent's
//   service, and only after an answer from a list or a field. Who answered, what and when never change, and no
//   answer event goes out: the question's comment does, with the new line. GET /api/service/features: saidLater.
// - Storage: list, field, said and why with the choices; one more nullable column of task_comments, given, on an answer.
// - GET /api/service/features carries choiceInputs, always true. An older server would take the choice
//   without what it asks for, so a service sends these only where it's true.
import { CommentRefusal, type Choice } from "./taskcomments.ts";

export const MAX_ITEMS = 200;
export const MAX_ITEM_LABEL = 120;
export const MAX_FIELD = 80;
const MOST_FIELD = 200;
const MAX_WORDS = 80;
const MAX_SAID = 120;
const MAX_WHY = 200;
const ITEM_VALUE = /^[A-Za-z0-9._:-]{1,100}$/;
/** Where the item or the text stands in `said`. */
export const ANSWER = "{answer}";

interface Asks {
  label: string;
  button: string;
  empty: string;
}
export type ChoiceList = Asks & { items: { value: string; label: string }[] };
export type ChoiceField = Asks & { max: number };
export interface ChoiceInput {
  list?: ChoiceList;
  field?: ChoiceField;
  said?: string;
  /** Why it came out otherwise, once the agent said so. */
  why?: string;
}
export interface Given {
  value: string;
  label: string;
}

const refuse = (why: string): never => {
  throw new CommentRefusal(400, why);
};
const absent = (v: unknown) => v === undefined || v === null;
const oneLine = (v: unknown): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");

function words(v: unknown, what: string, max: number): string {
  const t = oneLine(v);
  if (!t || t.length > max) refuse(`${what} must be one line of 1 to ${max} characters`);
  return t;
}
function only(v: unknown, what: string, keys: readonly string[]): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) refuse(`${what} must be an object with ${keys.join(", ")}`);
  const other = Object.keys(v as object).find((k) => !keys.includes(k));
  if (other) refuse(`${what} has ${other}: it takes ${keys.join(", ")} only`);
  return v as Record<string, unknown>;
}

function parseSaid(v: unknown, what: string): string {
  const line = words(v, what, MAX_SAID);
  if (line.split(ANSWER).length !== 2) refuse(`${what} must hold ${ANSWER} once`);
  return line;
}

/** The line that takes the first one's place, from a request. Throws a 400. */
export function parseSaidLater(raw: unknown): { said: string; why?: string } {
  const b = only(raw, "the body", ["said", "why"]);
  return { said: parseSaid(b.said, "said"), ...(absent(b.why) ? {} : { why: words(b.why, "why", MAX_WHY) }) };
}

/** What a choice asks for, from a request: empty when it asks for nothing. Throws a 400. */
export function parseChoiceInput(c: Record<string, unknown>, n: number, menus: boolean): ChoiceInput {
  const { list, field, said } = c;
  if (absent(list) && absent(field)) {
    if (!absent(said)) refuse(`choice ${n} has said, which is for a choice with a list or a field`);
    return {};
  }
  if (!absent(list) && !absent(field)) refuse(`choice ${n} takes a list or a field, not both`);
  if (menus) refuse(`choice ${n} takes no list and no field in a question with menus`);
  for (const k of ["note", "file"]) if (c[k] === true) refuse(`choice ${n} takes no ${k} beside its list or field`);
  if (!absent(c.decided)) refuse(`choice ${n} takes said, not decided, beside its list or field`);
  const line = parseSaid(said, `choice ${n}'s said`);
  const what = `choice ${n}'s ${absent(list) ? "field" : "list"}`;
  const o = only(absent(list) ? field : list, what, ["label", "button", "empty", absent(list) ? "max" : "items"]);
  const asks = { label: words(o.label, `${what}.label`, MAX_WORDS), button: words(o.button, `${what}.button`, MAX_WORDS), empty: words(o.empty, `${what}.empty`, MAX_WORDS) };
  if (absent(list)) {
    const max = absent(o.max) ? MAX_FIELD : (o.max as number);
    if (!Number.isInteger(max) || max < 1 || max > MOST_FIELD) refuse(`${what}.max must be a whole number from 1 to ${MOST_FIELD}`);
    return { field: { ...asks, max }, said: line };
  }
  const items = o.items;
  if (!Array.isArray(items) || !items.length || items.length > MAX_ITEMS) refuse(`${what}.items must be a list of 1 to ${MAX_ITEMS}`);
  const seen = new Set<string>();
  const parsed = (items as unknown[]).map((raw, i) => {
    const it = only(raw, `${what}, item ${i + 1},`, ["value", "label"]);
    if (typeof it.value !== "string" || !ITEM_VALUE.test(it.value)) refuse(`${what}, item ${i + 1}: value must be 1 to 100 letters, digits or . _ : -`);
    const value = it.value as string;
    if (seen.has(value)) refuse(`${what} has the item ${value} twice`);
    seen.add(value);
    return { value, label: words(it.label, `${what}, item ${i + 1}'s label`, MAX_ITEM_LABEL) };
  });
  return { list: { ...asks, items: parsed }, said: line };
}

/** What a person gave with their choice, from a request: undefined for a choice that asks for nothing. Throws a 400. */
export function givenWith(c: Choice | undefined, raw: unknown): Given | undefined {
  if (!c?.list && !c?.field) {
    if (raw !== undefined) refuse("That choice doesn't take a value");
    return undefined;
  }
  if (c.list) {
    if (absent(raw) || raw === "") refuse(c.list.empty);
    return c.list.items.find((x) => x.value === raw) ?? refuse("That isn't in the list");
  }
  if (!absent(raw) && typeof raw !== "string") refuse("value must be text");
  const text = oneLine(raw);
  if (!text) refuse(c.field!.empty);
  if (text.length > c.field!.max) refuse(`That's ${text.length} characters, and at most ${c.field!.max} fit`);
  return { value: text, label: text };
}

/** The line after such an answer, without who: "Added to Example study". The same as the web app's (web/src/choiceinputs.ts). */
export const saidLine = (said: string, given: Given): string => said.replace(ANSWER, () => given.label);

export function storedGiven(raw: unknown): Given | undefined {
  try {
    const v = typeof raw === "string" && raw ? JSON.parse(raw) : undefined;
    return typeof v?.value === "string" && typeof v?.label === "string" ? { value: v.value, label: v.label } : undefined;
  } catch {
    return undefined;
  }
}
