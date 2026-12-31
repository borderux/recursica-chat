// SPDX-License-Identifier: AGPL-3.0-only
// One question, one card: what a question carries beside its text and choices (taskcomments.ts), and what
// a task that is only a question says about itself. A question stays a task: the Board finds it that way.
//
// - `link: { label, url }`, a service's to give: one button, named by `label`, that opens the thing the
//   question is about in a new tab. `url` is http or https, without a name or password in it.
// - `alone: true | false`, a service's to give: whether the task is only its question. Left out, the server
//   tells by the words: a task whose title is its question's is only a question. The task JSON then says
//   `asks: true` (services.ts task()), and the web app draws no task list and no task's window for it.
//   Once its service reports progress on it while it is in progress, it's work, for good (markWork).
//   A plan message stored before this came says it too, when it's read (planAsks).
// - One name: when a plan group is renamed (plangroups.ts), people see the new name in the questions of
//   its plans too, asked before the rename or, with the name the service suggested, after it. The stored
//   text and what services read stay as the service asked it, since a service may know its question by
//   its words. An answer in a person's own words stays as they wrote it.
// - Storage: no column and no table. All of it is in the question's own choices (JSON), on the first one,
//   as `card`. It never leaves the server there (bareChoices), and it goes with a deleted question.
// - GET /api/service/features carries questionLinks, questionAlone and answerLine, always true. answerLine:
//   an answered question is one short line that says what was chosen and by whom, so a service
//   needn't say it again in a message.
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { CommentRefusal, announce, table, type Choice } from "./taskcomments.ts";
import { holdsName, swapWords } from "./plangrouptitles.ts";
import { afterTitle, sameQuestion } from "./samequestion.ts";
import type { Stays } from "./questionstays.ts";
import type { QuestionGroup } from "./questiongroups.ts";
import type { LabelledPicture } from "./questionpictures.ts";
import type { DecidedLine } from "./decidedlist.ts";
import type { ListedPage } from "./pagelist.ts";

export const MAX_LINK_LABEL = 40;
export const MAX_LINK_URL = 2000;

export interface QuestionLink {
  label: string;
  url: string;
}
/** What the first choice keeps for the question. */
export interface Kept extends Stays {
  link?: QuestionLink;
  alone?: boolean;
  /** Its task went on as work: it has more than this question. */
  work?: true;
  /** Names that changed since it was asked, oldest first: [before, after]. */
  names?: [string, string][];
  /** Several questions on the card, and the button of their window (questiongroups.ts). */
  groups?: QuestionGroup[];
  groupsButton?: string;
  /** Its window's picture follows each click (groupspreview.ts). */
  groupsPreview?: true;
  /** It shows as an ordinary message (questionmessage.ts). */
  asMessage?: true;
  /** Several pictures (questionpictures.ts). */
  pictures?: LabelledPicture[];
  /** The pages it's about, and whether they can be changed on the card (pagelist.ts). */
  pages?: ListedPage[];
  pagesEdit?: true;
  /** The thing it's about, in a few words (aboutline.ts). */
  about?: string;
  /** What its agent decided by itself (decidedlist.ts). */
  decided?: DecidedLine[];
}

const refuse = (why: string): never => {
  throw new CommentRefusal(400, why);
};

/** A question's link from a request, checked: undefined when there's none. Throws a 400. */
export function parseLink(raw: unknown, isQuestion: boolean): QuestionLink | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isQuestion) refuse("link is for a question, with choices");
  if (typeof raw !== "object" || Array.isArray(raw)) refuse("link must be { label, url }");
  const { label, url, ...rest } = raw as Record<string, unknown>;
  if (Object.keys(rest).length) refuse("link takes label and url only");
  const name = typeof label === "string" ? label.replace(/\s+/g, " ").trim() : "";
  if (!name || name.length > MAX_LINK_LABEL) refuse(`link.label is the button's name, 1 to ${MAX_LINK_LABEL} characters`);
  if (typeof url !== "string" || url.length > MAX_LINK_URL) refuse(`link.url must be an address of at most ${MAX_LINK_URL} characters`);
  let u: URL | undefined;
  try {
    u = new URL(url as string);
  } catch {
    refuse("link.url isn't an address");
  }
  if (u!.protocol !== "https:" && u!.protocol !== "http:") refuse("link.url must start with http:// or https://");
  if (u!.username || u!.password) refuse("link.url can't hold a name or a password");
  return { label: name, url: u!.href };
}

