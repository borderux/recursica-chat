// SPDX-License-Identifier: AGPL-3.0-only
// The answers to one of a series of quick questions (server/src/questionseries.ts): one button per
// choice, named by its label, in a row, a lesser one smaller, and the choice that ends the series set
// apart as the way out.
// Answered, the card says it (ui/questioncard.tsx). A question with files, a recommendation or an answer
// in the person's own words keeps the table of options there.
import type { TaskComment } from "../api.ts";
import { buttonChoices } from "../answerfield.ts";

/** Whether a question's answers show as a row of buttons. */
export const quickAnswers = (q: TaskComment): boolean => !!q.series && !q.ownAnswer && !q.choices?.some((c) => c.file || c.recommended);

/** `turned`: the choice the card's text field stands for now, after a click on its button. */
export function QuestionButtons({ q, live, busy, turned, onChoose }: { q: TaskComment; live: boolean; busy: boolean; turned: string; onChoose: (choice: string) => void }) {
  const choices = live ? buttonChoices(q) : (q.choices ?? []);
  return (
    <div className="q-quick" role="group" aria-label="Your answer">
      {choices.map((c) =>
        live ? (
          <button key={c.value} type="button" className={c.ends ? "btn sm q-way-out" : c.small ? "btn sm" : "btn"} data-choice={c.value} disabled={busy} aria-pressed={c.note ? turned === c.value : undefined} title={c.description} onClick={() => onChoose(c.value)}>
            {c.label}
          </button>
        ) : (
          <span key={c.value} className="small muted">
            {c.label}
          </span>
        ),
      )}
    </div>
  );
}
