// SPDX-License-Identifier: AGPL-3.0-only
// The picture in a question's window follows each click, before anything is sent (questiongroups.ts;
// web/src/ui/questiongroups.tsx).
//
// - `groupsPreview: true`, a service's to give beside `groupsButton`: its agent draws what is ticked, as the window opens
//   and after each click. The question's own `picture` shows there only when nothing comes.
// - POST /api/tasks/:id/comments/:cid/preview { groups }, as in an answer, by a person who may answer: 200 with the
//   picture (PNG or JPEG), or 204 when the same person asked again meanwhile, for only their last click counts, or 504
//   when nothing came within WAIT_MS. Nothing is stored, and it's no answer: the question and its task stay as they are.
// - The service of the question's agent gets { type: "groups_preview", previewId, chatId, taskId, commentId, groups } on
//   its socket, and sends the picture as the body of POST /api/service/previews/:previewId, at most MAX_BYTES: 200, or
//   404 once nobody waits for it.
// - GET /api/service/features says groupsPreview: true.
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { App } from "./app.ts";
import { id } from "./crypto.ts";
import { keptOf } from "./questioncards.ts";
import { groupAnswers } from "./questiongroups.ts";
import { answerable } from "./questiontakes.ts";
import { driverOf } from "./serviceaccounts.ts";
import { CommentRefusal, storedChoices } from "./taskcomments.ts";

export const WAIT_MS = 5000;
export const MAX_BYTES = 2 * 1024 * 1024;

type Drawn = Buffer | "newer" | "late";
interface Waiting {
  who: string;
  service: string;
  done: (d: Drawn) => void;
}
const waiting = new WeakMap<App, Map<string, Waiting>>();
const waitingOf = (app: App) => waiting.get(app) ?? waiting.set(app, new Map()).get(app)!;

/** Asks the question's agent for the picture of these groups. Throws the refusals of an answer. */
export function askPreview(app: App, taskId: string, questionId: string, userId: string, rawGroups: unknown, wait = WAIT_MS): Promise<Drawn> {
  const q = answerable(app.db, taskId, questionId, userId);
  const { groups, groupsPreview } = keptOf(storedChoices(q.choices));
  if (!groups || !groupsPreview) throw new CommentRefusal(400, "This question has no picture that follows");
  if (q.closed || app.db.prepare("SELECT 1 FROM task_comments WHERE answer_to = ? AND deleted_at IS NULL").get(questionId)) throw new CommentRefusal(409, "This question is answered or closed");
  const answer = groupAnswers(app.db, taskId, userId, groups, rawGroups);
  const service = driverOf(app.db, q.author_id);
  if (!service) return Promise.resolve("late");
  const all = waitingOf(app), who = `${userId} ${questionId}`, previewId = id("prv_");
  for (const w of [...all.values()]) if (w.who === who) w.done("newer");
  return new Promise((ok) => {
    const timer = setTimeout(() => done("late"), wait);
    timer.unref?.();
    const done = (d: Drawn) => {
      clearTimeout(timer);
      all.delete(previewId);
      ok(d);
    };
    all.set(previewId, { who, service, done });
    app.driven.previewAsked(service, { previewId, chatId: app.svc.task(taskId).chatId, taskId, commentId: questionId, groups: answer });
  });
}

/** What kind of picture these bytes are, or undefined for anything else. */
export const pictureType = (b: Buffer): string | undefined =>
  b.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ? "image/png" : b.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex")) ? "image/jpeg" : undefined;

/** The person's answer to a request: the picture, or that there is none. */
export function previewResponse(d: Drawn): Response {
  if (d === "newer") return new Response(null, { status: 204 });
  if (d === "late") return Response.json({ error: "The picture didn't come in time" }, { status: 504 });
  return new Response(new Uint8Array(d), { headers: { "content-type": pictureType(d)!, "x-content-type-options": "nosniff", "cache-control": "no-store" } });
}

/** The service's route. Called from drivenagents.ts. */
export function registerServicePreviews(api: Hono<any>, app: App): void {
  api.post("/api/service/previews/:previewId", bodyLimit({ maxSize: MAX_BYTES, onError: (c) => c.json({ error: `a preview is at most ${MAX_BYTES / 1024 / 1024} MB` }, 413) }), async (c: any) => {
    const w = waitingOf(app).get(c.req.param("previewId")!);
    if (!w || w.service !== c.get("service").id) return c.json({ error: "nobody waits for this picture" }, 404);
    const bytes = Buffer.from(await c.req.arrayBuffer());
    if (!pictureType(bytes)) return c.json({ error: "the body is a PNG or JPEG" }, 400);
    w.done(bytes);
    return c.json({ ok: true });
  });
}