/** Whether the task is only this question, from a request: undefined when it doesn't say. Throws a 400. */
export function parseAlone(raw: unknown, isQuestion: boolean): boolean | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "boolean") refuse("alone must be true or false");
  if (!isQuestion) refuse("alone is for a question, with choices");
  return raw as boolean;
}

type Stored = Choice & { card?: Kept };

export const keptOf = (choices: readonly Choice[] | null | undefined): Kept => (choices?.[0] as Stored | undefined)?.card ?? {};

/** The choices as asked, without what the first one keeps for the question. */
export function bareChoices(choices: Choice[] | null): Choice[] | null {
  if (!choices || !(choices[0] as Stored | undefined)?.card) return choices;
  const { card: _, ...first } = choices[0] as Stored;
  return [first, ...choices.slice(1)];
}

/** The choices to store, the first with what the question keeps; as they are when it keeps nothing. */
export function withKept(choices: Choice[], kept: Kept): Choice[] {
  const card = Object.fromEntries(Object.entries(kept).filter(([, v]) => v !== undefined)) as Kept;
  const bare = bareChoices(choices)!;
  return Object.keys(card).length ? [{ ...bare[0], card } as Stored, ...bare.slice(1)] : bare;
}

/** A text as people see it now: each name that changed since, by its new one. */
export const named = (text: string, kept: Kept): string => (kept.names ?? []).reduce((t, [from, to]) => swapWords(t, from, to), text);

/** The choices' words as people see them now. */
export function namedChoices(choices: Choice[] | null, kept: Kept): Choice[] | null {
  if (!choices || !kept.names?.length) return choices;
  return choices.map((c) => ({
    ...c,
    label: named(c.label, kept),
    ...(c.description === undefined ? {} : { description: named(c.description, kept) }),
    ...(c.reason === undefined ? {} : { reason: named(c.reason, kept) }),
    ...(c.decided === undefined ? {} : { decided: named(c.decided, kept) }),
    ...(c.unavailable === undefined ? {} : { unavailable: named(c.unavailable, kept) }),
  }));
}

