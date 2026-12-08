// SPDX-License-Identifier: AGPL-3.0-only
// The training choice on a question (ui/trainingchoice.tsx; the server: server/src/trainingchoice.ts):
// a checkbox, with the label the agent gave, under the answer controls, checked by default. Pure, so
// the tests can run it.
import type { TaskComment } from "./api.ts";

/** What the checkbox shows: its label, whether it's checked, and whether it's only a record of the answer. */
export interface TrainingView {
  label: string;
  checked: boolean;
  /** Answered: the box shows what the person chose and takes no change. */
  answered: boolean;
}

/**
 * The checkbox for a question, or null when there is none: the question asks nothing (the server shows
 * `training` only while the setting is on), the person may not answer it, or its answer stored no choice.
 * `live`: the person may answer it now. `checked`: the box's state while it waits.
 */
export function trainingView(q: Pick<TaskComment, "training" | "answer">, live: boolean, checked: boolean): TrainingView | null {
  const label = q.training?.label;
  if (!label) return null;
  if (q.answer) return typeof q.answer.trains === "boolean" ? { label, checked: q.answer.trains, answered: true } : null;
  return live ? { label, checked, answered: false } : null;
}

/** An answer's body, with the box's state when the question asks; as it was otherwise. */
export function withTrains<B extends object>(body: B, q: Pick<TaskComment, "training">, checked: boolean): B | (B & { trains: boolean }) {
  return q.training?.label ? { ...body, trains: checked } : body;
}
