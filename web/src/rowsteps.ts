// SPDX-License-Identifier: AGPL-3.0-only
// The pages under a step of an agent's work, and what it does for each (server/src/rowsteps.ts): what shows, and what is
// open. Pure, so the tests can run it; the drawing is in ui/rowsteps.tsx.
import type { StatusHelper } from "./agentvoice.ts";
import type { WorkClock } from "./workclock.ts";

export interface RowStep {
  id: string;
  name: string;
  state: "waiting" | "running" | "done" | "skipped" | "stopped";
  /** The time its agent kept for it. */
  ms?: number;
  try?: number;
  clock?: WorkClock;
}
type Row = Pick<StatusHelper, "id" | "name" | "state" | "under" | "steps" | "clock">;

const NTH = ["", "", "second", "third", "fourth", "fifth", "sixth"];
/** "Plan the phone layout", or "Plan the phone layout, second try". */
export const stepName = (s: RowStep): string => ((s.try ?? 1) < 2 ? s.name : `${s.name}, ${NTH[s.try!] ? `${NTH[s.try!]} try` : `try ${s.try}`}`);

/** The time beside a step: what its agent kept, else what was counted here; none before it began, or where it isn't needed. */
export const stepClock = (s: RowStep): WorkClock | undefined =>
  s.state === "waiting" || s.state === "skipped" ? undefined : s.state !== "running" && s.ms !== undefined ? { worked: s.ms, since: null } : s.clock;

/** The rows with steps under a row, such as the pages under "Design pages". */
export const pagesOf = (h: Row, rows: Row[]): Row[] => rows.filter((x) => x.under === h.id && x !== h && x.steps?.length);

/** A row that opens and closes: it has steps, or rows with steps. */
export const folds = (h: Row, rows: Row[]): boolean => !!h.steps?.length || pagesOf(h, rows).length > 0;

/** Open unless a person said otherwise: the pages until all of it is done, and of the pages the one that's worked on. */
export const opensItself = (h: Row): boolean => (h.steps?.length ? h.state === "running" && !!(h.clock?.since || h.clock?.silent) : h.state !== "done");

/** A row's name; closed and done, it says how many pages it had: "Design pages, 5 pages". */
export function rowName(h: Row, rows: Row[], open: boolean): string {
  const n = pagesOf(h, rows).length;
  return !n || open || h.state !== "done" ? h.name : `${h.name}, ${n} page${n === 1 ? "" : "s"}`;
}

/** Whether a row's line shows: an open page whose step runs says it in its list already. */
export const lineShows = (h: Row, open: boolean): boolean => !(open && h.steps?.some((s) => s.state === "running" && s.clock?.since));

const KEY = "work-open";
const MOST = 300;
/** What a person opened or closed, by message and row, for as long as the tab is open. */
export function openedRows(store: Pick<Storage, "getItem" | "setItem"> | undefined): { get: (id: string) => boolean | undefined; set: (id: string, open: boolean) => void } {
  let kept: [string, boolean][] = [];
  try {
    const v = JSON.parse(store?.getItem(KEY) ?? "[]");
    if (Array.isArray(v)) kept = v.filter((x) => Array.isArray(x) && typeof x[0] === "string" && typeof x[1] === "boolean");
  } catch {}
  return {
    get: (id) => kept.find((x) => x[0] === id)?.[1],
    set: (id, open) => {
      kept = [...kept.filter((x) => x[0] !== id), [id, open] as [string, boolean]].slice(-MOST);
      try {
        store?.setItem(KEY, JSON.stringify(kept));
      } catch {} // full or off: it's kept until the page is left
    },
  };
}
