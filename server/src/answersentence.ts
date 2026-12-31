// SPDX-License-Identifier: AGPL-3.0-only
// An answered question, said as one sentence that stands alone, then who and when (taskcomments.ts):
// - a choice with `decided`: "The order is saved in a toast. Person A chose this, <when>."
// - a choice without it (older questions): the question's title and the choice's label, "Save the
//   order? Show a toast. Person A chose this, <when>." A title that isn't a question joins with ": ".
// - an answer in the person's own words: 'Person A answered "Save the order?" in their own words:
//   "Only for large orders.", <when>.'
// A person is named by their name; their username only when they have none. The web app says the same
// in web/src/answersentence.ts, and a test holds the two to one wording.
import type { TaskComment } from "./taskcomments.ts";
import { saidLine } from "./choiceinputs.ts";
import { choiceText } from "./questionmenus.ts";
import { joined } from "./questionpick.ts";

/** What an answered line is made of: the question's line, the choice's label and decided, or the person's own words. */
export interface AnswerParts {
  question: string;
  label: string;
  decided?: string;
  own?: boolean;
  text?: string;
  /** Why it came out otherwise than chosen, once the agent said so (choiceinputs.ts). */
  why?: string;
}

/** A question's line: its title, else the first line of its body without ** markers. */
export const questionLine = (q: { title?: string; body: string }) => (q.title || q.body.split("\n")[0].replace(/\*\*/g, "")).trim();

const ended = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);
const bare = (s: string) => s.replace(/[\s.:;,]+$/, "");

/** The decision, one sentence that stands alone: the choice's decided, else the question and the label. */
export function decidedSentence(p: AnswerParts): string {
  if (p.decided?.trim()) return ended(p.decided.trim());
  const q = p.question.trim();
  if (!q) return ended(p.label);
  return ended(q.endsWith("?") ? `${q} ${p.label}` : `${bare(q)}: ${p.label}`);
}

/** The answered line up to its time: "<decision> Person A chose this", or the person's own words. The caller adds ", <when>." */
export function answeredLead(p: AnswerParts, name: string): string {
  if (p.own) return `${name} answered "${bare(p.question)}" in their own words${p.text ? `: "${p.text}"` : ""}`;
  return `${decidedSentence(p)} ${name} chose this`;
}

/** A person as an answered line names them: their name, else @username. */
export const personName = (by: { name?: string; handle?: string }) => by.name || (by.handle ? `@${by.handle}` : "Someone");

/** A question's parts for its answered line; null while it has no answer. */
export function answerParts(q: Pick<TaskComment, "title" | "body" | "choices" | "answer">): AnswerParts | null {
  const a = q.answer;
  if (!a) return null;
  if (a.choice === "own") return { question: questionLine(q), label: "", own: true, text: a.text };
  // several questions on one card: the answer's own line (questiongroups.ts)
  if (a.said) return { question: questionLine(q), label: a.said };
  // picked from a dropdown, one or more: every label (questionpick.ts)
  if (a.choices) return { question: questionLine(q), label: joined(a.choices.map((v) => q.choices?.find((x) => x.value === v)?.label ?? v)) };
  const c = q.choices?.find((x) => x.value === a.choice);
  // with what came from the card's list or field, the line says it (choiceinputs.ts)
  if (c?.said && a.given) return { question: questionLine(q), label: saidLine(c.said, a.given), ...(c.why ? { why: c.why } : {}) };
  return { question: questionLine(q), label: c ? choiceText(c) : a.choice, decided: c?.decided };
}

/** The whole answered line, with `when` as the caller writes times, and the answer's files by name. */
export function answeredLine(q: Pick<TaskComment, "title" | "body" | "choices" | "answer">, name: string, when: string): string {
  const p = answerParts(q);
  if (!p) return "";
  const files = q.answer?.files?.length ? ` (${q.answer.files.map((f) => f.name).join(", ")})` : "";
  return `${answeredLead(p, name)}${files}, ${when}.${p.why ? ` ${ended(p.why)}` : ""}`;
}