const parsed = (raw: unknown): Choice[] | null => {
  try {
    const v = typeof raw === "string" && raw ? JSON.parse(raw) : null;
    return Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
};
export const keptIn = (raw: unknown): Kept => keptOf(parsed(raw));

/** Every word of a question that may hold a name. */
const wordsOf = (q: { title?: string | null; body: string; details?: string | null }, choices: Choice[]) =>
  [q.title ?? "", q.body, q.details ?? "", ...choices.flatMap((c) => [c.label, c.description ?? "", c.reason ?? "", c.decided ?? "", c.unavailable ?? ""])].join("\n");

/**
 * The name a question on this plan's task was asked with, when it's the one its service suggested for the
 * plan group and a person has given the group another since: [suggested, now].
 */
export function namesAtStart(db: DB, planId: string, q: { title?: string; body: string; details?: string }, choices: Choice[]): [string, string][] | undefined {
  if (!planId) return undefined;
  const r = db
    .prepare("SELECT n.suggested, g.name FROM plan_group_plans p JOIN plan_groups g ON g.id = p.group_id JOIN plan_group_namings n ON n.group_id = g.id WHERE p.plan_id = ?")
    .get(planId) as { suggested: string; name: string } | undefined;
  if (!r || !r.suggested || !r.name || r.suggested === r.name) return undefined;
  const words = wordsOf(q, choices);
  return holdsName(words, r.suggested) && !holdsName(words, r.name) ? [[r.suggested, r.name]] : undefined;
}

/** A plan group is renamed: the questions of its plans that hold its name show the new one, live. */
export function renameInQuestions(app: App, groupId: string, from: string, to: string): void {
  if (!from || !to || from === to) return;
  const { db } = app;
  table(db);
  const rows = db
    .prepare("SELECT q.id, q.task_id, q.title, q.body, q.details, q.choices FROM plan_group_plans p JOIN tasks t ON t.plan_id = p.plan_id JOIN task_comments q ON q.task_id = t.id WHERE p.group_id = ? AND q.choices IS NOT NULL AND q.deleted_at IS NULL ORDER BY q.created_at, q.rowid")
    .all(groupId) as { id: string; task_id: string; title: string | null; body: string; details: string | null; choices: string }[];
  const changed = new Map<string, string[]>();
  for (const r of rows) {
    const choices = parsed(r.choices);
    if (!choices?.length) continue;
    const kept = keptOf(choices);
    if (!holdsName(named(wordsOf(r, choices), kept), from)) continue;
    db.prepare("UPDATE task_comments SET choices = ? WHERE id = ?").run(JSON.stringify(withKept(choices, { ...kept, names: [...(kept.names ?? []), [from, to]] })), r.id);
    changed.set(r.task_id, [...(changed.get(r.task_id) ?? []), r.id]);
  }
  for (const [taskId, ids] of changed) announce(app, taskId, ...ids);
  const plans = new Set([...changed.keys()].map((tid) => app.svc.task(tid)?.planId).filter(Boolean) as string[]);
  for (const p of plans) app.svc.refreshPlanCard(p);
}

/** The task is work: its service reported progress on it. Kept with its first question; without one, addComment keeps it. */
export function markWork(db: DB, taskId: string): void {
  table(db);
  const r = db.prepare("SELECT id, choices FROM task_comments WHERE task_id = ? AND choices IS NOT NULL AND deleted_at IS NULL ORDER BY created_at, rowid LIMIT 1").get(taskId) as { id: string; choices: string } | undefined;
  const choices = r && parsed(r.choices);
  if (!r || !choices?.length || keptOf(choices).work) return;
  db.prepare("UPDATE task_comments SET choices = ? WHERE id = ?").run(JSON.stringify(withKept(choices, { ...keptOf(choices), work: true })), r.id);
}

/** Whether a first question comes on a task that is work already: in progress, with a progress line. */
export const workBefore = (db: DB, t: { id: string; status: string; progress?: string }): true | undefined =>
  t.status === "working" && t.progress && !db.prepare("SELECT 1 FROM task_comments WHERE task_id = ? AND choices IS NOT NULL LIMIT 1").get(t.id) ? true : undefined;

/** A plan's message as read: its steps say `asks` where they were stored before the server knew it. Stored as it was. */
export function planAsks<M extends { kind: string; meta?: any }>(db: DB, m: M): M {
  const steps = m.kind === "plan" ? m.meta?.steps : undefined;
  if (!Array.isArray(steps) || !steps.length) return m;
  // a list with any work in it is drawn: the first such step settles it
  const asks = (s: any) => {
    if (typeof s?.id !== "string") return false;
    if (s.asks === true) return true;
    const row = db.prepare("SELECT id, title FROM tasks WHERE id = ?").get(s.id) as { id: string; title: string } | undefined;
    return !!row && asksOnly(db, row);
  };
  if (steps.every((s) => s?.asks === true) || !steps.every(asks)) return m;
  return { ...m, meta: { ...m.meta, steps: steps.map((s) => ({ ...s, asks: true })) } };
}

/**
 * Whether the task is only a question: never once it's work, else what its service said (`alone`, the
 * latest that says), else whether its first question's title, or first line, has the task's own words
 * (samequestion.ts). A task without a question isn't.
 */
export function asksOnly(db: DB, row: { id: string; title: string }): boolean {
  table(db);
  const qs = db.prepare("SELECT title, body, choices FROM task_comments WHERE task_id = ? AND author_type = 'agent' AND choices IS NOT NULL AND deleted_at IS NULL ORDER BY created_at, rowid").all(row.id) as { title: string | null; body: string; choices: string }[];
  if (!qs.length) return false;
  const kept = qs.map((q) => keptIn(q.choices));
  if (kept.some((k) => k.work)) return false;
  const said = kept.map((k) => k.alone).filter((x) => x !== undefined);
  if (said.length) return said.at(-1)!;
  const [q] = qs;
  const words = named(q.title || q.body.split("\n")[0], kept[0]);
  return sameQuestion(words, row.title) || (!q.title && afterTitle(row.title, words) > 0);
}
