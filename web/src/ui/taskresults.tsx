// SPDX-License-Identifier: AGPL-3.0-only
// What a task made (server/src/taskresults.ts): in the task's window one line for each, a plain name that opens it in
// a new tab, "Newest version" where there is one, and its picture, which opens large; and in its agent's
// work bubble a small "Open", or "Open the wireframe", behind the step, or the names when it made several. Nothing shows for a task that made nothing.
import { useRef, useState } from "react";
import type { Task, TaskResult } from "../api.ts";
import { LINKS_ON_STEP, newestOf, opened, openLabel, openText, resultHref, saidOf, type Opens } from "../taskresults.ts";
import type { StatusHelper } from "../agentvoice.ts";
import { BigPicture, pictureSrc, QuestionPicture } from "./questionpicture.tsx";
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
              {r.url || r.file ? (
                <a href={resultHref(r)} target="_blank" rel="noopener noreferrer nofollow">
                  {r.name}
                  <Icon n="arrow" size="sm" />
                </a>
              ) : (
                <span>{r.name}</span>
              )}
              {(r.newest || r.newestFile) && <Out className="small" href={r.newest ?? resultHref({ file: r.newestFile })}>Newest version</Out>}
            </div>
            {r.picture && <QuestionPicture picture={{ file: r.picture, alt: r.name }} quiet />}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One link of a finished row: a page in a new tab, with its arrow, or a picture that opens large right here, as `alt`. `label`: for a screen reader. */
function Made({ text, label, alt, to }: { text: string; label: string; alt: string; to: Opens }) {
  const [big, setBig] = useState(false);
  const at = useRef<HTMLButtonElement>(null);
  if ("href" in to)
    return (
      <a className="open-made" href={to.href} target="_blank" rel="noopener noreferrer nofollow" aria-label={label} data-open-made="link">
        {text}
        <Icon n="arrow" size="sm" />
      </a>
    );
  return (
    <>
      <button ref={at} type="button" className="open-made" aria-label={label} aria-haspopup="dialog" onClick={() => setBig(true)} data-open-made="picture">
        {text}
      </button>
      {big && <BigPicture src={pictureSrc(to.picture)} alt={alt} onClose={() => (setBig(false), at.current?.focus())} />}
    </>
  );
}

/** Behind a finished step or page: opens the one thing it made. */
export const OpenMade = ({ h, to }: { h: Pick<StatusHelper, "name" | "number">; to: Opens }) => <Made text={openText(to)} label={openLabel(to, h)} alt={h.name} to={to} />;

/** Below a step that made several things: the first few, each in its newest version, and how many more its task's window has. */
export function StepResults({ t }: { t: Pick<Task, "results"> | undefined }) {
  const all = newestOf(t?.results ?? []);
  if (!all.length) return null;
  const more = all.length - LINKS_ON_STEP;
  return (
    <span className="step-results" data-step-results={all.length}>
      {all.slice(0, LINKS_ON_STEP).map((r, i) => (
        <Made key={i} text={r.name} label={saidOf(opened(r), r.name)} alt={r.name} to={opened(r)} />
      ))}
      {more > 0 && <span className="small muted">and {more} more</span>}
    </span>
  );
}
