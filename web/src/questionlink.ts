// SPDX-License-Identifier: AGPL-3.0-only
// Whatever says that it waits for a person leads to the question: a step in the chat, the line at the top, and the
// number on the rail (ui/questionlink.tsx). The address is the question's chat with ?ask=<its task>; the chat scrolls
// to the card, which lights up briefly. Pure, so the tests can run it.
import type { Task } from "./api.ts";
import { inNeedsYou } from "./needsyoucount.ts";
import { mayAnswer } from "./workroles.ts";

type T = Pick<Task, "id" | "chatId" | "status" | "archivedAt" | "stopped" | "openQuestion">;

export const NEEDS_ANSWER = "Needs your answer";

/** Whether a task waits for a person's answer. */
export const asks = (t: Pick<T, "status" | "archivedAt" | "stopped" | "openQuestion">): boolean => inNeedsYou(t) && !t.stopped && !!t.openQuestion;

/** What it says: "Needs your answer", or "Waiting for an answer" where only others may answer. */
export const needsWords = (t: Pick<T, "openQuestion">, mine: string[] | null): string => (mayAnswer({ workRoles: t.openQuestion?.roles }, mine) ? NEEDS_ANSWER : "Waiting for an answer");

export const askPath = (t: Pick<T, "id" | "chatId">): string => `/chats/${t.chatId}?ask=${encodeURIComponent(t.id)}`;
/** The task an address asks for, or "". */
export const askedIn = (path: string): string => new URLSearchParams(path.split("?")[1] ?? "").get("ask") ?? "";

/** The question to go to: one this person may answer before the others, then the oldest. */
export function firstQuestion<X extends T>(tasks: X[], mine: string[] | null): X | undefined {
  const yours = (t: X) => (mayAnswer({ workRoles: t.openQuestion?.roles }, mine) ? 0 : 1);
  return tasks.filter(asks).sort((a, b) => yours(a) - yours(b) || (a.openQuestion!.at ?? 0) - (b.openQuestion!.at ?? 0))[0];
}
