// SPDX-License-Identifier: AGPL-3.0-only
// The one text field on a question's card (ui/answerfield.tsx): what it answers with. A question never has
// two fields, and no choice opens a second box after the answer. Pure, so the tests can run it.
// - a question for approval with one choice that waits for the person's words, such as "Ask for a
//   change": the field is that choice, and it has no button of its own;
// - any other choice that waits for words keeps its button, which turns the field to that choice, and
//   back with a second click;
// - else, where the question takes an answer in the person's own words, the field is that answer.
import type { TaskComment } from "./api.ts";
import { choiceText } from "./questionmenus.ts";

type Choice = NonNullable<TaskComment["choices"]>[number];
type Q = Pick<TaskComment, "choices" | "ownAnswer">;

export const OWN = "own";
export const CHANGE_LABEL = "Ask for a change";

export interface AnswerField {
  /** The choice the text goes with, or OWN: the text is the answer. */
  value: string;
  label: string;
  /** What the choice leads to, when the agent said. */
  hint?: string;
}

/** The choice the field stands for from the start, without a button. */
export function changeChoice(q: Q): Choice | undefined {
  const notes = q.choices?.filter((c) => c.note) ?? [];
  return notes.length === 1 && q.choices!.some((c) => c.value === "approve") ? notes[0] : undefined;
}

/** The choices with a button: all but the one the field stands for. */
export const buttonChoices = (q: Q): Choice[] => (q.choices ?? []).filter((c) => c !== changeChoice(q));

/** The field, or null when the question takes no text. `picked`: the choice whose button turned it. */
export function answerField(q: Q, picked = ""): AnswerField | null {
  const turned = q.choices?.find((x) => x.note && x.value === picked);
  const c = turned ?? changeChoice(q);
  // with no button beside it, the field says itself that its words ask for a change
  if (c && !turned) return { value: c.value, label: CHANGE_LABEL, ...(c.description ? { hint: c.description } : {}) };
  if (c) return { value: c.value, label: choiceText(c), ...(c.description ? { hint: c.description } : {}) };
  return q.ownAnswer ? { value: OWN, label: "Or say it in your own words" } : null;
}

/** What the field stands for after a click on a choice's button: that choice, or with a second click what it was. */
export const turn = (now: string, choice: string): string => (now === choice ? "" : choice);

/** What the field sends to the answer route. */
export const fieldAnswer = (f: AnswerField, text: string): { text: string } | { choice: string; note: string } => (f.value === OWN ? { text } : { choice: f.value, note: text });
