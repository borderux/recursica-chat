// SPDX-License-Identifier: AGPL-3.0-only
// The list of pages a question is about (taskcomments.ts; web/src/ui/pagelist.tsx), and changing it right on the card.
//
// - `pages: [{ id, name, level, dialog?, mark?, note?, can? }]`, a service's to give with a question: 1 to MAX_PAGES, in the order to
//   show. `level` 1 to 3: a page stands below the one it opens from, so the first is 1, and none is more than one deeper
//   than the one before it. `mark`: "new" or "removed", what a change did. The web app makes the numbers and the count.
//   `note`: a few words beside the name. `can`: which of "remove", "dialog" and "page" can be done with it; a removed one
//   can always be put back.
// - `pagesEdit: true` beside it: a person who may answer can change the list on the card. POST
//   /api/tasks/:id/comments/:cid/pages with one of { do: "remove" | "back" | "dialog" | "page", page } and
//   { do: "add", name, from? }: 200 { comment } with the new list, 409 with the service's sentence, and with `confirm`, its
//   button's words, when it asks first (the same again with sure: true then does it), or 504 when nothing
//   came within WAIT_MS. It's no answer: the question stays open, and its task stays as it is.
// - The service of the question's agent gets { type: "pages_change", changeId, chatId, taskId, commentId, by, change } on
//   its socket, and answers POST /api/service/page-changes/:changeId { pages, picture? }, { refused }
//   or { confirm, button }. `picture`, { file, alt } on the same task, takes the place of the card's own. The changes of one
//   question go one after another. An answer that comes too late still counts for LATE_MS, unless a newer change came.
// - Storage: with what a question keeps (questioncards.ts Kept). GET /api/service/features: pageList, pageListEdit.
import type { Hono } from "hono";
import type { App } from "./app.ts";
import { id } from "./crypto.ts";
import { keptOf, withKept } from "./questioncards.ts";
import { answerable } from "./questiontakes.ts";
import { driverOf } from "./serviceaccounts.ts";
import { CommentRefusal, announce, storedChoices } from "./taskcomments.ts";
import { parsePicture, type Picture } from "./questionseries.ts";

export const MAX_PAGES = 60;
export const MAX_PAGE_NAME = 80;
export const MAX_REFUSED = 300;
export const MAX_BUTTON = 40;
const CAN = ["remove", "dialog", "page"] as const;
export const WAIT_MS = 5000;
export const LATE_MS = 60_000;

export interface ListedPage {
  id: string;
  name: string;
  level: 1 | 2 | 3;
  dialog?: true;
  mark?: "new" | "removed";
  note?: string;
  can?: (typeof CAN)[number][];
}
export type PageChange = ({ do: "remove" | "back" | "dialog" | "page"; page: string } | { do: "add"; name: string; from?: string }) & { sure?: true };

const refuse = (why: string): never => {
  throw new CommentRefusal(400, why);
};
const given = (v: unknown) => v !== undefined && v !== null && v !== false;

function oneLine(v: unknown, what: string, most = MAX_PAGE_NAME): string {
  const line = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  if (!line || line.length > most) refuse(`${what} must be one line of 1 to ${most} characters`);
  return line;
}

