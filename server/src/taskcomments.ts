// SPDX-License-Identifier: AGPL-3.0-only
// Comments on a task: short plain-text notes, kept with the task, that people (and, through a
// service, the agent the task belongs to) leave on it.
//
// - Storage: the task_comments table, one row per comment, in a shape upstream's code can read too
//   (sharedtables.ts). There are no edits. A delete is soft: the row stays, its body is cleared, and it shows as "Comment deleted".
// - Mentions: a comment keeps the agent each @mention named when it was posted, by the agent's id, in one
//   more nullable column, mentions (agentkeys.ts), so an old mention still means that agent after a rename.
//   The JSON has them as `mentioned`, as a chat message does. They go with the body on a delete.
// - The body is plain text, 1 to 4000 characters after trimming. The web app renders it the way it
//   renders a chat message, with no HTML.
// - Who: anyone who can see the task's chat, by the same rule as GET /api/tasks (chatsForUser), reads
//   and posts. A task that is archived, or in a chat the person can't see, is 404. A finished task
//   (done, cancelled) still takes comments. The author, or an admin (admin or owner), deletes one.
// - The task JSON gains `commentCount` (services.ts task()): its comments that aren't deleted, and
//   aren't a question or an answer to one.
// - Events: `task_comment` { chatId, taskId, comment } for a new or deleted comment, then the `task`
//   event, so commentCount changes live. Both go to sockets by the task's chat, like every `task` event
//   (eventfilter.ts).
// - A comment never wakes an agent and never posts a chat message: nothing here delivers anything.
// - People's routes: GET and POST /api/tasks/:id/comments, DELETE /api/tasks/:id/comments/:cid.
//   Service routes, for a task in a chat the service drives (drivenagents.ts): GET and POST
//   /api/service/tasks/:id/comments; a service posts as the driven agent the task belongs to.
// - Agents' core tools (taskCommentTools, registered in app.ts as attach_files is): task_comments reads
//   a task's comments and task_comment posts one as the agent, for a task in a chat the agent is in.
//
// Questions: a comment with 2 to 6 choices, which people answer with one click.
// - Storage: three nullable columns on task_comments, added in place to an older table: choices (JSON
//   [{ value, label }]) on a question; answer_to (the question's id) and choice (the chosen value) on an
//   answer. A unique index on answer_to keeps it to one answer per question.
// - A service asks one for the agent it drives: POST /api/service/tasks/:id/comments { body, choices }.
//   Agents' own tools don't ask questions.
// - A person who sees the task answers: POST /api/tasks/:id/comments/:cid/answer { choice }. The answer
//   is a comment from that person, its body the choice's label. It sends task_comment for the answer,
//   then for the question (now with its answer), then task. It wakes no one: the service reads the
//   answer with its comments route. A task at Needs you with no other question waiting goes to Working
//   at once; a choice marked `note: true` waits for the person's next comment first (taskanswered.ts).
// - A question moves a task at To do, Working or Checking to Needs you, and an agent or a service can't
//   move it on while a person's answer waits (taskwaiting.ts).
// - An answer is deleted like any comment, and the question stays answered. A deleted question loses
//   its choices with its body, and can't be answered.
// - The task JSON gains openQuestions (services.ts task()): its questions that aren't answered or deleted.
//   And openApprovals: those of them that ask for an approval, with a choice whose value is "approve".
//
// Work roles (workroles.ts): a service's question may take `workRoles` beside `choices`, kept in a
// fourth nullable column, work_roles. While they're on, only people who hold a role answer, and only one
// of the question's roles when it has some; nothing falls back to anyone.
//
// Question cards (web/src/ui/questioncard.tsx): a question looks and works the same on the card and in
// the chat.
// - A service's question may take `title` (one line, at most MAX_QUESTION_TITLE characters, about the
//   question itself) and `ownAnswer: true` (people may answer in their own words), kept in two more
//   nullable columns, title and own_answer. Neither goes on a comment without choices.
// - A service's question may take `details`: what its team reads and a person answering needs not, such
//   as a check's score and ids (at most MAX_QUESTION_DETAILS characters, lines kept), kept in one more
//   nullable column, details. The card folds it away under "Details". Not on a comment without choices.
// - A choice may take `description` (what it leads to, at most MAX_CHOICE_DESCRIPTION characters), and
//   one choice may be `recommended: true` with its `reason` (one line, at most MAX_REASON characters).
//   The value "own" is kept for an answer in the person's own words.
// - A choice may take `decided`: the decision as one sentence that stands alone, said once the choice is
//   taken (one line, at most MAX_DECIDED characters). The answered line says it, then who chose it and
//   when (answersentence.ts); without it, the question's title and the choice's label say it.
// - An answer in the person's own words: POST /api/tasks/:id/comments/:cid/answer { text }, only for a
//   question with ownAnswer. Its choice is "own" and its body the text; the question's answer carries
//   `text`. It moves the task on at once, like any choice that isn't a note.
// - A choice may take `file: true` (never with note): people answer it with files they upload to the
//   task, one zip or up to 8 .json and .css files (designfiles.ts): POST .../answer { choice, files: [ids] }.
//   The ids are kept in one more nullable column, answer_files; the question's answer carries
//   `files: [{ id, name, size, sha256 }]`. A file choice takes no other answer, and no other choice files.
// - The task JSON gains openQuestion (services.ts task()): the question that waits first, its title and
//   its roles as people see them (workroles.ts shownRoles), or null.
//
// The training choice (trainingchoice.ts, CIRCLECHAT_TRAINING_CHOICE): a service's question may take
// `training: { label }`, and the person's answer `trains`, kept in two more nullable columns, training
// and trains.
//
// Questions one at a time, and the picture a question is about: `series`, `picture` and a choice's `ends`
// (questionseries.ts). A question answered from a dropdown, one choice or more, that may be answered
// again: `pick` (questionpick.ts). Small menus on the card, a choice's `menu` and `now`: questionmenus.ts.
// A question its agent closes because nobody answered in time, `closed`: questionclosed.ts.
// A question with a time limit, counted down on its card, `takes`, and what was taken: questiontakes.ts.
// A choice that opens a list or a text field on the card, `list`, `field` and `said`: choiceinputs.ts.
import { bringQuestion, questionInChat, sayAnswer } from "./answerbubble.ts";
import type { Hono } from "hono";
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { now } from "./db.ts";
import { commentMentions, mentionedInComment, mentionsNow } from "./agentkeys.ts";
import { mentions } from "./services.ts";
import { answerFileIds, answerFilesJson, type AnswerFile } from "./designfiles.ts";
import { id } from "./crypto.ts";
import { drivenAgents, type ServiceAccount } from "./serviceaccounts.ts";
import { personHandle } from "./profile.ts";
import { forService } from "./verifieddomain.ts";
import { WorkRolesRefusal, answerRefusal, parseQuestionRoles, questionRoles, questionRolesField, rolesForService, shownRoles, workRolesOf } from "./workroles.ts";
import type { CallContext, ToolDef } from "./gateway.ts";
import { answerChanged, moveOnAnswer } from "./taskanswered.ts";
import { sharedTaskComments } from "./sharedtables.ts";
import { holdForQuestion } from "./taskwaiting.ts";
import { answeredLine, personName } from "./answersentence.ts";
import { parseTraining, parseTrains, trainingField, trainsField } from "./trainingchoice.ts";
import { askPreview, previewResponse } from "./groupspreview.ts";
import { changePages, LATE, type ListedPage, parsePages } from "./pagelist.ts";
import { checkMessageChoices, parseAsMessage } from "./questionmessage.ts";
import { beginAnswer, changeTaken, parseTakes, takesField, type Takes } from "./questiontakes.ts";
import { CLOSED_TEXT, closeQuestion, closedField, tookAtOnce, type Closed } from "./questionclosed.ts";
import { REPLACED_TEXT, inItsPlace, replacedWords } from "./questionreplaced.ts";
import { givenWith, parseChoiceInput, parseSaidLater, saidLine, storedGiven, type ChoiceInput, type Given } from "./choiceinputs.ts";
import { asksMenus, checkMenus, choiceText, menuAnswer, parseMenu } from "./questionmenus.ts";
import { moreToCome, oneAtATime, parsePicture, parseSeries, seriesFields, type Picture, type Series } from "./questionseries.ts";
import { aboutLine, parseAbout } from "./aboutline.ts";
import { decidedAnswer, decidedField, parseDecided, storedDecided, type DecidedLine } from "./decidedlist.ts";
import { GROUPS, changesSomething, checkGroups, groupAnswers, groupsSaid, parseGroups, storedGroupAnswers, type GroupAnswers, type QuestionGroup } from "./questiongroups.ts";
import { parsePictures, type LabelledPicture } from "./questionpictures.ts";
import { changing, nextOfSeries, parseStays, replacedBy, takePlace } from "./questionstays.ts";
import { bareChoices, keptOf, named, namedChoices, namesAtStart, parseAlone, parseLink, withKept, workBefore, type QuestionLink } from "./questioncards.ts";
import { choiceRefusal, forPerson, rolesToAnswer, valuesFor, withChoiceRoles } from "./choiceroles.ts";
import { MAX_PICK_CHOICES, checkPick, checkPickChoice, joined, parsePick, parseUnavailable, pickedChoices, questionOf, setAside, storedPick, storedPicks, type Pick as QuestionPick } from "./questionpick.ts";

