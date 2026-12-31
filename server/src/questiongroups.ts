// SPDX-License-Identifier: AGPL-3.0-only
// Several questions on one card, each with its own choices, and one button that answers all of them
// (taskcomments.ts asks and answers; web/src/ui/questiongroups.tsx).
//
// - `groups`, a service's to give with a question: 1 to MAX_GROUPS of { id, label, choices, many?, own? }.
//   A group's choices are 0 to MAX_GROUP_CHOICES of { value, label, description?, recommended?, file?, note? }.
//   With `many: true` people tick any number of them, none included; without it, exactly one, and at most one is
//   recommended. What's recommended is ticked from the start. `file: true`: the choice takes files, `note: true`:
//   it takes a line of text. `own: true`: the group takes the person's own words; a group without choices
//   needs it. `need`, 1 to MAX_GROUP_LABEL characters, such as "Choose a theme": the group needs an answer, and that is
//   what people are told without one. A group with `own` has no choice with `note`: it would be two lines of text.
// - Beside `groups` a question has one choice, the button that sends them all, such as "Start". It takes no
//   `pick`, no menus and no `ownAnswer`.
// - `groupsButton`, 1 to MAX_GROUPS_BUTTON characters, such as "Edit layout": the groups are in a window behind that
//   button, and the question keeps its own choices beside it, 1 to 6. `recommended` is then what's in use now.
//   The window's answer has the choice "groups", a value no choice of such a question may use.
// - The answer: { choice, groups: { <id>: { values, text?, files?, number? } } }. A group left out is one with nothing
//   chosen. Stored and given with every group, the values in the order they were sent, and `said`: the answer in
//   one line. From a window, the line names only what changed.
// - A group with `number`, { min, max, start, after? }, asks for a whole number, 0 to MAX_NUMBER: `start` stands in its
//   field, `after` is small behind it ("minutes"). It has no choices, many or own. Its answer: { values: [], number }.
//   Without `need`, an empty field says "Enter a number from 0 to 60".
// - GET /api/service/features: questionGroups, groupsWindow, neededGroups and groupNumbers, always true.
import { answerFileIds } from "./designfiles.ts";
import type { DB } from "./db.ts";
import { CommentRefusal, type Choice } from "./taskcomments.ts";

export const MAX_GROUPS = 5;
export const MAX_GROUP_CHOICES = 12;
export const MAX_GROUP_LABEL = 80;
export const MAX_GROUPS_BUTTON = 40;
export const MAX_GROUP_TEXT = 1000;
/** The choice of an answer from the window. */
export const GROUPS = "groups";

export interface GroupChoice {
  value: string;
  label: string;
  description?: string;
  recommended?: true;
  file?: true;
  note?: true;
}
/** A whole number, from the smallest to the largest, with what stands in the field at the start and small words behind it. */
export interface GroupNumber {
  min: number;
  max: number;
  start: number;
  after?: string;
}
export const MAX_NUMBER = 1_000_000;
export const MAX_NUMBER_AFTER = 120;
export interface QuestionGroup {
  id: string;
  label: string;
  /** Not in a group with a number. */
  choices: GroupChoice[];
  number?: GroupNumber;
  many?: true;
  own?: true;
  need?: string;
}
export type GroupAnswers = Record<string, { values: string[]; text?: string; files?: string[]; number?: number }>;

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const refuse = (why: string): never => {
  throw new CommentRefusal(400, why);
};
const absent = (v: unknown) => v === undefined || v === null;
const oneLine = (v: unknown, what: string, max: number): string => {
  const t = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  if (!t || t.length > max) refuse(`${what} must be one line of 1 to ${max} characters`);
  return t;
};
const flag = (v: unknown, what: string): boolean => {
  if (!absent(v) && typeof v !== "boolean") refuse(`${what} must be true or false`);
  return v === true;
};
function only(v: unknown, what: string, keys: readonly string[]): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) refuse(`${what} must be an object`);
  const other = Object.keys(v as object).find((k) => !keys.includes(k));
  if (other) refuse(`${what} has ${other}: it takes ${keys.join(", ")} only`);
  return v as Record<string, unknown>;
}

