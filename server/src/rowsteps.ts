// SPDX-License-Identifier: AGPL-3.0-only
// The steps of one row of a status message (agentvoice.ts), such as what an agent does for one page under
// "Design pages": the whole list from the start, so a person sees where it is and what is still to come.
//
// - A row takes `steps: [{ id, name, state, ms?, try? }]`, at most MAX_STEPS, in the order of the work. Left out, the row has none.
// - state: waiting (still to come), running, done, skipped (not needed here), stopped.
// - `ms`: the time its agent kept for it, which is shown. Without it, the time counted here is.
// - A step that runs again is an entry of its own after the first, with the same id and `try: 2`, or an id of its own.
// - A running step's clock starts when it's first sent as running, by the server's time, and runs only while its
//   row's clock does: not while the row waits for a person or for its turn, and not when its agent is silent.
// - The row those rows are under has the sum of their times, so waiting for a person never counts in it.
// - GET /api/service/features says rowSteps: true.
import { turned, type WorkClock } from "./workclock.ts";

export const MAX_STEPS = 20;
export const MAX_STEP_NAME = 60;
const STATES = ["waiting", "running", "done", "skipped", "stopped"] as const;
export interface RowStep {
  id: string;
  name: string;
  state: (typeof STATES)[number];
  ms?: number;
  try?: number;
  clock?: WorkClock;
}

const key = (s: RowStep) => `${s.id} ${s.try ?? 1}`;

/** A row's steps, checked; undefined when it has none; or the reason they're refused. `row`: how the refusal names it. */
export function parseSteps(v: unknown, row: string): RowStep[] | undefined | { error: string } {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.length > MAX_STEPS) return { error: `${row}'s steps is a list of 0 to ${MAX_STEPS} steps` };
  const out: RowStep[] = [];
  for (const [i, s] of v.entries()) {
    const at = `step ${i + 1} of ${row}`;
    if (!s || typeof s !== "object" || typeof s.id !== "string" || !/^[\w.-]{1,64}$/.test(s.id)) return { error: `${at} is { id, name, state, ms?, try? }, its id 1 to 64 of letters, digits, _ . and -` };
    const name = typeof s.name === "string" ? s.name.replace(/\s+/g, " ").trim() : "";
    if (!name || name.length > MAX_STEP_NAME) return { error: `${at}'s name is text, 1 to ${MAX_STEP_NAME} characters` };
    if (!STATES.includes(s.state)) return { error: `${at}'s state is ${STATES.join(", ")}` };
    if (s.ms !== undefined && !(Number.isSafeInteger(s.ms) && s.ms >= 0)) return { error: `${at}'s ms is a whole number of milliseconds` };
    if (s.try !== undefined && !(Number.isInteger(s.try) && s.try >= 1 && s.try <= 99)) return { error: `${at}'s try is a number from 1` };
    const step: RowStep = { id: s.id, name, state: s.state, ...(s.ms === undefined ? {} : { ms: s.ms }), ...(s.try > 1 ? { try: s.try } : {}) };
    if (out.some((x) => key(x) === key(step))) return { error: `${at} is in the list twice: one that runs again has try: 2` };
    out.push(step);
  }
  return out.length ? out : undefined;
}

/** The steps as their service sent them. */
export const sentSteps = (steps: RowStep[]): Omit<RowStep, "clock">[] => steps.map(({ clock: _c, ...s }) => s);

type Row = { id: string; state: string; under?: string; steps?: RowStep[]; clock?: WorkClock };

/** A status message's rows, their own clocks set, with the clocks of their steps and of the rows over them. `before`: as they were. */
export function withStepClocks<T extends Row>(rows: T[], before: Row[], at: number): T[] {
  if (!rows.some((r) => r.steps)) return rows;
  const out = rows.map((r) => {
    if (!r.steps) return r;
    const had = new Map((before.find((x) => x.id === r.id)?.steps ?? []).map((s) => [key(s), s.clock]));
    return {
      ...r,
      steps: r.steps.map(({ clock: _c, ...s }) => {
        const c = had.get(key(s as RowStep)), runs = s.state === "running" && !!r.clock?.since;
        return runs || c ? { ...s, clock: turned(c, runs, r.clock?.silent ?? at) } : s;
      }),
    };
  });
  return out.map((r) => {
    const under = out.filter((x) => x.under === r.id && x.steps && x.clock).map((x) => x.clock!);
    if (!under.length || r.steps) return r;
    const runs = under.map((c) => c.since).filter((t) => t !== null), silent = Math.max(0, ...under.map((c) => c.silent ?? 0));
    return { ...r, clock: { worked: under.reduce((n, c) => n + c.worked, 0), since: runs.length ? Math.min(...runs) : null, ...(silent && !runs.length ? { silent } : {}) } };
  });
}
