// SPDX-License-Identifier: AGPL-3.0-only
// Questions asked one at a time, and the picture a question is about. Both are a service's to give with
// a question (taskcomments.ts, POST /api/service/tasks/:id/comments), and neither changes a question
// without them.
//
// - `series: { id, at, of }`: the question is number `at` of `of` in a run the agent asks one by one on
//   the task. A person sees "2 of 5", and the next question in the place of the one they answered, on
//   the card and in the chat (web/src/questionseries.ts). One waits at a time: a question whose series has one waiting
//   is refused (409). An answer that leaves more to come keeps the task at Needs you, so its box stays,
//   unless the choice taken is marked `ends: true`, such as "Decide the rest for me".
// - A question after the first of its series gets no message of its own in the chat when one carries an
//   earlier question of it (questionsinchat.ts): that message shows the series' latest question.
// - `picture: { file, alt, spot }`: a PNG or JPEG on the same task (taskimages.ts), what it shows in
//   words, and the spot the question is about: { x, y, w, h }, each a part of the picture from 0 to 1.
//   The web app draws the mark over the picture, so the file stays as it was. `spot` may be left out: the
//   question is about the whole picture, and nothing is marked (questionMenus in the features says so).
// - Storage: two more nullable columns of task_comments, series and picture, each JSON.
// - GET /api/service/features carries questionSeries and questionPictures, always true, so a service
//   sends them only to a server that shows them.
import type { DB } from "./db.ts";
import { CommentRefusal } from "./taskcomments.ts";

export const MAX_SERIES = 50;
export const MAX_ALT = 300;

export interface Series {
  id: string;
  at: number;
  of: number;
}
export interface Picture {
  file: string;
  alt: string;
  spot?: { x: number; y: number; w: number; h: number };
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const refuse = (why: string): never => {
  throw new CommentRefusal(400, why);
};

/** A question's series from a request, checked: undefined when there's none. Throws a 400. */
export function parseSeries(raw: unknown, isQuestion: boolean): Series | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isQuestion) refuse("series is for a question, with choices");
  if (typeof raw !== "object" || Array.isArray(raw)) refuse("series must be { id, at, of }");
  const { id, at, of, ...rest } = raw as Record<string, unknown>;
  if (Object.keys(rest).length) refuse("series takes id, at and of only");
  if (typeof id !== "string" || !ID.test(id)) refuse('series.id must be 1 to 64 of letters, digits, "_" and "-"');
  if (!Number.isInteger(at) || !Number.isInteger(of) || (at as number) < 1 || (of as number) < (at as number) || (of as number) > MAX_SERIES) refuse(`series.at and series.of must be whole numbers, 1 to ${MAX_SERIES}, at no more than of`);
  return { id: id as string, at: at as number, of: of as number };
}

/** A question's picture from a request, checked against the task's files: undefined when there's none. Throws a 400. */
export function parsePicture(db: DB, taskId: string, raw: unknown, isQuestion: boolean): Picture | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isQuestion) refuse("picture is for a question, with choices");
  if (typeof raw !== "object" || Array.isArray(raw)) refuse("picture must be { file, alt, spot }");
  const { file, alt, spot, ...rest } = raw as Record<string, any>;
  if (Object.keys(rest).length) refuse("picture takes file, alt and spot only");
  if (typeof file !== "string" || !file) refuse("picture.file must be a file's id");
  const said = typeof alt === "string" ? alt.replace(/\s+/g, " ").trim() : "";
  if (!said || said.length > MAX_ALT) refuse(`picture.alt says what the picture shows, in 1 to ${MAX_ALT} characters`);
  const part = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
  const whole = spot === undefined || spot === null;
  if (!whole && (typeof spot !== "object" || ![spot.x, spot.y, spot.w, spot.h].every(part) || !spot.w || !spot.h || spot.x + spot.w > 1.001 || spot.y + spot.h > 1.001)) refuse("picture.spot must be { x, y, w, h }, each a part of the picture from 0 to 1, inside it");
  const f = db.prepare("SELECT name FROM files WHERE id = ? AND task_id = ?").get(file, taskId) as { name: string } | undefined;
  if (!f || !/\.(png|jpe?g)$/i.test(f.name)) refuse("picture.file isn't a PNG or JPEG on this task");
  return { file, alt: said, ...(whole ? {} : { spot: { x: spot.x, y: spot.y, w: spot.w, h: spot.h } }) };
}

/** Refuses (409) a question whose series has one waiting on the task: a person is asked one at a time. */
export function oneAtATime(db: DB, taskId: string, s: Series | undefined): void {
  if (!s) return;
  const open = db
    .prepare("SELECT 1 FROM task_comments q WHERE q.task_id = ? AND q.choices IS NOT NULL AND q.deleted_at IS NULL AND q.closed IS NULL AND json_extract(q.series, '$.id') = ? AND NOT EXISTS (SELECT 1 FROM task_comments a WHERE a.answer_to = q.id)")
    .get(taskId, s.id);
  if (open) throw new CommentRefusal(409, "a question of this series waits for its answer: ask the next one after it");
}

/** Whether an answer leaves more of the question's series to come: not its last, and no choice that ends it. */
export const moreToCome = (stored: unknown, picked: { ends?: true }): boolean => {
  const s = parsed<Series>(stored);
  return !!s && s.at < s.of && !picked.ends;
};

function parsed<T>(stored: unknown): T | undefined {
  if (typeof stored !== "string" || !stored) return undefined;
  try {
    return JSON.parse(stored) as T;
  } catch {
    return undefined;
  }
}

/** The question's `series` and `picture` fields. */
export function seriesFields(r: { series?: unknown; picture?: unknown }): { series?: Series; picture?: Picture } {
  const series = parsed<Series>(r.series);
  const picture = parsed<Picture>(r.picture);
  return { ...(series ? { series } : {}), ...(picture ? { picture } : {}) };
}
