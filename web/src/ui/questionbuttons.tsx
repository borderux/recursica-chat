// SPDX-License-Identifier: AGPL-3.0-only
// A question's answers as one button per choice, named by its label, in a row: a lesser one smaller, and
// the choice that ends a series (server/src/questionseries.ts) set apart as the way out. A choice that
// needs one more thing opens it under the row (ui/choiceinput.tsx).
// Answered, the card says it (ui/questioncard.tsx). A question with files, a recommendation or
// something to say beside a button keeps the table of options there.
import type { ReactNode } from "react";
import type { TaskComment } from "../api.ts";
import { buttonChoices } from "../answerfield.ts";
import { asksMore } from "../choiceinputs.ts";

/** Whether a question's answers show as a row of buttons. */
export const quickAnswers = (q: TaskComment): boolean => !q.choices?.some((c) => c.file || c.recommended || (c.description && (!q.series || q.ownAnswer)));

/** `children`: one more button in the row. `turned`: the choice the card's text field, or its list, stands for now, after a click on its button. */
export function QuestionButtons({ q, live, busy, turned, onChoose, children }: { children?: ReactNode; q: TaskComment; live: boolean; busy: boolean; turned: string; onChoose: (choice: string) => void }) {
  const choices = live ? buttonChoices(q) : (q.choices ?? []);
  if (!choices.length && !children) return null; // each is for others (server/src/choiceroles.ts): the card says for whom
  return (
    <div className="q-quick" role="group" aria-label="Your answer">
      {choices.map((c) =>
        live ? (
          <button key={c.value} type="button" className={(c.ends ? "btn sm q-way-out" : c.small ? "btn sm" : "btn") + " q-choose"} data-choice={c.value} disabled={busy} aria-pressed={c.note ? turned === c.value : undefined} aria-expanded={asksMore(c) ? turned === c.value : undefined} title={c.description} onClick={() => onChoose(c.value)}>
            {c.label}
          </button>
        ) : (
          <span key={c.value} className="small muted">
            {c.label}
          </span>
        ),
      )}
      {children}
    </div>
  );
}
