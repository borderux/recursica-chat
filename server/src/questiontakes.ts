// SPDX-License-Identifier: AGPL-3.0-only
// A question with a time limit: what its agent takes by itself when nobody answers, counted down on the card, and
// what it took, said as its own message with "Change" (web/src/ui/questiontakes.tsx).
//
// - POST /api/service/tasks/:id/comments { ..., takes: { choice | choices, inMs } }: after inMs the agent goes on
//   with that choice, or with several of a question that takes more than one. With neither (several questions on one
//   card), it goes on with what it recommends. The server keeps the moment by its own clock, so every open page counts
//   down to the same second. Never on an approval. The question's JSON carries takes: { choice?, choices?, at }.
// - POST /api/tasks/:id/comments/:cid/begin, a person's: somebody begins to answer. The question then waits like one
//   without a limit: takes: { begun: { at } }. After five minutes with no click the countdown starts again (takesagain.ts).
// - The agent takes it with .../close { took: { choice? | choices?, text, final? } } (questionclosed.ts): `text` is what
//   the chat says in the agent's bubble under the question. 409 { begun: true } once somebody has begun, and
//   409 { early: true, at } before the moment. Whichever comes first counts, never both.
// - POST /api/tasks/:id/comments/:cid/change, a person's: what was taken opens again, on the same comment, with
//   takes: { begun, reopened: true }. The agent works on meanwhile, so it holds no task and isn't among the open
//   questions. The answer reaches the service like any other. Not with took.final.
// - takes.strict: true, a service's: when it counts again, what somebody picked and didn't send isn't taken.
// - Storage: one more nullable column of task_comments, takes. GET /api/service/features: questionTakes, always true.
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { now } from "./db.ts";
import { CommentRefusal, announce, commentsOf, parseCommentBody, storedChoices, table, type Choice, type TaskComment } from "./taskcomments.ts";
import { closedField, takenChoice } from "./questionclosed.ts";
import { answerRefusal } from "./workroles.ts";
import { keptOf } from "./questioncards.ts";
import { groupAnswers, type GroupAnswers } from "./questiongroups.ts";
import { chosenOf, plainGroups, type Chosen } from "./takesagain.ts";

export const MIN_TAKES_MS = 5_000;
export const MAX_TAKES_MS = 24 * 60 * 60_000;
/** The longest text of what was taken. */
export const MAX_TOOK = 500;

export interface Takes {
  /** What is taken; none of the two: what the agent recommends. */
  choice?: string;
  choices?: string[];
  /** When, by the server's clock. Absent once somebody has begun to answer. */
  at?: number;
  /** `last`: the last click or letter, the server's own. */
  begun?: { at: number; last?: number };
  /** What each person has picked and not sent, by their id: the server's own. */
  picked?: Record<string, Chosen>;
  strict?: true;
  /** How long it counts: again from there when nobody went on. The server's own. */
  inMs?: number;
  /** It counts again after nobody went on; `chosen`: what was picked and not sent (takesagain.ts). */
  again?: true;
  chosen?: Chosen;
  /** What was taken is asked again: nobody has to answer. */
  reopened?: true;
}
/** What the agent took, beside a closed question's time and choice. */
export interface Took {
  choices?: string[];
  groups?: GroupAnswers;
  text?: string;
  final?: true;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const only = (v: Record<string, unknown>, keys: string[], what: string) => {
  const odd = Object.keys(v).find((k) => !keys.includes(k));
  if (odd) throw new CommentRefusal(400, `${what} takes ${keys.join(", ")}, not ${odd.slice(0, 40)}`);
};

/** The choice, or the choices, from a request: each one the agent can take by itself. */
export function takenOf(v: Record<string, unknown>, choices: readonly Choice[], many: boolean): { choice?: string; choices?: string[] } {
  if (v.choice !== undefined && v.choices !== undefined) throw new CommentRefusal(400, "give choice or choices, not both");
  if (v.choices === undefined) return v.choice === undefined ? {} : { choice: takenChoice(v.choice, choices)!.value };
  if (!many) throw new CommentRefusal(400, "choices is for a question that takes more than one");
  if (!Array.isArray(v.choices) || !v.choices.length || new Set(v.choices).size !== v.choices.length) throw new CommentRefusal(400, "choices must be a list of the question's values, each once");
  return { choices: v.choices.map((x) => takenChoice(x ?? "", choices)!.value) };
}

/** `takes` from a request, to store; null for none. Throws a 400. */
export function parseTakes(raw: unknown, choices: readonly Choice[] | null, many: boolean, at: number): string | null {
  if (raw === undefined || raw === null) return null;
  if (!choices) throw new CommentRefusal(400, "takes is for a question, with choices");
  if (!isObject(raw)) throw new CommentRefusal(400, "takes must be { choice or choices, inMs }");
  only(raw, ["choice", "choices", "inMs", "strict"], "takes");
  if (raw.strict !== undefined && typeof raw.strict !== "boolean") throw new CommentRefusal(400, "takes.strict must be true or false");
  if (choices.some((c) => c.value === "approve")) throw new CommentRefusal(400, "An approval waits for a person: it takes no time limit");
  if (!Number.isInteger(raw.inMs) || (raw.inMs as number) < MIN_TAKES_MS || (raw.inMs as number) > MAX_TAKES_MS) throw new CommentRefusal(400, `takes.inMs must be ${MIN_TAKES_MS} to ${MAX_TAKES_MS}`);
  return JSON.stringify({ ...takenOf(raw, choices, many), ...(raw.strict === true ? { strict: true as const } : {}), at: at + (raw.inMs as number), inMs: raw.inMs as number } satisfies Takes);
}

export function storedTakes(stored: unknown): Takes | undefined {
  if (typeof stored !== "string" || !stored) return undefined;
  try {
    return JSON.parse(stored) as Takes;
  } catch {
    return undefined;
  }
}
export const takesField = (stored: unknown): { takes?: Takes } => {
  const t = storedTakes(stored);
  if (!t) return {};
  const { picked: _, inMs: _ms, ...takes } = t;
  return { takes: takes.begun ? { ...takes, begun: { at: takes.begun.at } } : takes };
};

/** `took` from a closing's request, or undefined. Throws a 400. */
export function parseTook(db: DB, taskId: string, raw: unknown, choices: readonly Choice[], many: boolean): (Took & { choice?: string }) | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isObject(raw)) throw new CommentRefusal(400, "took must be { choice or choices, text }");
  only(raw, ["choice", "choices", "groups", "text", "final"], "took");
  if (raw.final !== undefined && typeof raw.final !== "boolean") throw new CommentRefusal(400, "took.final must be true or false");
  const text = parseCommentBody(raw.text);
  if (text.length > MAX_TOOK) throw new CommentRefusal(400, `took.text is ${text.length} characters, over ${MAX_TOOK}`);
  const { groups: asked, groupsButton } = keptOf(choices);
  if (raw.groups !== undefined && (!asked || groupsButton || raw.choice !== undefined || raw.choices !== undefined)) throw new CommentRefusal(400, "groups is for a question with groups on its card, without choice or choices");
  const groups = raw.groups === undefined ? undefined : groupAnswers(db, taskId, "", asked!, raw.groups);
  if (groups && !plainGroups(groups)) throw new CommentRefusal(400, "took.groups takes choices only: words and files need a person");
  return { ...takenOf(raw, choices, many), ...(groups ? { groups } : {}), text, ...(raw.final === true ? { final: true as const } : {}) };
}