export const MAX_COMMENT = 4000;
export const MIN_CHOICES = 2;
export const MAX_CHOICES = 6;
export const MAX_CHOICE_LABEL = 80;
/** A question card (the Question cards part of the header): a question's title, a choice's description and a recommendation's reason. */
export const MAX_QUESTION_TITLE = 120;
export const MAX_CHOICE_DESCRIPTION = 400;
export const MAX_REASON = 200;
/** A choice's `decided`: the decision, one sentence that stands alone. */
export const MAX_DECIDED = 300;
/** A question's `details`, folded away under its card: for the team, never what a person needs to answer. */
export const MAX_QUESTION_DETAILS = 1000;
/** The value an answer in the person's own words is kept with: no choice may use it. */
export const OWN = "own";
const CHOICE_VALUE = /^[a-z0-9][a-z0-9-]{0,39}$/;

export interface Choice extends ChoiceInput {
  value: string;
  label: string;
  /** The choice waits for the person's next comment, such as what to change (taskanswered.ts). Absent otherwise. */
  note?: true;
  /** The choice is answered with files the person uploads, as designfiles.ts takes them. Never with note. */
  file?: true;
  /** What the choice leads to, in plain words. Absent when the agent gave none. */
  description?: string;
  /** The agent recommends this choice, at most one in a question, with its one-line reason. */
  recommended?: true;
  reason?: string;
  /** The decision as one sentence that stands alone, said once this choice is taken. Absent when the agent gave none. */
  decided?: string;
  /** Taking this choice ends the question's series (questionseries.ts). */
  ends?: true;
  /** A lesser choice, such as "Only on this screen": its button is smaller (questionbuttons.tsx). */
  small?: true;
  /** The small menu it's in, by name, and whether it's the one in use now (questionmenus.ts). */
  menu?: string;
  now?: true;
  /** Why it can't be picked, on a question with a pick or in a menu (questionpick.ts, questionmenus.ts). */
  unavailable?: string;
  /** Only people in one of these work roles get this button (choiceroles.ts). For services: a person's copy never carries it. */
  workRoles?: string[];
}
/** Who wrote a comment: `name` is the display name; `handle` is how people mention them, a person's username or an agent's handle ("" if unknown). */
type Author = { type: "user" | "agent"; id: string; name: string; handle: string };

export interface TaskComment {
  id: string;
  taskId: string;
  author: Author;
  body: string;
  /** The agent each @mention named when it was posted, by the handle as typed (agentkeys.ts). Absent with no mention. */
  mentioned?: Record<string, string>;
  createdAt: number;
  deleted: boolean;
  /** A question's choices; null on any other comment, and on a deleted question. */
  choices: Choice[] | null;
  /** On an answer: the question's id, and the value chosen. */
  answerTo: string | null;
  choice: string | null;
  /** On a question: its answer once there is one, else null. Always null on other comments. `text`: an answer in the person's own words (choice "own"). */
  answer: { by: Author; choice: string; choices?: string[]; given?: Given; groups?: GroupAnswers; said?: string; at: number; text?: string; files?: AnswerFile[]; trains?: boolean; decided?: string } | null;
  /** On a question: its short title, when the agent gave one. */
  title?: string;
  /** On a question: people may answer in their own words. */
  ownAnswer?: true;
  /** On a question: what its team reads, folded away under the card's "Details". */
  details?: string;
  /** On a question for some work roles (workroles.ts): the roles that may answer it. Absent otherwise. */
  workRoles?: string[];
  /** On a question, while the training choice is on (trainingchoice.ts): the checkbox's label. */
  training?: { label: string };
  /** On a question: its place in a series asked one at a time, and the picture it's about (questionseries.ts). */
  series?: Series;
  picture?: Picture;
  /** On a question answered from a dropdown (questionpick.ts): its answer then carries `choices`. */
  pick?: QuestionPick;
  /** On a question its agent closed because nobody answered in time (questionclosed.ts): `answer` stays null. */
  closed?: Closed;
  /** On a question with a time limit: what its agent takes and when, or that somebody has begun to answer (questiontakes.ts). */
  takes?: Takes;
  /** On a question: a button that opens what it's about, and whether the task is only this question, when the agent said (questioncards.ts). */
  link?: QuestionLink;
  alone?: boolean;
  /** On a question whose card stays while its change is made; the one it took the place of; and a line above its buttons (questionstays.ts). */
  stays?: true;
  /** On a question nobody has to answer (questionstays.ts). */
  optional?: true;
  /** It shows as an ordinary message of its agent (questionmessage.ts). */
  asMessage?: true;
  replaces?: string;
  notice?: string;
  /** On a question with several on one card, and the button of their window (questiongroups.ts): its answer then carries `groups`, and `said`, the answer in one line. */
  groups?: QuestionGroup[];
  groupsButton?: string;
  /** Its window's picture follows each click (groupspreview.ts). */
  groupsPreview?: true;
  /** On a question: several pictures (questionpictures.ts). */
  pictures?: LabelledPicture[];
  /** On a question: the pages it's about, and whether they can be changed on the card (pagelist.ts). */
  pages?: ListedPage[];
  pagesEdit?: true;
  /** On a question: the thing it's about, in a few words (aboutline.ts). */
  about?: string;
  /** On a question: what its agent decided by itself (decidedlist.ts). An answer about one line has `decided`, its id, and `text`. */
  decided?: DecidedLine[];
}

const ready = new WeakSet<object>();
/** The task_comments table with every column of questions and answers. Exported for questionsinchat.ts, which can be the first to read it. */
export function table(db: DB): void {
  if (ready.has(db)) return;
  sharedTaskComments(db); // the table itself (sharedtables.ts)
  // questions and answers: added in place to a table made before them
  const cols = (db.prepare("SELECT name FROM pragma_table_info('task_comments')").all() as any[]).map((c) => c.name);
  for (const col of ["choices", "answer_to", "choice", "work_roles", "title", "own_answer", "answer_files", "details", "training", "trains", "mentions", "series", "picture", "pick", "picks", "given", "closed", "group_answers", "takes", "decided_line"]) if (!cols.includes(col)) db.exec(`ALTER TABLE task_comments ADD COLUMN ${col} TEXT`);
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS task_comments_answer ON task_comments(answer_to) WHERE answer_to IS NOT NULL");
  ready.add(db);
}

/** A request about comments that can't be done: the status to answer with, and why. */
export class CommentRefusal extends Error {
  readonly status: 400 | 403 | 404 | 409;
  /** Fields beside `error` in the reply, for a program to read. */
  readonly more: Record<string, unknown>;
  constructor(status: 400 | 403 | 404 | 409, message: string, more: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.more = more;
  }
}

