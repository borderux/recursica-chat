// SPDX-License-Identifier: AGPL-3.0-only
// The answers to one of a series of quick questions (server/src/questionseries.ts): one button per
// choice, named by its label, in a row, a lesser one smaller, and the choice that ends the series set
// apart as the way out.
// Answered, the choice taken and who took it. A question with files, a recommendation or an answer in
// the person's own words keeps the table of options (ui/questioncard.tsx).
import type { ReactNode } from "react";
import type { TaskComment } from "../api.ts";

/** Whether a question's answers show as a row of buttons. */
export const quickAnswers = (q: TaskComment): boolean => !!q.series && !q.ownAnswer && !q.choices?.some((c) => c.file || c.recommended);

/** `theirs`: the choices this person may take though the rest isn't theirs to answer. */
export function QuestionButtons({ q, live, theirs = [], busy, by, onChoose }: { q: TaskComment; live: boolean; theirs?: readonly string[]; busy: boolean; by?: ReactNode; onChoose: (choice: string) => void }) {
  const choices = q.choices ?? [];
  if (q.answer)
    return (
      <div className="q-taken" data-option={q.answer.choice}>
        <b>{choices.find((c) => c.value === q.answer!.choice)?.label ?? q.answer.choice}</b> {by}
      </div>
    );
  return (
    <div className="q-quick" role="group" aria-label="Your answer">
      {choices.map((c) =>
        live || theirs.includes(c.value) ? (
          <button key={c.value} type="button" className={c.ends ? "btn sm q-way-out" : c.small ? "btn sm" : "btn"} data-choice={c.value} disabled={busy} title={c.description} onClick={() => onChoose(c.value)}>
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
