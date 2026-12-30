// SPDX-License-Identifier: AGPL-3.0-only
// Several pictures on one question's card, such as each page of a plan (taskcomments.ts; web/src/ui/questionpictures.tsx).
// `pictures`, a service's to give with a question: 1 to MAX_PICTURES of { file, label }. `file` is a PNG or JPEG on
// the task, `label` its name, one line. Not together with `picture` (questionseries.ts). Where a choice asks for a
// change, the web app offers it under each picture. GET /api/service/features: questionGallery, always true.
import type { DB } from "./db.ts";
import { CommentRefusal } from "./taskcomments.ts";
import { parsePicture } from "./questionseries.ts";

export const MAX_PICTURES = 12;
export interface LabelledPicture {
  file: string;
  label: string;
}

/** A question's pictures from a request, checked against the task's files: undefined when there are none. Throws a 400. */
export function parsePictures(db: DB, taskId: string, raw: unknown, isQuestion: boolean, single: boolean): LabelledPicture[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  const refuse = (why: string): never => {
    throw new CommentRefusal(400, why);
  };
  if (single) refuse("a question has picture or pictures, not both");
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_PICTURES) refuse(`pictures must be a list of 1 to ${MAX_PICTURES}`);
  const out = (raw as any[]).map((p, i) => {
    if (typeof p !== "object" || p === null || Object.keys(p).some((k) => k !== "file" && k !== "label")) refuse(`picture ${i + 1} must be { file, label }`);
    const one = parsePicture(db, taskId, { file: p.file, alt: p.label }, isQuestion)!;
    return { file: one.file, label: one.alt };
  });
  if (new Set(out.map((p) => p.file)).size !== out.length) refuse("the same picture is there twice");
  return out;
}