/** A comment's body from a request: trimmed, 1 to MAX_COMMENT characters. Throws a 400. */
export function parseCommentBody(raw: unknown): string {
  if (typeof raw !== "string") throw new CommentRefusal(400, "body is missing: the comment's text, as a string");
  const body = raw.trim();
  if (!body) throw new CommentRefusal(400, "the comment is empty");
  if (body.length > MAX_COMMENT) throw new CommentRefusal(400, `the comment is ${body.length} characters, over ${MAX_COMMENT}`);
  return body;
}

/**
 * A question's choices from a request: 2 to 6 of { value, label }. A value is 1 to 40 of a-z, 0-9 and
 * "-", starting with a letter or digit, and unique in the question; a label is 1 to 80 characters after
 * trimming. `note: true` marks a choice that waits for the person's next comment; `note` absent or
 * false, an ordinary one. With `pick`, 1 to MAX_PICK_CHOICES of what questionpick.ts takes. Throws a 400
 * that says what's wrong.
 */
export function parseChoices(raw: unknown, pick?: QuestionPick, one = false): Choice[] {
  const menus = !pick && asksMenus(raw);
  const [min, max] = pick || menus ? [1, MAX_PICK_CHOICES] : [one ? 1 : MIN_CHOICES, MAX_CHOICES];
  if (!Array.isArray(raw)) throw new CommentRefusal(400, "choices must be a list of { value, label }");
  if (raw.length < min || raw.length > max) throw new CommentRefusal(400, `a question has ${min} to ${max} choices, not ${raw.length}`);
  const out: Choice[] = [];
  raw.forEach((c: any, i) => {
    const n = i + 1;
    if (!c || typeof c !== "object") throw new CommentRefusal(400, `choice ${n} must be an object with a value and a label`);
    if (pick) checkPickChoice(c, n);
    if (typeof c.value !== "string" || !CHOICE_VALUE.test(c.value)) throw new CommentRefusal(400, `choice ${n}'s value must be 1 to 40 of a-z, 0-9 and "-", starting with a letter or digit`);
    if (out.some((x) => x.value === c.value)) throw new CommentRefusal(400, `choice ${n}'s value, ${c.value}, is used twice`);
    const label = typeof c.label === "string" ? c.label.trim() : "";
    if (!label) throw new CommentRefusal(400, `choice ${n}'s label is empty`);
    if (label.length > MAX_CHOICE_LABEL) throw new CommentRefusal(400, `choice ${n}'s label is ${label.length} characters, over ${MAX_CHOICE_LABEL}`);
    if (c.note !== undefined && typeof c.note !== "boolean") throw new CommentRefusal(400, `choice ${n}'s note must be true or false`);
    if (c.file !== undefined && typeof c.file !== "boolean") throw new CommentRefusal(400, `choice ${n}'s file must be true or false`);
    if (c.file === true && c.note === true) throw new CommentRefusal(400, `choice ${n} takes files or waits for a note, not both`);
    if (c.value === OWN) throw new CommentRefusal(400, `choice ${n}'s value, ${OWN}, is kept for an answer in the person's own words`);
    if (c.description !== undefined && typeof c.description !== "string") throw new CommentRefusal(400, `choice ${n}'s description must be text`);
    const description = typeof c.description === "string" ? c.description.trim() : "";
    if (description.length > MAX_CHOICE_DESCRIPTION) throw new CommentRefusal(400, `choice ${n}'s description is ${description.length} characters, over ${MAX_CHOICE_DESCRIPTION}`);
    if (c.recommended !== undefined && typeof c.recommended !== "boolean") throw new CommentRefusal(400, `choice ${n}'s recommended must be true or false`);
    const reason = typeof c.reason === "string" ? c.reason.replace(/\s+/g, " ").trim() : c.reason;
    if (c.recommended === true) {
      if (out.some((x) => x.recommended)) throw new CommentRefusal(400, "at most one choice is recommended");
      if (typeof reason !== "string" || !reason) throw new CommentRefusal(400, `choice ${n} is recommended: give its reason, one line`);
      if (reason.length > MAX_REASON) throw new CommentRefusal(400, `choice ${n}'s reason is ${reason.length} characters, over ${MAX_REASON}`);
    } else if (c.reason !== undefined) throw new CommentRefusal(400, `choice ${n} has a reason but isn't recommended`);
    if (c.decided !== undefined && c.decided !== null && typeof c.decided !== "string") throw new CommentRefusal(400, `choice ${n}'s decided must be text`);
    const decided = typeof c.decided === "string" ? c.decided.replace(/\s+/g, " ").trim() : "";
    if (decided.length > MAX_DECIDED) throw new CommentRefusal(400, `choice ${n}'s decided is ${decided.length} characters, over ${MAX_DECIDED}`);
    if (c.ends !== undefined && typeof c.ends !== "boolean") throw new CommentRefusal(400, `choice ${n}'s ends must be true or false`);
    if (c.small !== undefined && typeof c.small !== "boolean") throw new CommentRefusal(400, `choice ${n}'s small must be true or false`);
    const unavailable = pick ? parseUnavailable(c.unavailable, n) : undefined;
    const inMenu = menus ? parseMenu(c, n) : {};
    const asks = parseChoiceInput(c, n, menus);
    out.push({ value: c.value, label, ...(unavailable ? { unavailable } : {}), ...(c.note === true ? { note: true as const } : {}), ...(c.file === true ? { file: true as const } : {}), ...(description ? { description } : {}), ...(c.recommended === true ? { recommended: true as const, reason } : {}), ...(decided ? { decided } : {}), ...(c.ends === true ? { ends: true as const } : {}), ...(c.small === true ? { small: true as const } : {}), ...inMenu, ...asks });
  });
  if (pick) checkPick(pick, out);
  if (menus) checkMenus(out);
  return out;
}

/** A question's details from a request: undefined, or text of 1 to MAX_QUESTION_DETAILS characters, its lines kept. Throws a 400. */
export function parseQuestionDetails(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") throw new CommentRefusal(400, "details must be text");
  const t = raw.replace(/\r\n?/g, "\n").trim();
  if (!t) return undefined;
  if (t.length > MAX_QUESTION_DETAILS) throw new CommentRefusal(400, `a question's details are ${t.length} characters, over ${MAX_QUESTION_DETAILS}`);
  return t;
}

/** A question's title from a request: undefined, or one line of 1 to MAX_QUESTION_TITLE characters. Throws a 400. */
export function parseQuestionTitle(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") throw new CommentRefusal(400, "title must be text");
  const t = raw.trim();
  if (!t || /[\r\n]/.test(t)) throw new CommentRefusal(400, "a question's title is one line, not empty");
  if (t.length > MAX_QUESTION_TITLE) throw new CommentRefusal(400, `a question's title is ${t.length} characters, over ${MAX_QUESTION_TITLE}`);
  return t;
}

export function storedChoices(raw: unknown): Choice[] | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

function authorName(db: DB, type: string, aid: string): string {
  const r = (type === "agent" ? db.prepare("SELECT name FROM agents WHERE id = ?") : db.prepare("SELECT name FROM users WHERE id = ?")).get(aid) as any;
  return typeof r?.name === "string" ? r.name : "";
}

/** A person's username, or an agent's handle: "" when there's none. */
function authorHandle(db: DB, type: string, aid: string): string {
  if (type === "agent") {
    const r = db.prepare("SELECT handle FROM agents WHERE id = ?").get(aid) as any;
    return typeof r?.handle === "string" ? r.handle : "";
  }
  return personHandle(db, aid) ?? "";
}

/** The person's words about one line of its card's list (decidedlist.ts). */
const wordsOnLine = (row: any) => {
  const d = storedDecided(row.decided_line);
  return d ? { decided: d.id, text: d.text, said: row.body as string } : {};
};
const authorOf = (db: DB, type: string, aid: string): Author => ({ type: type as Author["type"], id: aid, name: authorName(db, type, aid), handle: authorHandle(db, type, aid) });

/**
 * A comment row as JSON. `answerRow` is a question's answer row, if it has one (deleted or not). `asked`:
 * the question in the words it was asked in, for services; else with the names as they are now
 * (questioncards.ts).
 */