/** A list from a request, checked. Throws a 400. */
export function pagesFrom(raw: unknown): ListedPage[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_PAGES) refuse(`pages must be a list of 1 to ${MAX_PAGES}`);
  const ids = new Set<string>();
  let before = 0;
  return (raw as unknown[]).map((x, i) => {
    const at = `page ${i + 1}`;
    if (typeof x !== "object" || x === null || Array.isArray(x)) refuse(`${at} must be { id, name, level, dialog?, mark?, note?, can? }`);
    const p = x as Record<string, unknown>;
    const other = Object.keys(p).find((k) => !["id", "name", "level", "dialog", "mark", "note", "can"].includes(k));
    if (other) refuse(`${at} has ${other}: it takes id, name, level, dialog, mark, note and can only`);
    if (typeof p.id !== "string" || !/^[\w.:-]{1,60}$/.test(p.id)) refuse(`${at}: id must be 1 to 60 letters, digits, dots, colons, dashes or underscores`);
    if (ids.has(p.id as string)) refuse(`${at}: id stands there twice`);
    ids.add(p.id as string);
    const level = p.level as number;
    if (![1, 2, 3].includes(level)) refuse(`${at}: level must be 1, 2 or 3`);
    if (level > before + 1) refuse(`${at}: level ${level} needs a page of level ${level - 1} above it`);
    before = level;
    if (given(p.dialog) && p.dialog !== true) refuse(`${at}: dialog must be true or false`);
    if (given(p.mark) && p.mark !== "new" && p.mark !== "removed") refuse(`${at}: mark must be new or removed`);
    if (given(p.can) && (!Array.isArray(p.can) || p.can.some((c) => !CAN.includes(c)))) refuse(`${at}: can is a list of ${CAN.join(", ")}`);
    return { id: p.id as string, name: oneLine(p.name, `${at}: name`), level: level as 1 | 2 | 3, ...(p.dialog ? { dialog: true as const } : {}), ...(p.mark ? { mark: p.mark as "new" | "removed" } : {}), ...(given(p.note) ? { note: oneLine(p.note, `${at}: note`) } : {}), ...(given(p.can) ? { can: CAN.filter((c) => (p.can as string[]).includes(c)) } : {}) };
  });
}

/** A question's list and whether it can be changed, from a request. Throws a 400. */
export function parsePages(card: { pages?: unknown; pagesEdit?: unknown; asMessage?: unknown }, isQuestion: boolean): { pages?: ListedPage[]; pagesEdit?: true } {
  const edit = given(card.pagesEdit);
  if (edit && card.pagesEdit !== true) refuse("pagesEdit must be true or false");
  if (!given(card.pages)) return edit ? refuse("pagesEdit is for a question with pages") : {};
  if (!isQuestion) refuse("pages is for a question, with choices");
  if (edit && given(card.asMessage)) refuse("pagesEdit is for a question that waits for an answer, not for asMessage");
  return { pages: pagesFrom(card.pages), ...(edit ? { pagesEdit: true } : {}) };
}

function changeFrom(raw: unknown, pages: readonly ListedPage[]): PageChange {
  const b = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const there = (v: unknown, what: string): ListedPage => pages.find((p) => p.id === v) ?? refuse(`${what} must be a page of the list`);
  const sure = b.sure === true ? { sure: true as const } : {};
  if (b.do === "add") {
    const from = given(b.from) ? there(b.from, "from") : undefined;
    if (from && (from.dialog || from.mark === "removed" || from.level === 3)) refuse("nothing can open from this page");
    return { do: "add", name: oneLine(b.name, "name"), ...(from ? { from: from.id } : {}), ...sure };
  }
  if (b.do !== "remove" && b.do !== "back" && b.do !== "dialog" && b.do !== "page") return refuse("do must be remove, back, dialog, page or add");
  const page = there(b.page, "page"), gone = page.mark === "removed";
  if (b.do === "back" ? !gone : gone || !page.can?.includes(b.do)) throw new CommentRefusal(409, "That can't be done with this page now");
  return { do: b.do, page: page.id, ...sure };
}

type Reply = { pages: ListedPage[] } | { refused: string } | { confirm: string; button: string } | "late";
interface Asked {
  taskId: string;
  questionId: string;
  service: string;
  done: (r: Reply) => void;
}
interface Now {
  /** The changes a service was asked for, by id. */
  asked: Map<string, Asked>;
  /** Each question's last change: the next one waits for it. */
  last: Map<string, Promise<unknown>>;
}
const state = new WeakMap<App, Now>();
const nowOf = (app: App): Now => state.get(app) ?? state.set(app, { asked: new Map(), last: new Map() }).get(app)!;

/** The question as a person may change it now. Throws the refusals of an answer. */
function openList(app: App, taskId: string, questionId: string, userId: string) {
  const q = answerable(app.db, taskId, questionId, userId);
  const { pages, pagesEdit } = keptOf(storedChoices(q.choices));
  if (!pages || !pagesEdit) throw new CommentRefusal(400, "This question has no list of pages to change");
  if (!isOpen(app, questionId)) throw new CommentRefusal(409, "This question is answered or closed");
  return { pages, author: q.author_id as string };
}
const isOpen = (app: App, questionId: string): boolean =>
  !!app.db.prepare("SELECT 1 FROM task_comments q WHERE q.id = ? AND q.deleted_at IS NULL AND q.closed IS NULL AND NOT EXISTS (SELECT 1 FROM task_comments a WHERE a.answer_to = q.id AND a.deleted_at IS NULL)").get(questionId);

