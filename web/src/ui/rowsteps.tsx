// SPDX-License-Identifier: AGPL-3.0-only
// What an agent does for one page, step by step, under the page's row (../rowsteps.ts).
import { useState } from "react";
import { openedRows, type RowStep, stepClock, stepName } from "../rowsteps.ts";
import { Icon } from "./ui.tsx";
import { WorkClock } from "./workclock.tsx";
import "../rowsteps.css";

const kept = openedRows(typeof sessionStorage === "undefined" ? undefined : sessionStorage);

/** What is open in one message's rows; a person's own choice stays, whatever the work does. */
export function useOpenRows(mid: string): { open: (id: string, itself: boolean) => boolean; toggle: (id: string, to: boolean) => void } {
  const [, redraw] = useState(0);
  return {
    open: (id, itself) => kept.get(`${mid} ${id}`) ?? itself,
    toggle: (id, to) => {
      kept.set(`${mid} ${id}`, to);
      redraw((n) => n + 1);
    },
  };
}

const SAYS = { waiting: "Still to come", running: "Working on it", done: "Done", skipped: "", stopped: "Stopped" } as const;

export function Steps({ steps, still }: { steps: RowStep[]; still: boolean }) {
  return (
    <ol className="row-steps" data-row-steps>
      {steps.map((s) => (
        <li key={`${s.id} ${s.try ?? 1}`} className={s.state} aria-current={s.state === "running" ? "step" : undefined}>
          <span className="row-mark" role={SAYS[s.state] ? "img" : undefined} aria-label={SAYS[s.state] || undefined}>
            {s.state === "done" ? <Icon n="check" size="sm" /> : s.state === "running" ? <Icon n="right" size="sm" /> : s.state === "stopped" ? <Icon n="x" size="sm" /> : null}
          </span>
          <span className="row-step">{stepName(s)}</span>
          {s.state === "skipped" ? <span className="row-not">Not needed</span> : !still && <WorkClock c={stepClock(s)} />}
        </li>
      ))}
    </ol>
  );
}
