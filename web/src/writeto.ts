// SPDX-License-Identifier: AGPL-3.0-only
// One place to type in a chat: a card's "Change", or its answer in own words, goes to the message field at the bottom, with a
// small line above it that says what the words are for (ui/writeto.tsx; the server's part: server/src/aboutline.ts). Pure, so
// the tests can run it.
import type { TaskComment } from "./api.ts";

/** What the message field writes for, instead of a new message. */
export interface WriteTo {
  /** Its text is kept under this, apart from the message's own. */
  key: string;
  /** "Changing: the brief" */
  line: string;
  /** The question the words are for; its own line in a card's list too. */
  q?: Pick<TaskComment, "id" | "taskId"> & { decided?: string };
  /** Words to begin with. */
  begin?: string;
  /** Sends them; it throws what the server says. */
  send: (text: string) => Promise<unknown>;
  /** The agent that asked, for a message after all. */
  handle?: string;
  /** Somebody types: a question that counts down stands still. */
  typing?: () => void;
}

const LONGEST = 120;
const plain = (t: string) => t.replace(/[*_`#]+/g, "").replace(/\s+/g, " ").trim();
const cut = (t: string) => (t.length <= LONGEST ? t : t.slice(0, LONGEST + 1).replace(/\s+\S*$/, "").slice(0, LONGEST));

/** The line above the field, the same as the server puts above the person's message. */
export function writeLine(q: Pick<TaskComment, "title" | "body" | "about">, how: { own?: boolean; line?: string }): string {
  if (how.line) return `Changing: ${cut(plain(how.line))}`;
  return `${how.own ? "Answering" : "Changing"}: ${q.about ?? cut(plain(q.title || q.body.trim().split("\n")[0]))}`;
}

/** What the server says of a question that takes no answer any more: answered, closed, or gone. */
export const isOver = (status: number): boolean => status === 409 || status === 404;
export const OVER_TEXT = "This question is closed. Send again, and your words go to the chat as a message.";
/** An ordinary message about it, to the agent that asked. */
export const afterAll = (w: Pick<WriteTo, "handle">, text: string): string => (w.handle && !new RegExp(`(^|[^\\w@])@${w.handle}(?![\\w-])`, "i").test(text) ? `@${w.handle} ${text}` : text);
/** How often typing is told to the server. */
export const TYPING_MS = 20_000;