function store(app: App, taskId: string, questionId: string, pages: ListedPage[], picture?: Picture): void {
  const choices = storedChoices((app.db.prepare("SELECT choices FROM task_comments WHERE id = ?").get(questionId) as { choices: string }).choices)!;
  app.db.prepare("UPDATE task_comments SET choices = ? WHERE id = ?").run(JSON.stringify(withKept(choices, { ...keptOf(choices), pages })), questionId);
  if (picture) app.db.prepare("UPDATE task_comments SET picture = ? WHERE id = ?").run(JSON.stringify(picture), questionId);
  announce(app, taskId, questionId);
}

/** Asks the question's agent for a change of its list, which is stored as it comes. Throws a CommentRefusal when it isn't made. */
export async function changePages(app: App, taskId: string, questionId: string, userId: string, raw: unknown, wait = WAIT_MS): Promise<"made" | "late"> {
  openList(app, taskId, questionId, userId);
  const { asked, last } = nowOf(app);
  const mine = (last.get(questionId) ?? Promise.resolve()).then(() => {
    // the list may be another one by now
    const { pages, author } = openList(app, taskId, questionId, userId);
    const change = changeFrom(raw, pages);
    const service = driverOf(app.db, author);
    for (const [k, a] of asked) if (a.questionId === questionId) asked.delete(k);
    if (!service) return "late" as const;
    const changeId = id("pgc_");
    return new Promise<Reply>((ok) => {
      const timer = setTimeout(() => {
        ok("late");
        setTimeout(() => asked.delete(changeId), LATE_MS).unref?.();
      }, wait);
      timer.unref?.();
      asked.set(changeId, { taskId, questionId, service, done: (r) => (clearTimeout(timer), asked.delete(changeId), ok(r)) });
      app.driven.pagesAsked(service, { changeId, chatId: app.svc.task(taskId).chatId, taskId, commentId: questionId, by: userId, change });
    });
  });
  const settled = mine.catch(() => {});
  last.set(questionId, settled);
  void settled.then(() => last.get(questionId) === settled && last.delete(questionId));
  const r = await mine;
  if (r === "late") return r;
  if ("refused" in r) throw new CommentRefusal(409, r.refused);
  if ("confirm" in r) throw new CommentRefusal(409, r.confirm, { confirm: r.button });
  return "made";
}
export const LATE = "That took too long. Please look at the list and try again.";

/** The service's route. Called from drivenagents.ts. */
export function registerServicePageChanges(api: Hono<any>, app: App): void {
  api.post("/api/service/page-changes/:changeId", async (c: any) => {
    const a = nowOf(app).asked.get(c.req.param("changeId")!);
    if (!a || a.service !== c.get("service").id) return c.json({ error: "nobody waits for this change" }, 404);
    const b = ((await c.req.json().catch(() => undefined)) ?? {}) as Record<string, unknown>;
    try {
      if (given(b.refused)) {
        a.done({ refused: oneLine(b.refused, "refused", MAX_REFUSED) });
        return c.json({ ok: true });
      }
      if (given(b.confirm)) {
        a.done({ confirm: oneLine(b.confirm, "confirm", MAX_REFUSED), button: oneLine(b.button, "button", MAX_BUTTON) });
        return c.json({ ok: true });
      }
      const pages = pagesFrom(b.pages), picture = parsePicture(app.db, a.taskId, b.picture, true);
      if (!isOpen(app, a.questionId)) {
        a.done({ refused: "This question is answered or closed" });
        return c.json({ error: "this question is answered or closed" }, 409);
      }
      store(app, a.taskId, a.questionId, pages, picture);
      a.done({ pages });
      return c.json({ ok: true });
    } catch (e) {
      if (e instanceof CommentRefusal) return c.json({ error: e.message }, e.status);
      throw e;
    }
  });
}
