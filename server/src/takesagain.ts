// SPDX-License-Identifier: AGPL-3.0-only
// The countdown on a question starts again (questiontakes.ts): somebody began to answer, so nothing is taken, and
// then nobody touched the card for AGAIN_AFTER_MS. The server counts again from the question's own time (takes.inMs), and the card says so.
//
// - POST /api/tasks/:id/comments/:cid/begin { picked? }, a person's: the web app sends it at the first click or
//   letter in the card, and while they go on. `picked`, { choices } or { groups } as in an answer: what is picked there
//   now and not sent, only once it would be a whole answer. It passes the same check as an answer. One that doesn't,
//   or one with a text or files, counts as none: half a typed text is never taken.
// - takes: { choice? | choices?, at, again: true, chosen? }: it counts again. `chosen`, { choice }, { choices } or
//   { groups }: what was picked and not sent. Not when two people picked different things, and not with takes.strict.
//   It's never an answer: nobody sent it. The next click stops the countdown again.
// - A question opened with "Change" doesn't count again: its agent works on anyway.
// - GET /api/service/features: takesAgain and takesAgainSame, always true.
import { isDeepStrictEqual } from "node:util";
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { now } from "./db.ts";
import { answerRefusal } from "./workroles.ts";
import { announce, storedChoices, table } from "./taskcomments.ts";
import { keptOf } from "./questioncards.ts";
import { pickedChoices, storedPick } from "./questionpick.ts";
import { groupAnswers, type GroupAnswers } from "./questiongroups.ts";
import { storedTakes, takenOf, type Takes } from "./questiontakes.ts";

export const AGAIN_AFTER_MS = 5 * 60_000;
/** For a question asked before its own time was kept. */
export const AGAIN_MS = 60_000;
const LOOK_MS = 5_000;

export interface Chosen {
  choice?: string;
  choices?: string[];
  groups?: GroupAnswers;
}

/** Whether every group has its answer in choices alone. */
export const plainGroups = (all: GroupAnswers): boolean => Object.values(all).every((g) => g.text === undefined && g.files === undefined);

/** What a person has picked and not sent, when it would be a whole answer the agent can take; else undefined. */
export function chosenOf(db: DB, q: any, userId: string, raw: unknown): Chosen | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { choices: picked, groups: sent } = raw as { choices?: unknown; groups?: unknown };
  const choices = storedChoices(q.choices)!;
  const { groups, groupsButton } = keptOf(choices);
  const pick = storedPick(q.pick);
  try {
    if (groups && !groupsButton && sent !== undefined) {
      const all = groupAnswers(db, q.task_id, userId, groups, sent);
      return plainGroups(all) ? { groups: all } : undefined;
    }
    if (!pick || picked === undefined) return undefined;
    const values = pickedChoices(picked, pick, choices).map((c) => c.value);
    return takenOf(pick.many ? { choices: values } : { choice: values[0] }, choices, !!pick.many);
  } catch {
    return undefined;
  }
}

/** Starts the countdown again on each question nobody touched for AGAIN_AFTER_MS. Returns how many. */
export function countAgain(app: App, at = now()): number {
  const { db } = app;
  table(db);
  const rows = db
    .prepare(
      `SELECT q.id, q.task_id, q.takes, q.work_roles FROM task_comments q JOIN tasks t ON t.id = q.task_id
       WHERE q.takes IS NOT NULL AND q.closed IS NULL AND q.deleted_at IS NULL AND t.archived_at IS NULL AND t.status <> 'done'
         AND json_extract(q.takes, '$.begun.last') <= ? AND json_extract(q.takes, '$.reopened') IS NULL
         AND NOT EXISTS (SELECT 1 FROM task_comments a WHERE a.answer_to = q.id)`,
    )
    .all(at - AGAIN_AFTER_MS) as { id: string; task_id: string; takes: string; work_roles: string | null }[];
  let n = 0;
  for (const r of rows) {
    const { begun, picked, choice, choices, strict, inMs } = storedTakes(r.takes)!;
    if (!begun) continue;
    // whose role was taken away meanwhile may not answer any more
    const all = strict ? [] : Object.entries(picked ?? {}).filter(([user]) => !answerRefusal(db, r.work_roles, user)).map(([, c]) => c);
    const chosen = all.length && all.every((c) => isDeepStrictEqual(c, all[0])) ? all[0] : undefined;
    const next: Takes = { ...(choice ? { choice } : {}), ...(choices ? { choices } : {}), ...(strict ? { strict } : {}), at: at + (inMs ?? AGAIN_MS), ...(inMs ? { inMs } : {}), again: true, ...(chosen ? { chosen } : {}) };
    // only while it's as it was read: a click or an answer in between counts
    if (!Number(db.prepare("UPDATE task_comments SET takes = ? WHERE id = ? AND takes = ? AND closed IS NULL").run(JSON.stringify(next), r.id, r.takes).changes)) continue;
    n++;
    announce(app, r.task_id, r.id);
  }
  return n;
}

export class TakesAgain {
  #app: App;
  #timer: ReturnType<typeof setInterval> | null = null;
  constructor(app: App) {
    this.#app = app;
  }
  start(): void {
    this.#timer = setInterval(() => {
      if (!this.#app.db.isOpen) return this.stop();
      try {
        countAgain(this.#app);
      } catch (e) {
        console.error(`a question's time: ${(e as Error).message}`);
      }
    }, LOOK_MS);
    this.#timer.unref?.();
  }
  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }
}
