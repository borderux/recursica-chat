// SPDX-License-Identifier: AGPL-3.0-only
// What a task made (server/src/taskresults.ts): in the task's window one line for each, a plain name that opens it in
// a new tab, "Newest version" where there is one, and its picture, which opens large; and the same as small links
// behind the step in its agent's work bubble. Nothing shows for a task that made nothing.
import type { Task, TaskResult } from "../api.ts";
import { LINKS_ON_STEP, resultHref } from "../taskresults.ts";
import { QuestionPicture } from "./questionpicture.tsx";
import { Icon } from "./ui.tsx";
import "../taskresults.css";

const Out = ({ href, children, className }: { href: string; children: string; className?: string }) => (
  <a className={className} href={href} target="_blank" rel="noopener noreferrer nofollow" onClick={(e) => e.stopPropagation()}>
    {children}
  </a>
);

export function TaskResults({ t }: { t: Pick<Task, "results"> }) {
  if (!t.results?.length) return null;
  return (
    <section className="results" aria-label="Results" data-results={t.results.length}>
      <div className="bt-h">Results</div>
      <ul>
        {t.results.map((r: TaskResult, i) => (
          <li key={i} data-result={r.name}>
            <div className="results-line">
              <a href={resultHref(r)} target="_blank" rel="noopener noreferrer nofollow">
                {r.name}
                <Icon n="arrow" size="sm" />
              </a>
              {r.newest && <Out className="small" href={r.newest}>Newest version</Out>}
            </div>
            {r.picture && <QuestionPicture picture={{ file: r.picture, alt: r.name }} quiet />}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Behind a step: the first few, and how many more its task's window has. */
export function StepResults({ t }: { t: Pick<Task, "results"> | undefined }) {
  const all = t?.results ?? [];
  if (!all.length) return null;
  const more = all.length - LINKS_ON_STEP;
  return (
    <span className="step-results" data-step-results={all.length}>
      {all.slice(0, LINKS_ON_STEP).map((r, i) => (
        <Out key={i} href={resultHref(r)}>
          {r.name}
        </Out>
      ))}
      {more > 0 && <span className="small muted">and {more} more</span>}
    </span>
  );
}
