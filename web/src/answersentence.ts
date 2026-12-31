// SPDX-License-Identifier: AGPL-3.0-only
// An answered question, said as one sentence that stands alone, then who and when: the same wording as
// the server's (server/src/answersentence.ts), held to it by a test. Pure, so the tests can run it.
// - a choice with `decided`: "The order is saved in a toast. Person A chose this, <when>."
// - a choice without it (older questions): "Save the order? Show a toast. Person A chose this, <when>."
//   A title that isn't a question joins with ": ".
// - an answer in the person's own words: 'Person A answered "Save the order?" in their own words:
//   "Only for large orders.", <when>.'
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

export const ended = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);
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

/** The answered line under a title that says the question already: the decision or the choice alone, then who. */
export function shortLead(p: AnswerParts, name: string): string {
  if (p.own) return `${name} answered in their own words${p.text ? `: "${p.text}"` : ""}`;
  return `${decidedSentence({ ...p, question: "" })} ${name} chose this`;
}

/** The most of a person's own words the short line holds. */
const MAX_OWN = 80;

/** The whole card in the chat once it's answered: "Use the light one, chosen by Person A". No question, no time: those are in the details. */
export function chosenLine(p: AnswerParts, name: string): string {
  if (!p.own) return `${bare(p.label)}, chosen by ${name}`;
  const text = p.text?.trim() ?? "";
  return text && text.length <= MAX_OWN && !text.includes("\n") ? `"${text}", written by ${name}` : `Own answer, written by ${name}`;
}

/** A question's parts for its answered line; null while it has no answer. */
export function answerParts(q: { title?: string; body: string; choices?: { value: string; label: string; menu?: string; decided?: string; said?: string; why?: string }[] | null; answer?: { choice: string; said?: string; choices?: string[]; given?: { label: string }; text?: string } | null }): AnswerParts | null {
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