function toJson(db: DB, r: any, answerRow?: any, asked = false): TaskComment {
  const deleted = r.deleted_at !== null && r.deleted_at !== undefined;
  const stored = deleted ? null : storedChoices(r.choices);
  const kept = keptOf(stored);
  const now = asked ? {} : kept;
  const choices = namedChoices(bareChoices(stored), now);
  const handles = deleted ? [] : mentions(r.body);
  return {
    id: r.id,
    taskId: r.task_id,
    author: authorOf(db, r.author_type, r.author_id),
    body: deleted ? "" : named(r.body, now),
    ...(handles.length ? { mentioned: mentionedInComment(db, r.mentions, handles, r.created_at) } : {}),
    createdAt: r.created_at,
    deleted,
    choices,
    answerTo: questionOf(r.answer_to),
    choice: r.choice ?? null,
    answer: choices && answerRow ? { by: authorOf(db, answerRow.author_type, answerRow.author_id), choice: answerRow.choice, ...(answerRow.picks ? { choices: storedPicks(answerRow.picks) } : {}), ...(answerRow.given ? { given: storedGiven(answerRow.given) } : {}), ...(answerRow.group_answers ? { groups: storedGroupAnswers(answerRow.group_answers), ...(answerRow.deleted_at === null ? { said: answerRow.body } : {}) } : {}), at: answerRow.created_at, ...(answerRow.choice === OWN && answerRow.deleted_at === null ? { text: answerRow.body } : {}), ...wordsOnLine(answerRow), ...(answerRow.answer_files ? { files: answerFilesJson(db, answerRow.answer_files) } : {}), ...trainsField(answerRow.trains) } : null,
    ...(choices ? questionRolesField(db, r.work_roles) : {}),
    ...(choices && r.title ? { title: named(r.title, now) } : {}),
    ...(choices && r.own_answer ? { ownAnswer: true as const } : {}),
    ...(choices && r.details ? { details: named(r.details, now) } : {}),
    ...(choices ? trainingField(r.training) : {}),
    ...(choices ? seriesFields(r) : {}),
    ...(choices && r.pick ? { pick: storedPick(r.pick) } : {}),
    ...(choices ? closedField(r.closed) : {}),
    ...(choices ? takesField(r.takes) : {}),
    ...(kept.link ? { link: kept.link } : {}),
    ...(kept.alone === undefined ? {} : { alone: kept.alone }),
    ...(kept.stays ? { stays: kept.stays } : {}),
    ...(kept.optional ? { optional: kept.optional } : {}),
    ...(kept.asMessage ? { asMessage: true } : {}),
    ...(kept.replaces ? { replaces: kept.replaces } : {}),
    ...(kept.notice ? { notice: named(kept.notice, now) } : {}),
    ...(kept.groups ? { groups: kept.groups } : {}),
    ...(kept.groupsButton ? { groupsButton: kept.groupsButton } : {}),
    ...(kept.groupsPreview ? { groupsPreview: true } : {}),
    ...(kept.pictures ? { pictures: kept.pictures } : {}),
    ...(kept.pages ? { pages: kept.pages } : {}),
    ...(kept.pagesEdit ? { pagesEdit: true } : {}),
    ...(kept.about ? { about: named(kept.about, now) } : {}),
    ...decidedField(db, r.task_id, kept.decided),
  };
}

const answerRowOf = (db: DB, questionId: string) => db.prepare("SELECT * FROM task_comments WHERE answer_to = ?").get(questionId) as any;

/** One comment as JSON, with its answer if it's a question. */
function commentById(db: DB, commentId: string, asked = false): TaskComment {
  const r = db.prepare("SELECT * FROM task_comments WHERE id = ?").get(commentId) as any;
  return toJson(db, r, r.choices ? answerRowOf(db, r.id) : undefined, asked);
}

/** A comment as its service gets it: a question in the words it was asked in (questioncards.ts). */
export const asAsked = <C extends { id: string; choices?: unknown }>(db: DB, c: C): C => (c?.choices ? (commentById(db, c.id, true) as unknown as C) : c);

/** A task's comments, oldest first, deleted ones included (with no body); a question with its answer. */
export function commentsOf(db: DB, taskId: string, asked = false): TaskComment[] {
  table(db);
  const rows = db.prepare("SELECT * FROM task_comments WHERE task_id = ? ORDER BY created_at, rowid").all(taskId) as any[];
  const answers = new Map(rows.filter((r) => r.answer_to).map((r) => [r.answer_to, r]));
  return rows.map((r) => toJson(db, r, answers.get(r.id), asked));
}

/** A question somebody has to answer: not `optional` (questionstays.ts), and not one opened again after its agent took a choice (questiontakes.ts). */
const MUST = "json_extract(q.choices, '$[0].card.optional') IS NULL AND json_extract(q.takes, '$.reopened') IS NULL";
/** How many of those ask for an approval, with a choice whose value is "approve" that everyone who may answer has (choiceroles.ts): the task JSON's openApprovals. */
export function openApprovalsOf(db: DB, taskId: string): number {
  table(db);
  return (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM task_comments q WHERE q.task_id = ? AND q.choices IS NOT NULL AND q.deleted_at IS NULL AND q.closed IS NULL AND ${MUST} AND NOT EXISTS (SELECT 1 FROM task_comments a WHERE a.answer_to = q.id) AND EXISTS (SELECT 1 FROM json_each(q.choices) c WHERE json_extract(c.value, '$.value') = 'approve' AND json_extract(c.value, '$.workRoles') IS NULL)`,
      )
      .get(taskId) as any
  ).n;
}

/** How many of a task's questions wait for an answer, not deleted and not closed (questionclosed.ts): the task JSON's openQuestions. */
export function openQuestionsOf(db: DB, taskId: string): number {
  table(db);
  return (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM task_comments q WHERE q.task_id = ? AND q.choices IS NOT NULL AND q.deleted_at IS NULL AND q.closed IS NULL AND ${MUST} AND NOT EXISTS (SELECT 1 FROM task_comments a WHERE a.answer_to = q.id)`,
      )
      .get(taskId) as any
  ).n;
}

/**
 * The question that waits on a task, the oldest first, for the task JSON's openQuestion: its id, its
 * title when it has one, when it was asked, and the roles that may answer it as people see them (workroles.ts shownRoles:
 * none means anyone who sees the task). Null when none waits.
 */
export function openQuestionOf(db: DB, taskId: string): { id: string; title?: string; at: number; roles: string[] } | null {
  table(db);
  const q = db
    .prepare(`SELECT id, title, created_at, work_roles, own_answer, choices FROM task_comments q WHERE q.task_id = ? AND q.choices IS NOT NULL AND q.deleted_at IS NULL AND q.closed IS NULL AND ${MUST} AND NOT EXISTS (SELECT 1 FROM task_comments a WHERE a.answer_to = q.id) ORDER BY q.created_at, q.rowid LIMIT 1`)
    .get(taskId) as any;
  if (!q) return null;
  return { id: q.id, ...(q.title ? { title: named(q.title, keptOf(storedChoices(q.choices))) } : {}), at: q.created_at, roles: shownRoles(workRolesOf(db), rolesToAnswer(db, q.work_roles, storedChoices(q.choices) ?? [], !!q.own_answer)) };
}

/** The answer to the task's latest question, by a person: who, the value chosen, when (taskfinished.ts). Null while that question has none, whatever an earlier one has. */
export function lastAnswerOf(db: DB, taskId: string): { userId: string; choice: string; label?: string; at: number } | null {
  table(db);
  const a = db
    .prepare(
      "SELECT a.author_id, a.choice, a.created_at, (SELECT b.choices FROM task_comments b WHERE b.id = a.answer_to) AS asked FROM task_comments a WHERE a.author_type = 'user' AND a.answer_to = " +
        "(SELECT q.id FROM task_comments q WHERE q.task_id = ? AND q.choices IS NOT NULL AND q.deleted_at IS NULL ORDER BY q.created_at DESC, q.rowid DESC LIMIT 1)",
    )
    .get(taskId) as any;
  if (!a) return null;
  const asked = storedChoices(a.asked);
  const label = namedChoices(asked, keptOf(asked))?.find((c) => c.value === a.choice)?.label;
  return { userId: a.author_id, choice: a.choice ?? "", ...(label ? { label } : {}), at: a.created_at };
}

