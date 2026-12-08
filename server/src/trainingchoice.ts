// SPDX-License-Identifier: AGPL-3.0-only
// The training choice: a person chooses whether their answer to an agent's question may train the
// agent. On or off for the whole server: CIRCLECHAT_TRAINING_CHOICE.
//
// - Unset or "off": nothing changes. A question's `training` is ignored and nothing is stored; an
//   answer's `trains` is refused like on any question without the choice.
// - "on": a service's question (taskcomments.ts, POST /api/service/tasks/:id/comments) may take
//   `training: { label }` beside its choices: one line of 1 to MAX_TRAINING_LABEL characters, such as
//   "This feedback trains the reviewer." The question shows `training` in every route and event. The
//   web app (web/src/ui/questioncard.tsx) puts a checkbox with that label under the answer controls,
//   checked by default, and sends the box's state with the answer.
// - A person answers with `trains: true | false` beside `choice`, `text` or `files` (POST
//   /api/tasks/:id/comments/:cid/answer). `trains` on a question without `training` is 400. Left out,
//   nothing is stored: the answer carries no `trains`.
// - The question's answer carries `trains` once one was stored, in every route that returns the answer,
//   for people and services alike, whatever the setting says later.
// - GET /api/service/features carries `trainingChoice`: whether the setting is on, so a service sends
//   `training` only to a server that shows it.
// - Storage: two more nullable columns of task_comments: training (the label) on a question, trains
//   ("1" or "0") on an answer.
// Any other value stops the server at start, so a typo fails closed.
import { CommentRefusal } from "./taskcomments.ts";

/** A question's training label: one line, at most this many characters. */
export const MAX_TRAINING_LABEL = 120;

/** Whether people may choose whether their answers train the agent. Throws on a value it doesn't know. */
export function trainingChoice(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.CIRCLECHAT_TRAINING_CHOICE ?? "").trim().toLowerCase();
  if (!raw || raw === "off") return false;
  if (raw === "on") return true;
  throw new Error(`CIRCLECHAT_TRAINING_CHOICE: "${raw}" isn't supported (use on or off, or leave it unset)`);
}

/**
 * A question's training label from a service's request, to store: undefined while the setting is off or
 * when there's none. Otherwise `{ label }`, one line of 1 to MAX_TRAINING_LABEL characters, on a question
 * with choices. Throws a 400 that says what's wrong.
 */
export function parseTraining(raw: unknown, isQuestion: boolean, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (raw === undefined || raw === null || !trainingChoice(env)) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new CommentRefusal(400, "training must be { label }");
  const { label, ...rest } = raw as Record<string, unknown>;
  if (Object.keys(rest).length) throw new CommentRefusal(400, "training takes label only");
  if (typeof label !== "string") throw new CommentRefusal(400, "training.label must be text");
  const t = label.trim();
  if (!t || /[\r\n]/.test(t)) throw new CommentRefusal(400, "training.label is one line, not empty");
  if (t.length > MAX_TRAINING_LABEL) throw new CommentRefusal(400, `training.label is ${t.length} characters, over ${MAX_TRAINING_LABEL}`);
  if (!isQuestion) throw new CommentRefusal(400, "training is for a question, with choices");
  return t;
}

/** The question's `training` field: shown only while the setting is on. */
export const trainingField = (stored: unknown, env: NodeJS.ProcessEnv = process.env): { training?: { label: string } } =>
  typeof stored === "string" && stored && trainingChoice(env) ? { training: { label: stored } } : {};

/**
 * An answer's `trains` from a person's request, to store: null when left out. A question without the
 * choice (no label, or the setting off) refuses it with a 400, and so does anything but true or false.
 */
export function parseTrains(raw: unknown, storedLabel: unknown, env: NodeJS.ProcessEnv = process.env): "1" | "0" | null {
  if (raw === undefined || raw === null) return null;
  if (!trainingField(storedLabel, env).training) throw new CommentRefusal(400, "This question doesn't ask whether the answer trains the agent");
  if (typeof raw !== "boolean") throw new CommentRefusal(400, "trains must be true or false");
  return raw ? "1" : "0";
}

/** The answer's `trains` field: there once one was stored. */
export const trainsField = (stored: unknown): { trains?: boolean } => (stored === "1" ? { trains: true } : stored === "0" ? { trains: false } : {});