const whole = (v: unknown, what: string, min = 0, max = MAX_NUMBER): number => {
  if (!Number.isInteger(v) || (v as number) < min || (v as number) > max) refuse(`${what} must be a whole number from ${min} to ${max}`);
  return v as number;
};
/** A number's limits, and its words behind the field, from a request. Throws a 400. */
export function numberLimits(v: { min?: unknown; max?: unknown; after?: unknown }, what: string): { min: number; max: number; after?: string } {
  const min = whole(v.min, `${what}'s min`);
  return { min, max: whole(v.max, `${what}'s max`, min), ...(absent(v.after) ? {} : { after: oneLine(v.after, `${what}'s after`, MAX_NUMBER_AFTER) }) };
}
export const numberIn = (v: unknown, l: { min: number; max: number }, what: string): number => whole(v, what, l.min, l.max);
/** A number with its unit, the words behind the field up to the first full stop when they're short: "3 minutes". */
export const numberSaid = (n: number, after?: string): string => {
  const unit = (after ?? "").split(/[.,;:(]/)[0].trim();
  return unit && unit.length <= 20 ? `${n} ${unit}` : String(n);
};

function parseGroup(raw: unknown, n: number): QuestionGroup {
  const what = `group ${n}`;
  const g = only(raw, what, ["id", "label", "choices", "many", "own", "need", "number"]);
  if (typeof g.id !== "string" || !NAME.test(g.id)) refuse(`${what}'s id must be 1 to 40 of a-z, 0-9 and "-", starting with a letter or digit`);
  if (!absent(g.number)) {
    if (!absent(g.choices) || !absent(g.many) || !absent(g.own)) refuse(`${what} asks for a number, so it has no choices, many or own`);
    const v = only(g.number, `${what}'s number`, ["min", "max", "start", "after"]);
    const { min, max, after } = numberLimits(v, `${what}'s number`);
    const number = { min, max, start: numberIn(v.start, { min, max }, `${what}'s number's start`), ...(after ? { after } : {}) };
    return { id: g.id as string, label: oneLine(g.label, `${what}'s label`, MAX_GROUP_LABEL), choices: [], number, ...(absent(g.need) ? {} : { need: oneLine(g.need, `${what}'s need`, MAX_GROUP_LABEL) }) };
  }
  const many = flag(g.many, `${what}'s many`);
  const own = flag(g.own, `${what}'s own`);
  const list = absent(g.choices) ? [] : g.choices;
  if (!Array.isArray(list) || list.length > MAX_GROUP_CHOICES) refuse(`${what}'s choices must be a list of 0 to ${MAX_GROUP_CHOICES}`);
  const choices = (list as unknown[]).map((x, i): GroupChoice => {
    const at = `${what}, choice ${i + 1}`;
    const c = only(x, at, ["value", "label", "description", "recommended", "file", "note"]);
    if (typeof c.value !== "string" || !NAME.test(c.value)) refuse(`${at}: value must be 1 to 40 of a-z, 0-9 and "-", starting with a letter or digit`);
    const [recommended, file, note] = (["recommended", "file", "note"] as const).map((k) => flag(c[k], `${at}: ${k}`));
    if (file && note) refuse(`${at} takes files or a line of text, not both`);
    return {
      value: c.value as string,
      label: oneLine(c.label, `${at}: label`, 80),
      ...(absent(c.description) ? {} : { description: oneLine(c.description, `${at}: description`, 400) }),
      ...(recommended ? { recommended: true as const } : {}),
      ...(file ? { file: true as const } : {}),
      ...(note ? { note: true as const } : {}),
    };
  });
  if (new Set(choices.map((c) => c.value)).size !== choices.length) refuse(`${what} has a value twice`);
  if (!choices.length && !own) refuse(`${what} has no choices: it needs own: true`);
  if (own && choices.some((c) => c.note)) refuse(`${what} takes the person's own words, so none of its choices takes a note`);
  if (choices.filter((c) => c.note).length > 1 || choices.filter((c) => c.file).length > 1) refuse(`${what} has at most one choice with a note and one with files`);
  if (!many && choices.filter((c) => c.recommended).length > 1) refuse(`${what} takes one choice, so at most one is recommended`);
  return { id: g.id as string, label: oneLine(g.label, `${what}'s label`, MAX_GROUP_LABEL), choices, ...(many ? { many: true as const } : {}), ...(own ? { own: true as const } : {}), ...(absent(g.need) ? {} : { need: oneLine(g.need, `${what}'s need`, MAX_GROUP_LABEL) }) };
}

/** A question's groups and the button of their window, from a request: empty when there are none. Throws a 400. */
export function parseGroups(raw: { groups?: unknown; groupsButton?: unknown; groupsPreview?: unknown }, isQuestion: boolean): { groups?: QuestionGroup[]; groupsButton?: string; groupsPreview?: true } {
  const follows = flag(raw.groupsPreview, "groupsPreview");
  if (follows && absent(raw.groupsButton)) refuse("groupsPreview is for groups in a window, with groupsButton");
  if (absent(raw.groups)) {
    if (!absent(raw.groupsButton)) refuse("groupsButton is for a question with groups");
    return {};
  }
  if (!isQuestion) refuse("groups are for a question, with choices");
  if (!Array.isArray(raw.groups) || !raw.groups.length || raw.groups.length > MAX_GROUPS) refuse(`groups must be a list of 1 to ${MAX_GROUPS}`);
  const groups = (raw.groups as unknown[]).map((g, i) => parseGroup(g, i + 1));
  if (new Set(groups.map((g) => g.id)).size !== groups.length) refuse("two groups have the same id");
  return { groups, ...(absent(raw.groupsButton) ? {} : { groupsButton: oneLine(raw.groupsButton, "groupsButton", MAX_GROUPS_BUTTON) }), ...(follows ? { groupsPreview: true as const } : {}) };
}

/** The question's own choices fit beside its groups. Throws a 400. */
export function checkGroups(q: { groups?: QuestionGroup[]; groupsButton?: string }, choices: readonly Choice[], ownAnswer: boolean): void {
  if (!q.groups) return;
  if (choices.some((c) => c.menu)) refuse("a question with groups has no menus");
  if (q.groupsButton) {
    if (choices.some((c) => c.value === GROUPS)) refuse(`the value ${GROUPS} is kept for the answer from the window`);
    return;
  }
  if (ownAnswer) refuse("a question with groups takes no ownAnswer: give a group own: true");
  const [send, ...more] = choices;
  if (more.length) refuse("beside groups a question has one choice, the button that sends them");
  if (send.note || send.file || send.list || send.field) refuse("the button that sends the groups takes no note, files, list or field");
}

/** What a person chose in each group, from a request, every group in it. Throws a 400 that names the group. */
export function groupAnswers(db: DB, taskId: string, userId: string, groups: readonly QuestionGroup[], raw: unknown): GroupAnswers {
  const all = only(raw ?? {}, "groups", groups.map((g) => g.id));
  return Object.fromEntries(
    groups.map((g) => {
      const a = only(all[g.id] ?? {}, `"${g.label}"`, ["values", "text", "files", "number"]);
      if (g.number) {
        if ((Array.isArray(a.values) ? a.values.length : !absent(a.values)) || !absent(a.text) || !absent(a.files)) refuse(`"${g.label}" takes a number only`);
        if (!Number.isInteger(a.number) || (a.number as number) < g.number.min || (a.number as number) > g.number.max) refuse(g.need ?? `Enter a number from ${g.number.min} to ${g.number.max}`);
        return [g.id, { values: [], number: a.number as number }];
      }
      if (!absent(a.number)) refuse(`"${g.label}" takes no number`);
      const sent = absent(a.values) ? [] : a.values;
      if (!Array.isArray(sent) || !sent.every((v) => g.choices.some((c) => c.value === v)) || new Set(sent).size !== sent.length) refuse(`"${g.label}": values must be a list of its choices, each once`);
      const chosen = g.choices.filter((c) => (sent as unknown[]).includes(c.value));
      if (!absent(a.text) && typeof a.text !== "string") refuse(`"${g.label}": text must be text`);
      const text = ((a.text as string | undefined) ?? "").trim();
      if (text.length > MAX_GROUP_TEXT) refuse(`"${g.label}": that's ${text.length} characters, and at most ${MAX_GROUP_TEXT} fit`);
      const note = chosen.find((c) => c.note);
      if (text && !g.own && !note) refuse(`"${g.label}" takes no text`);
      if (note && !text) refuse(`"${g.label}": "${note.label}" needs a line of text`);
      if (!g.many && g.choices.length && chosen.length + (g.own && text ? 1 : 0) !== 1) refuse((!chosen.length && !text && g.need) || `"${g.label}": choose one`);
      if (g.need && !chosen.length && !text) refuse(g.need);
      const file = chosen.find((c) => c.file);
      if (!file && !absent(a.files)) refuse(`"${g.label}" takes no files`);
      const files = file ? answerFileIds(db, taskId, userId, a.files) : undefined;
      if (files && !Array.isArray(files)) refuse(`"${g.label}": ${files.refusal}`);
      return [g.id, { values: chosen.map((c) => c.value), ...(text ? { text } : {}), ...(files ? { files: files as string[] } : {}) }];
    }),
  );
}

const start = (g: QuestionGroup) => g.choices.filter((c) => c.recommended).map((c) => c.value);
const changed = (g: QuestionGroup, a: { values: string[]; text?: string; number?: number }) => (g.number && a.number !== g.number.start) || !!a.text || a.values.join("\n") !== start(g).join("\n");

/** Whether a window's answer is other than what's in use now. */
export const changesSomething = (groups: readonly QuestionGroup[], all: GroupAnswers): boolean => groups.some((g) => changed(g, all[g.id]));

/** The answer in one line: "Header: Logo, Search. Theme: Standard theme". From a window, only what changed. `between` the groups: a line break where each has its own line. */
export function groupsSaid(groups: readonly QuestionGroup[], all: GroupAnswers, onlyChanged: boolean, between = ". "): string {
  return groups
    .filter((g) => !onlyChanged || changed(g, all[g.id]))
    .flatMap((g) => {
      const a = all[g.id];
      const note = g.choices.find((c) => c.note && a.values.includes(c.value));
      const words = a.values.map((v) => g.choices.find((c) => c.value === v)!.label + (note?.value === v ? ` (${a.text})` : ""));
      if (g.number) words.push(numberSaid(a.number!, g.number.after));
      if (a.text && !note) words.push(a.text);
      // a group for the person's own words that they left empty says nothing
      return words.length || g.choices.length ? [`${g.label.replace(/[?:.\s]+$/, "")}: ${words.join(", ") || "none"}`] : [];
    })
    .join(between);
}

export function storedGroupAnswers(raw: unknown): GroupAnswers | undefined {
  try {
    const v = typeof raw === "string" && raw ? JSON.parse(raw) : undefined;
    return v && typeof v === "object" ? v : undefined;
  } catch {
    return undefined;
  }
}