/** How many of a task's comments aren't deleted: the task JSON's commentCount. Questions and their answers aren't comments to people, so they don't count. */
export function commentCountOf(db: DB, taskId: string): number {
  table(db);
  return (db.prepare("SELECT COUNT(*) AS n FROM task_comments WHERE task_id = ? AND deleted_at IS NULL AND choices IS NULL AND answer_to IS NULL").get(taskId) as any).n;
}

/** Sends task_comment for each comment, in order, then task; returns the first comment. */
export function announce(app: App, taskId: string, ...commentIds: string[]): TaskComment {
  const task = app.svc.task(taskId);
  const comments = commentIds.map((cid) => commentById(app.db, cid));
  for (const comment of comments) app.svc.bus.emitEvent({ type: "task_comment", chatId: task.chatId, taskId, comment });
  app.svc.bus.emitEvent({ type: "task", chatId: task.chatId, task });
  return comments[0];
}

/**
 * Adds a comment to a task, as a person or an agent; with choices, a question, and with work roles, a
 * question only they may answer (workroles.ts). The caller has checked who may. Sends the task_comment
 * and task events, and nothing else: no message, no delivery.
 */
export function addComment(app: App, taskId: string, author: { type: "user" | "agent"; id: string }, raw: unknown, at = now(), rawChoices?: unknown, rawWorkRoles?: unknown, card: { title?: unknown; groups?: unknown; groupsButton?: unknown; groupsPreview?: unknown; asMessage?: unknown; pictures?: unknown; pages?: unknown; pagesEdit?: unknown; decided?: unknown; about?: unknown; ownAnswer?: unknown; details?: unknown; training?: unknown; series?: unknown; picture?: unknown; pick?: unknown; link?: unknown; alone?: unknown; stays?: unknown; replaces?: unknown; notice?: unknown; optional?: unknown; takes?: unknown; took?: unknown; /** the chat has the words already */ told?: boolean } = {}): TaskComment {
  table(app.db);
  const body = parseCommentBody(raw);
  const pick = parsePick(card.pick, rawChoices !== undefined);
  if (pick && card.ownAnswer === true) throw new CommentRefusal(400, "a question with a pick takes one of its choices only, no ownAnswer");
  const grouped = parseGroups(card, rawChoices !== undefined);
  if (pick && grouped.groups) throw new CommentRefusal(400, "a question has groups or a pick, not both");
  const shown = parseAsMessage(card);
  const listed = parsePages(card, rawChoices !== undefined);
  const parsed = rawChoices === undefined ? null : parseChoices(rawChoices, pick, !!grouped.groups || !!shown.asMessage);
  if (parsed && shown.asMessage) checkMessageChoices(parsed);
  if (parsed) checkGroups(grouped, parsed, card.ownAnswer === true);
  const roles = asComment(() => parseQuestionRoles(app.db, rawWorkRoles, !!parsed));
  const choices = parsed && asComment(() => withChoiceRoles(app.db, rawChoices, parsed, roles, !pick));
  // a question card's title, and whether people may answer in their own words: questions only
  const decidedHere = parseDecided(card.decided, parsed, { asMessage: !!shown.asMessage, groups: !!grouped.groups, pick: !!pick });
  const title = parseQuestionTitle(card.title);
  if (card.ownAnswer !== undefined && card.ownAnswer !== null && typeof card.ownAnswer !== "boolean") throw new CommentRefusal(400, "ownAnswer must be true or false");
  const details = parseQuestionDetails(card.details);
  if (!choices && (title !== undefined || card.ownAnswer === true || details !== undefined)) throw new CommentRefusal(400, "title, ownAnswer and details are for a question, with choices");
  const training = parseTraining(card.training, !!choices);
  const link = parseLink(card.link, !!choices);
  const alone = parseAlone(card.alone, !!choices);
  const task = app.svc.task(taskId);
  if (!task) throw new CommentRefusal(404, "no such task");
  const stays = parseStays(app.db, taskId, author.id, card, !!choices);
  const series = parseSeries(card.series, !!choices);
  const picture = parsePicture(app.db, taskId, card.picture, !!choices);
  const pictures = parsePictures(app.db, taskId, card.pictures, !!choices, !!picture);
  oneAtATime(app.db, taskId, series);
  const work = choices ? workBefore(app.db, task) : undefined;
  const names = choices ? namesAtStart(app.db, task.planId, { title, body, details }, choices) : undefined;
  const takes = parseTakes(card.takes, choices, !!pick?.many, at);
  const taken = tookAtOnce(app.db, taskId, card.took, card.takes, choices, !!pick?.many, at);
  if (taken && series) throw new CommentRefusal(400, "a question taken at once stands alone, in no series");
  const cid = id("tcm_");
  const insert = () => void app.db
    .prepare("INSERT INTO task_comments(id, task_id, author_type, author_id, body, created_at, choices, work_roles, title, own_answer, details, training, mentions, series, picture, pick, takes, closed) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(cid, taskId, author.type, author.id, body, at, choices ? JSON.stringify(withKept(choices, { link, alone, work, names, ...stays, ...shown, ...grouped, ...listed, ...decidedHere, ...parseAbout(card.about, !!choices), pictures })) : null, roles, title ?? null, card.ownAnswer === true ? "1" : null, details ?? null, training ?? null, commentMentions(app.db, mentions(body)), series ? JSON.stringify(series) : null, picture ? JSON.stringify(picture) : null, pick ? JSON.stringify(pick) : null, takes, taken);
  if (stays.replaces) inItsPlace(app.db, stays.replaces, { id: cid, agentId: author.id, choices: choices!, roles, optional: !!stays.optional }, at, insert);
  else insert();
  // a question: the task waits on a person, at Needs you (taskwaiting.ts)
  // its plan card hears of the question too: a task that is only a question isn't drawn as a list
  if (choices && (stays.optional || taken || !holdForQuestion(app, taskId)) && task.planId) app.svc.refreshPlanCard(task.planId);
  if (choices) takePlace(app, task, cid, stays.replaces, at, stays.unchanged);
  if (series) nextOfSeries(app, task, cid, series.id);
  // the comment a note choice waited for: the task goes on (taskanswered.ts)
  const noteFor = author.type === "user" && !choices ? waitedNote(app.db, taskId, cid) : undefined;
  if (noteFor) {
    moveOnAnswer(app, taskId, noteFor, at);
    const asked = (app.db.prepare("SELECT answer_to FROM task_comments WHERE id = ?").get(noteFor) as any)?.answer_to;
    if (!card.told && asked && questionInChat(app, task.chatId, taskId, asked)) bringQuestion(app, task.chatId, taskId, asked), sayAnswer(app, task.chatId, author.id, body, { taskId, commentId: asked });
  }
  return announce(app, taskId, cid);
}

/**
 * Answers a question on a task, as a person: once. The answer is a comment from the person, its body
 * the choice's label. The caller has checked the person sees the task. Sends task_comment for the
 * answer and for the question, then task. When no other question waits, a task at Needs you goes to
 * Working at once (taskanswered.ts), unless the choice waits for a note. No agent wakes. A question with
 * a pick takes `rawChoices`. A choice that waits for a note may bring it along, `rawNote`: it goes on the
 * task as the person's comment right after the answer, as if they had written it there. A question
 * marked `again` takes a new answer after the first (questionpick.ts). A choice with a list or a field
 * takes `rawValue` (choiceinputs.ts).
 */
export function answerQuestion(app: App, taskId: string, questionId: string, userId: string, rawChoice: unknown, at = now(), rawText?: unknown, rawFiles?: unknown, rawTrains?: unknown, rawChoices?: unknown, rawNote?: unknown, rawValue?: unknown, rawGroups?: unknown, rawDecided?: unknown): TaskComment {
  table(app.db);
  const db = app.db;
  const q = db.prepare("SELECT * FROM task_comments WHERE id = ? AND task_id = ?").get(questionId, taskId) as any;
  if (!q) throw new CommentRefusal(404, "no such comment");
  // a delete clears a question's choices, so this comes first
  if (q.deleted_at !== null) throw new CommentRefusal(400, "That comment was deleted");
  const choices = storedChoices(q.choices);
  if (!choices) throw new CommentRefusal(400, "That comment isn't a question");
  // its agent went on without an answer (questionclosed.ts), or asked anew (questionreplaced.ts)
  if (q.closed) throw new CommentRefusal(409, closedField(q.closed).closed?.by ? REPLACED_TEXT : CLOSED_TEXT);
  const pick = storedPick(q.pick);
  const prior = answerRowOf(db, questionId);
  if (prior && !pick?.again) throw new CommentRefusal(409, `This question was answered already by ${authorName(db, prior.author_type, prior.author_id) || "someone"}`);
  // work roles: a person with none answers nothing, and a question for some takes only them (workroles.ts)
  const refused = answerRefusal(db, q.work_roles, userId);
  if (refused) throw new CommentRefusal(403, refused);
  // from a dropdown: a list of values, and only there (questionpick.ts)
  if (!pick && rawChoices !== undefined) throw new CommentRefusal(400, "This question takes one choice: answer with choice");
  if (pick && (rawChoice !== undefined || rawText !== undefined)) throw new CommentRefusal(400, "This question is answered with choices, a list of its values");
  const all = pick ? pickedChoices(rawChoices, pick, choices) : undefined;
  // an answer in the person's own words, where the question takes one: kept with the value "own", its text the body
  const own = !pick && rawChoice === undefined && rawText !== undefined;
  if (own && !q.own_answer) throw new CommentRefusal(400, "This question takes one of its choices only");
  const text = own ? parseCommentBody(rawText) : "";
  // several questions answered at once, by their one button or in their window (questiongroups.ts)
  const { groups, groupsButton, decided, about: thing } = keptOf(choices);
  // words about one line of what its agent decided (decidedlist.ts)
  const about = decidedAnswer(decided, { decided: rawDecided, choice: rawChoice, text: rawText });
  if (about && [rawChoices, rawNote, rawValue, rawGroups, rawFiles].some((v) => v !== undefined)) throw new CommentRefusal(400, "Words about a line go with choice, text and decided only");
  const fromGroups = !!groups && !own && (!groupsButton || rawChoice === GROUPS);
  if (!fromGroups && rawGroups !== undefined) throw new CommentRefusal(400, "That choice takes no groups");
  const picked = about ? { value: String(rawChoice), label: about.said } : fromGroups && groupsButton ? { value: GROUPS, label: groupsButton } : own ? { value: OWN, label: text } : all ? { value: all[0].value, label: joined(all.map((c) => c.label)) } : menuAnswer(choices.find((c) => c.value === rawChoice));
  if (!picked) throw new CommentRefusal(400, `choice must be one of: ${valuesFor(db, choices, userId).join(", ")}`);
  // what the choice asks for on the card, checked against the question's own list (choiceinputs.ts)
  const taken = own || all || about ? undefined : choices.find((c) => c.value === rawChoice);
  // a button for some work roles takes only them, whatever the page showed (choiceroles.ts)
  // words about a line of the list go with "change", so its roles count for them too
  const pressed = taken ?? (about ? choices.find((c) => c.value === "change") : undefined);
  const notYours = pressed ? choiceRefusal(db, pressed, userId) : "";
  if (notYours) throw new CommentRefusal(403, notYours);
  const given = givenWith(taken, rawValue);
  const grouped = fromGroups ? groupAnswers(db, taskId, userId, groups, rawGroups) : undefined;
  if (grouped && groupsButton && !changesSomething(groups!, grouped)) throw new CommentRefusal(400, "Nothing is changed yet");
  const label = given ? saidLine(taken!.said!, given) : grouped ? groupsSaid(groups!, grouped, !!groupsButton) || picked.label : picked.label;
  // the note the choice waits for, from the same field: checked before anything is stored
  if (rawNote !== undefined && !("note" in picked && picked.note)) throw new CommentRefusal(400, "That choice doesn't take a note");
  const note = rawNote === undefined ? undefined : parseCommentBody(rawNote);
  // a file choice: the person's uploads on this task (designfiles.ts)
  const isFile = "file" in picked && picked.file === true;
  if (!isFile && rawFiles !== undefined) throw new CommentRefusal(400, "That choice doesn't take files");
  const files = isFile ? answerFileIds(db, taskId, userId, rawFiles) : Object.values(grouped ?? {}).flatMap((g) => g.files ?? []);
  if (files && !Array.isArray(files)) throw new CommentRefusal(400, files.refusal);
  // whether the answer trains the agent, where the question asks (trainingchoice.ts)
  const trains = parseTrains(rawTrains, q.training);
  const picks = all ? JSON.stringify(all.map((c) => c.value)) : null;
  if (prior && prior.picks === picks) throw new CommentRefusal(409, "That's the answer already");
  const cid = id("tcm_");
  const store = () => {
    // the unique index on answer_to stands behind the check above
    db.prepare("INSERT INTO task_comments(id, task_id, author_type, author_id, body, created_at, answer_to, choice, answer_files, trains, mentions, picks, given, group_answers, decided_line) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
      cid,
      taskId,
      "user",
      userId,
      label,
      at,
      questionId,
      picked.value,
      Array.isArray(files) && files.length ? JSON.stringify(files) : null,
      trains,
      commentMentions(db, mentions(label)),
      picks,
      given ? JSON.stringify(given) : null,
      grouped ? JSON.stringify(grouped) : null,
      about ? JSON.stringify({ id: about.id, text: about.text }) : null,
    );
  };
  if (!prior) store();
  else {
    // the new answer in the place of the earlier one (questionpick.ts): both changes or neither
    db.exec("BEGIN IMMEDIATE");
    try {
      setAside(db, questionId, prior.id);
      store();
      answerChanged(db, taskId, prior.id, cid);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  // the answer as the person's own message in the chat, where the question is (answerbubble.ts)
  if (questionInChat(app, app.svc.task(taskId).chatId, taskId, questionId)) {
    const names = !grouped && files.length ? (files as string[]).map((f) => (db.prepare("SELECT name FROM files WHERE id = ?").get(f) as any)?.name).filter(Boolean).join(", ") : "";
    const said = given ? `${taken!.label}: ${given.label}` : names ? `${label}: ${names}` : grouped && groupsButton ? groupsSaid(groups!, grouped, true, "\n") || label : label; // each change on its own line
    bringQuestion(app, app.svc.task(taskId).chatId, taskId, questionId);
    sayAnswer(app, app.svc.task(taskId).chatId, userId, about?.text ?? note ?? said, {
      taskId,
      commentId: questionId,
      // words of their own say what they were for
      ...(own || about || note !== undefined ? { asked: aboutLine({ title: q.title, body: q.body, about: thing }, { own, line: about ? decided!.find((l) => l.id === about.id)!.label : undefined }) } : {}),
    });
  }
  // its card stays while the change is made (questionstays.ts)
  changing(app, app.svc.task(taskId).chatId, questionId, q.choices, "ends" in picked && picked.ends ? { value: picked.value, ends: true } : { value: picked.value }, at);
  // nothing else waits on the task: it leaves Needs you at once, unless the choice waits for a note (taskanswered.ts) or the next question of its series comes (questionseries.ts)
  // a changed answer moves nothing: the task didn't wait for it
  if (!prior && !("note" in picked && picked.note) && !moreToCome(q.series, picked) && openQuestionsOf(db, taskId) === 0) moveOnAnswer(app, taskId, cid, at);
  // the note goes out before the answer, so no page asks for it in between; it still stands after the answer
  if (note !== undefined) addComment(app, taskId, { type: "user", id: userId }, note, at + 1, undefined, undefined, { told: true });
  return announce(app, taskId, cid, questionId);
}

/**
 * Another line in the place of an answered card's first one, once the agent has done what it says
 * (choiceinputs.ts). The caller has checked that the question's agent is the service's. Sends
 * task_comment for the question alone, then task: nobody answered anything.
 */
function sayLater(app: App, taskId: string, questionId: string, raw: unknown): TaskComment {
  const db = app.db;
  const later = parseSaidLater(raw);
  const q = db.prepare("SELECT choices FROM task_comments WHERE id = ?").get(questionId) as any;
  const a = answerRowOf(db, questionId);
  const given = storedGiven(a?.given);
  const choices = storedChoices(q?.choices);
  const c = choices?.find((x) => x.value === a?.choice);
  if (!a || !given || !c?.said) throw new CommentRefusal(409, "This question has no answer from a list or a field");
  if (c.said === later.said && c.why === later.why) return commentById(db, questionId);
  c.said = later.said;
  if (later.why) c.why = later.why;
  else delete c.why;
  const line = saidLine(later.said, given);
  // the question's line and the answer's own are one: both or neither
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE task_comments SET choices = ? WHERE id = ?").run(JSON.stringify(choices), questionId);
    db.prepare("UPDATE task_comments SET body = ?, mentions = ? WHERE id = ?").run(line, commentMentions(db, mentions(line)), a.id);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return announce(app, taskId, questionId);
}

/**
 * The answer a person's comment (`commentId`) is the note for, or undefined: the task's latest question
 * is answered with a note choice, no question waits, and this is the first comment a person wrote after
 * that answer.
 */
function waitedNote(db: DB, taskId: string, commentId: string): string | undefined {
  if (openQuestionsOf(db, taskId) > 0) return undefined;
  const q = db.prepare("SELECT id, choices FROM task_comments WHERE task_id = ? AND choices IS NOT NULL AND deleted_at IS NULL ORDER BY rowid DESC LIMIT 1").get(taskId) as any;
  const a = q ? answerRowOf(db, q.id) : undefined;
  if (!a || !storedChoices(q.choices)?.find((c) => c.value === a.choice)?.note) return undefined;
  const c = db.prepare("SELECT rowid AS r FROM task_comments WHERE id = ?").get(commentId) as any;
  const between = db
    .prepare("SELECT 1 FROM task_comments WHERE task_id = ? AND author_type = 'user' AND answer_to IS NULL AND choices IS NULL AND rowid > (SELECT rowid FROM task_comments WHERE id = ?) AND rowid < ? LIMIT 1")
    .get(taskId, a.id, c.r);
  return between ? undefined : a.id;
}

/**
 * Deletes a comment on a task: the author or an admin. The body is cleared in the table. A comment
 * already deleted stays as it is, with no event. The caller has checked the person sees the task.
 */
export function deleteComment(app: App, taskId: string, commentId: string, by: { id: string; admin: boolean }, at = now()): void {
  table(app.db);
  const r = app.db.prepare("SELECT * FROM task_comments WHERE id = ? AND task_id = ?").get(commentId, taskId) as any;
  if (!r) throw new CommentRefusal(404, "no such comment");
  if (!(r.author_type === "user" && r.author_id === by.id) && !by.admin) throw new CommentRefusal(403, "Only the comment's author or an admin can delete it");
  if (r.deleted_at !== null) return;
  // a question's choices go with its body; an answer keeps answer_to and choice, so its question stays answered
  app.db.prepare("UPDATE task_comments SET body = '', choices = NULL, mentions = NULL, given = NULL, group_answers = NULL, decided_line = NULL, deleted_at = ?, deleted_by = ? WHERE id = ?").run(at, by.id, commentId);
  announce(app, taskId, commentId);
}

/** A work roles refusal as a comment refusal, so the routes answer it the same way. */
function asComment<T>(f: () => T): T {
  try {
    return f();
  } catch (e) {
    if (e instanceof WorkRolesRefusal) throw new CommentRefusal(e.status, e.message);
    throw e;
  }
}

const answer = async (c: any, f: () => unknown) => {
  try {
    return await f();
  } catch (e) {
    if (e instanceof CommentRefusal) return c.json({ error: e.message, ...e.more }, e.status);
    throw e;
  }
};
const jsonBody = async (c: any): Promise<any> => {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
};
const bodyOf = (b: any) => (b && typeof b === "object" ? b.body : undefined);
const fieldOf = (b: any, k: string) => (b && typeof b === "object" ? b[k] : undefined);

/**
 * GET and POST /api/tasks/:id/comments, DELETE /api/tasks/:id/comments/:cid and POST
 * /api/tasks/:id/comments/:cid/answer { choice }, behind the session check. Seeing a task is GET
 * /api/tasks's rule: its chat is one of chatsForUser (open chats the person is in, and agents-only
 * chats), and neither the task nor its chat is archived.
 */
export function registerTaskComments(api: Hono<any>, app: App, can: { isAdmin: (u: any) => boolean }): void {
  const { db, svc } = app;
  const visibleTask = (u: { id: string }, tid: string) => {
    const t = svc.task(tid);
    if (!t || t.archivedAt || !svc.chatsForUser(u.id).some((x: any) => x.id === t.chatId)) throw new CommentRefusal(404, "no such task");
    return t;
  };
  api.get("/api/tasks/:id/comments", (c) =>
    answer(c, () => {
      const t = visibleTask(c.get("user"), c.req.param("id"));
      const uid = c.get("user").id;
      return c.json({ comments: commentsOf(db, t.id).map((x) => forPerson(db, x, uid)) });
    }),
  );
  api.post("/api/tasks/:id/comments", async (c) => {
    const b = await jsonBody(c);
    return answer(c, () => {
      const u = c.get("user");
      const t = visibleTask(u, c.req.param("id"));
      return c.json({ comment: addComment(app, t.id, { type: "user", id: u.id }, bodyOf(b)) }, 201);
    });
  });
  api.delete("/api/tasks/:id/comments/:cid", (c) =>
    answer(c, () => {
      const u = c.get("user");
      const t = visibleTask(u, c.req.param("id"));
      deleteComment(app, t.id, c.req.param("cid"), { id: u.id, admin: can.isAdmin(u) });
      return c.body(null, 204);
    }),
  );
  // the picture of what is ticked in a question's window (groupspreview.ts)
  api.post("/api/tasks/:id/comments/:cid/preview", async (c) => {
    const b = await jsonBody(c);
    try {
      const u = c.get("user");
      return previewResponse(await askPreview(app, visibleTask(u, c.req.param("id")).id, c.req.param("cid"), u.id, fieldOf(b, "groups")));
    } catch (e) {
      return answer(c, () => {
        throw e;
      });
    }
  });
  // its list of pages, changed right on the card (pagelist.ts)
  api.post("/api/tasks/:id/comments/:cid/pages", async (c) => {
    const b = await jsonBody(c);
    try {
      const u = c.get("user"), t = visibleTask(u, c.req.param("id")), cid = c.req.param("cid");
      if ((await changePages(app, t.id, cid, u.id, b)) === "late") return c.json({ error: LATE }, 504);
      return c.json({ comment: commentById(db, cid) });
    } catch (e) {
      return answer(c, () => {
        throw e;
      });
    }
  });
  // a question with a time limit: somebody begins to answer it, or wants what was taken changed (questiontakes.ts)
  for (const [path, act] of [["begin", beginAnswer], ["change", changeTaken]] as const)
    api.post(`/api/tasks/:id/comments/:cid/${path}`, async (c) => {
      const b = await c.req.json().catch(() => undefined);
      return answer(c, () => {
        const u = c.get("user");
        const t = visibleTask(u, c.req.param("id"));
        return c.json({ comment: forPerson(db, act(app, t.id, c.req.param("cid"), u.id, b), u.id) });
      });
    });
  api.post("/api/tasks/:id/comments/:cid/answer", async (c) => {
    const b = await jsonBody(c);
    return answer(c, () => {
      const u = c.get("user");
      const t = visibleTask(u, c.req.param("id"));
      return c.json({ comment: answerQuestion(app, t.id, c.req.param("cid"), u.id, fieldOf(b, "choice"), now(), fieldOf(b, "text"), fieldOf(b, "files"), fieldOf(b, "trains"), fieldOf(b, "choices"), fieldOf(b, "note"), fieldOf(b, "value"), fieldOf(b, "groups"), fieldOf(b, "decided")) }, 201);
    });
  });
}

/**
 * GET and POST /api/service/tasks/:id/comments, for a task in a chat the service drives (chatIds: the
 * chats its agents are in, drivenagents.ts). An archived task is 404, as for people. A comment from a
 * service is the driven agent's the task belongs to: the agent it's assigned to, or else the one that
 * created it. A task that is no driven agent's is 403. With `choices`, the comment is a question.
 * A person's comment or answer carries their verified domain and work roles, for services only
 * (verifieddomain.ts, workroles.ts). A question may take workRoles beside its choices.
 */
export function registerServiceTaskComments(api: Hono<any>, app: App, chatIds: (serviceId: string) => Set<string>): void {
  const { db, svc } = app;
  const seen = (x: TaskComment) => rolesForService(db, forService(db, x));
  const me = (c: any) => c.get("service") as ServiceAccount;
  const serviceTask = (s: ServiceAccount, tid: string) => {
    const t = svc.task(tid);
    if (!t || t.archivedAt || !chatIds(s.id).has(t.chatId)) throw new CommentRefusal(404, "no such task");
    return t;
  };
  api.get("/api/service/tasks/:id/comments", (c) =>
    answer(c, () => {
      const t = serviceTask(me(c), c.req.param("id"));
      return c.json({ comments: commentsOf(db, t.id, true).map(seen) });
    }),
  );
  api.post("/api/service/tasks/:id/comments", async (c) => {
    const b = await jsonBody(c);
    return answer(c, () => {
      const s = me(c);
      const t = serviceTask(s, c.req.param("id"));
      const driven = drivenAgents(db, s.id);
      const a = (t.assigneeType === "agent" && driven.find((x) => x.id === t.assigneeId)) || driven.find((x) => x.id === t.createdBy);
      if (!a) throw new CommentRefusal(403, `${s.name} may comment only on the tasks of the agents it drives`);
      const choices = fieldOf(b, "choices");
      const card = { title: fieldOf(b, "title"), ownAnswer: fieldOf(b, "ownAnswer"), details: fieldOf(b, "details"), training: fieldOf(b, "training"), series: fieldOf(b, "series"), picture: fieldOf(b, "picture"), pick: fieldOf(b, "pick"), link: fieldOf(b, "link"), alone: fieldOf(b, "alone"), stays: fieldOf(b, "stays"), replaces: fieldOf(b, "replaces"), notice: fieldOf(b, "notice"), optional: fieldOf(b, "optional"), asMessage: fieldOf(b, "asMessage"), takes: fieldOf(b, "takes"), took: fieldOf(b, "took"), groups: fieldOf(b, "groups"), groupsButton: fieldOf(b, "groupsButton"), groupsPreview: fieldOf(b, "groupsPreview"), pictures: fieldOf(b, "pictures"), pages: fieldOf(b, "pages"), pagesEdit: fieldOf(b, "pagesEdit"), decided: fieldOf(b, "decided"), about: fieldOf(b, "about"), unchanged: fieldOf(b, "unchanged") };
      // asked again after a restart: the question that's there (questionstays.ts)
      const there = replacedBy(db, t.id, card.replaces);
      if (there) return c.json({ comment: seen(asAsked(db, commentById(db, there))) });
      return c.json({ comment: seen(asAsked(db, addComment(app, t.id, { type: "agent", id: a.id }, bodyOf(b), now(), choices === undefined || choices === null ? undefined : choices, fieldOf(b, "workRoles"), card))) }, 201);
    });
  });
  // an answered card's line, once what it says is done, or isn't (choiceinputs.ts)
  api.patch("/api/service/tasks/:id/comments/:cid", async (c) => {
    const b = await jsonBody(c);
    return answer(c, () => {
      const s = me(c);
      const t = serviceTask(s, c.req.param("id"));
      table(db);
      const q = db.prepare("SELECT id, author_type, author_id FROM task_comments WHERE id = ? AND task_id = ? AND deleted_at IS NULL").get(c.req.param("cid"), t.id) as any;
      if (!q) throw new CommentRefusal(404, "no such comment");
      if (q.author_type !== "agent" || !drivenAgents(db, s.id).some((x) => x.id === q.author_id)) throw new CommentRefusal(403, `${s.name} may change the line only on a question its own agents asked`);
      return c.json({ comment: seen(asAsked(db, sayLater(app, t.id, q.id, b))) });
    });
  });
  // its own question, which nobody answered in time (questionclosed.ts)
  api.post("/api/service/tasks/:id/comments/:cid/close", async (c) => {
    const b = await jsonBody(c);
    return answer(c, () => {
      const s = me(c);
      const t = serviceTask(s, c.req.param("id"));
      const driven = new Set(drivenAgents(db, s.id).map((a) => a.id));
      return c.json({ comment: seen(closeQuestion(app, t.id, c.req.param("cid"), (id) => driven.has(id), { choice: fieldOf(b, "choice"), leftOpen: fieldOf(b, "leftOpen"), took: fieldOf(b, "took") })) });
    });
  });
}

// ---------------------------------------------------------------- agents' tools

/**
 * The task_comments and task_comment tools, core tools (gateway.ts addCoreTool): for a task in a chat
 * the calling agent is in, not archived. Anything else is a plain error. A comment the agent posts is
 * its own, with the people's limits, and wakes no one.
 */
export function taskCommentTools(app: App): ToolDef[] {
  const { db, svc } = app;
  const agentTask = (raw: unknown, ctx: CallContext) => {
    const tid = String(raw ?? "");
    const t = tid ? svc.task(tid) : undefined;
    if (!t || t.archivedAt || !svc.isMember(t.chatId, "agent", ctx.agent.id)) throw new Error(`there is no task ${tid || "(no id given)"} in a chat you are in`);
    return t;
  };
  // people appear to agents as @username, as in chat_history
  const who = (au: Author) => {
    if (au.type === "agent") return svc.agent(au.id)?.name ?? (au.name || "an agent");
    const h = personHandle(db, au.id);
    return h ? `@${h}` : au.name || "someone";
  };
  // a question shows its choices, and its answer once there is one, as one sentence that stands alone
  // (answersentence.ts), naming the person by their name; an answer, the value chosen
  const text = (c: TaskComment) => {
    if (c.deleted) return "(comment deleted)";
    if (c.choices) {
      const asked = `${c.body} [question: choices ${c.choices.map((x) => `${x.value} (${choiceText(x)}${x.now ? ", in use now" : ""}${x.unavailable ? `, can't be picked: ${x.unavailable}` : ""})`).join(", ")}]`;
      if (c.closed?.by) return `${asked} ${replacedWords(c.closed.by)}`;
      if (c.closed) return `${asked} (closed: nobody answered in time${c.closed.choice ? `, and ${c.closed.choice} was taken` : ""})`;
      if (!c.answer) return `${asked} (not answered yet)`;
      return `${asked} Answered: ${answeredLine(c, personName(c.answer.by), new Date(c.answer.at).toISOString())}`;
    }
    return c.answerTo ? `${c.body} [answer: ${c.choice}]` : c.body;
  };
  return [
    {
      name: "task_comments",
      category: "core",
      description: "Read a task's comments, oldest first: notes people and agents left on the task, and any question with its choices and the answer a person picked. For a task in a chat you are in.",
      inputSchema: { type: "object", properties: { task_id: { type: "string", description: "the task's id, such as t_…" } }, required: ["task_id"] },
      run: async (a: any, ctx: CallContext) => {
        const t = agentTask(a.task_id, ctx);
        const list = commentsOf(db, t.id);
        const lines = list.map((c) => `[${new Date(c.createdAt).toISOString()}] ${who(c.author)}: ${text(c)}${mentionsNow(db, c.mentioned)}`);
        return `Comments on "${t.title}" (${t.id}), oldest first:\n${lines.join("\n") || "(no comments)"}`;
      },
    },
    {
      name: "task_comment",
      category: "core",
      description: `Leave a comment on a task, as you: plain text, 1 to ${MAX_COMMENT} characters. It shows on the task, not in the chat, and wakes no one. For a task in a chat you are in.`,
      inputSchema: {
        type: "object",
        properties: { task_id: { type: "string", description: "the task's id, such as t_…" }, body: { type: "string", description: "the comment" } },
        required: ["task_id", "body"],
      },
      run: async (a: any, ctx: CallContext) => {
        const t = agentTask(a.task_id, ctx);
        const c = addComment(app, t.id, { type: "agent", id: ctx.agent.id }, a.body);
        return `Comment ${c.id} added to "${t.title}".`;
      },
    },
  ];
}
