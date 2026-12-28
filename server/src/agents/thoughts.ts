// An agent's thinking is kept by its length alone, never its text: not in memory, on disk, live or on
// the Watch page. It can hold words from private files and guesses about people that no answer holds.
import type { ActivityEntry } from "../bus.ts";

const LINE = /^Thinking, [\d,]+ characters?$/;

/** What an activity entry says about a thought: how long it was. */
export const thoughtLine = (length: number): string => `Thinking, ${length.toLocaleString("en-US")} character${length === 1 ? "" : "s"}`;

/** An entry as it may leave the server. A session log from before this rule holds thoughts as text. */
export const withoutThought = (e: ActivityEntry): ActivityEntry => (e.kind === "thought" && !LINE.test(e.text) ? { ...e, text: thoughtLine(String(e.text ?? "").length) } : e);
