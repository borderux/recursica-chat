// SPDX-License-Identifier: AGPL-3.0-only
// A question shows once in the chat: on its card (ui/questioncard.tsx), under the agent's message. An agent
// often writes the question in its message too, and asks it in the card's title and again in the card's
// text. These say what to leave out, by the words alone. Pure, for the tests.
import { questionOf } from "./chatquestion.ts";
import type { TaskComment } from "./api.ts";

/** The words before a question the server puts in the chat itself (server/src/questionsinchat.ts). */
const LEAD = /^a question for you:\s*/i;

/** The words alone: no bold marks, quotes or spaces that differ. */
const plain = (s: string) =>
  s
    .replace(/[*_`"“”]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** The same words, whatever marks and spaces are around them. */
export const sameWords = (a: string, b: string): boolean => plain(a) === plain(b);

/** Whether a message says only what its question's card says: its title, its text, or both. A lead cut short with "…" counts. */
export function onlyAsks(message: string, q: Pick<TaskComment, "title" | "body">): boolean {
  const said = plain(message.replace(LEAD, ""));
  const title = plain(q.title ?? "");
  const body = plain(q.body);
  if (!said || said === title || said === body || said === `${title} ${body}`.trim()) return true;
  if (!LEAD.test(message)) return false;
  const start = said.replace(/…$/, "").trimEnd();
  return title.startsWith(start) || body.startsWith(start);
}

/** The card's text under its title, without a first paragraph that says the title again. */
export function textUnderTitle(title: string | null | undefined, body: string): string {
  if (!title?.trim()) return body;
  const [first = "", ...rest] = body.trim().split(/\n\s*\n/);
  return plain(first) === plain(title) ? rest.join("\n\n").trim() : body;
}

/** The most a question's first line may have to head its window. */
const MAX_HEADING = 200;

/** A question as its window's title: its title, else its first line when that stands alone and is short; "" otherwise. */
export function questionHeading(q: Pick<TaskComment, "title" | "body">): string {
  if (q.title?.trim()) return q.title.trim();
  const first = (q.body.trim().split(/\n\s*\n/)[0] ?? "").replace(/\*\*/g, "").trim();
  return first.includes("\n") || first.length > MAX_HEADING ? "" : first;
}

/**
 * The task lists the chat doesn't draw: each of their tasks is only a question, and a message in the
 * chat shows that question. A list with any work in it, or with a question no message shows, is drawn.
 */
export function questionLists(msgs: { id: string; kind: string; meta?: Record<string, any> | null }[]): Set<string> {
  const asked = new Set(msgs.map((m) => questionOf(m.meta)?.taskId).filter(Boolean));
  const only = (steps: unknown) => Array.isArray(steps) && steps.length > 0 && steps.every((s) => s?.asks === true && !s.stopped && asked.has(s.id));
  return new Set(msgs.filter((m) => m.kind === "plan" && only(m.meta?.steps)).map((m) => m.id));
}

/** Messages whose question a later message in the chat carries too: the card shows under the later one only. */
export function askedLater(msgs: { id: string; meta?: Record<string, any> | null }[]): Set<string> {
  const out = new Set<string>();
  const last = new Map<string, string>();
  for (const m of msgs) {
    const id = questionOf(m.meta)?.commentId;
    if (!id) continue;
    const before = last.get(id);
    if (before) out.add(before);
    last.set(id, m.id);
  }
  return out;
}