/** Throws the 409 for a question with a limit that can't be taken now: somebody began to answer, or it's too early. */
export function mayTake(stored: unknown, at: number): void {
  const t = storedTakes(stored);
  if (t?.begun) throw new CommentRefusal(409, "Somebody has begun to answer this question, so it waits for them", { begun: true });
  if (t?.at !== undefined && at < t.at) throw new CommentRefusal(409, "It isn't time yet: the question still waits", { early: true, at: t.at });
}

/** The question a person may answer, by the same rules as an answer (taskcomments.ts answerQuestion). */
export function answerable(db: DB, taskId: string, questionId: string, userId: string): any {
  table(db);
  const q = db.prepare("SELECT * FROM task_comments WHERE id = ? AND task_id = ? AND deleted_at IS NULL").get(questionId, taskId) as any;
  if (!q || !storedChoices(q.choices)) throw new CommentRefusal(404, "no such question");
  const refused = answerRefusal(db, q.work_roles, userId);
  if (refused) throw new CommentRefusal(403, refused);
  return q;
}
const asIs = (db: DB, taskId: string, id: string): TaskComment => commentsOf(db, taskId).find((c) => c.id === id)!;

/** Somebody begins to answer, or goes on: nothing is taken by itself. Only the first click is told to everybody. */
export function beginAnswer(app: App, taskId: string, questionId: string, userId: string, raw?: unknown, at = now()): TaskComment {
  const { db } = app;
  const q = answerable(db, taskId, questionId, userId);
  const t = storedTakes(q.takes);
  if (!t || t.reopened) return asIs(db, taskId, questionId);
  const { [userId]: _, ...others } = t.picked ?? {};
  const mine = chosenOf(db, q, userId, isObject(raw) ? raw.picked : undefined);
  const picked = { ...others, ...(mine ? { [userId]: mine } : {}) };
  const next: Takes = { ...(t.choice ? { choice: t.choice } : {}), ...(t.choices ? { choices: t.choices } : {}), ...(t.strict ? { strict: t.strict } : {}), ...(t.inMs ? { inMs: t.inMs } : {}), begun: { at: t.begun?.at ?? at, last: at }, ...(Object.keys(picked).length ? { picked } : {}) };
  const done = db.prepare("UPDATE task_comments SET takes = ? WHERE id = ? AND closed IS NULL").run(JSON.stringify(next), questionId);
  return Number(done.changes) && !t.begun ? announce(app, taskId, questionId) : asIs(db, taskId, questionId);
}

/** "Change": what its agent took is asked again. */
export function changeTaken(app: App, taskId: string, questionId: string, userId: string, _raw?: unknown, at = now()): TaskComment {
  const { db } = app;
  const q = answerable(db, taskId, questionId, userId);
  if (!q.closed) return asIs(db, taskId, questionId); // somebody else asked for it first
  const { closed } = closedField(q.closed);
  if (!closed?.text || closed.final) throw new CommentRefusal(409, "This can't be changed here any more. Write it in the chat.");
  db.prepare("UPDATE task_comments SET closed = NULL, takes = ? WHERE id = ?").run(JSON.stringify({ begun: { at }, reopened: true } satisfies Takes), questionId);
  return announce(app, taskId, questionId);
}
