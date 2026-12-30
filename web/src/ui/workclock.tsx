// SPDX-License-Identifier: AGPL-3.0-only
// The clock of an agent's work, counting every second in the browser (../workclock.ts), and the words for an
// agent nothing is heard from any more.
import { TURN } from "../workclock.ts";
import { useEffect, useState } from "react";
import { clockText, workedFor, type WorkClock as Clock } from "../workclock.ts";
import { fullTime, hhmm } from "./ui.tsx";
import "../workclock.css";

/** "1m 15s", counting while it runs; nothing for work that hasn't begun. A screen reader finds it, and isn't told each second. */
export function WorkClock({ c }: { c?: Clock }) {
  const [, tick] = useState(0);
  const runs = !!c?.since;
  useEffect(() => {
    if (!runs) return;
    const t = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, [runs, c?.since]);
  if (!c || (!runs && !c.worked)) return null;
  return (
    <span className={"work-clock" + (runs ? " runs" : "")} role="timer" aria-live="off" title={runs ? "Working for" : "Worked for"} data-work-clock={runs ? "runs" : "stands"}>
      {clockText(workedFor(c))}
    </span>
  );
}

/** "Waiting for its turn": its agent is there and works on something else, or on nothing. */
export const Turn = () => <span className="muted" data-work-turn>{TURN}</span>;

/** "No sign of life since 10:42 AM": the agent's program doesn't answer any more. */
export function Silent({ at }: { at: number }) {
  return (
    <span className="work-silent" title={fullTime(at)} data-work-silent>
      No sign of life since {hhmm(at)}
    </span>
  );
}
