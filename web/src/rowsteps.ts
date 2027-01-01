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
type Row = Pick<StatusHelper, "id" | "name" | "state" | "under" | "steps" | "clock"> & Partial<Pick<StatusHelper, "line" | "number">>;

const NTH = ["", "", "second", "third", "fourth", "fifth", "sixth"];
/** "Plan the phone layout", or "Plan the phone layout, second try". */
export const stepName = (s: RowStep): string => ((s.try ?? 1) < 2 ? s.name : `${s.name}, ${NTH[s.try!] ? `${NTH[s.try!]} try` : `try ${s.try}`}`);

/** The time beside a step: what its agent kept, else what was counted here; none before it began, or where it isn't needed. */
export const stepClock = (s: RowStep): WorkClock | undefined =>
  s.state === "waiting" || s.state === "skipped" ? undefined : s.state !== "running" && s.ms !== undefined ? { worked: s.ms, since: null } : s.clock;

/** The rows with steps under a row, such as the pages under "Design pages". */
export const pagesOf = (h: Row, rows: Row[]): Row[] => rows.filter((x) => x.under === h.id && x !== h && (x.steps?.length || x.number));

/** Whether the rows under a row are pages, which have numbers or steps, and not the parts of its work. */
export const numbered = (h: Row, rows: Row[]): boolean => pagesOf(h, rows).length > 0;

/** A row that opens and closes: it has steps, or rows under it. */
export const folds = (h: Row, rows: Row[]): boolean => !!h.steps?.length || rows.some((x) => x.under === h.id && x !== h);

/** Open unless a person said otherwise: the pages until all of it is done. A page says what is done for it in one line, and opens with a press. */
export const opensItself = (h: Row): boolean => !h.steps?.length && h.state !== "done";

const COUNT = /^\d+ of \d+( (?:page|screen)s?)?$/;
/** Behind a step with pages: "0 of 7", as its agent says it, else counted here; "7 screens" once it's done. */
export function countOf(h: Row, rows: Row[]): string {
  if (h.state !== "done" && COUNT.test(h.line ?? "")) return h.line!;
  const pages = pagesOf(h, rows), n = pages.length;
  if (!n) return "";
  return h.state === "done" ? `${n} screen${n === 1 ? "" : "s"}` : `${pages.filter((x) => x.state === "done").length} of ${n}`;
}

/** The line below a row's name: the step it's at, else its agent's; none where the open list says it, or the count does. */
export function lineOf(h: Row, open: boolean): string {
  const at = h.steps?.find((s) => s.state === "running");
  if (open && at) return "";
  if (at) return stepName(at);
  return COUNT.test(h.line ?? "") ? "" : (h.line ?? "");
}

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
