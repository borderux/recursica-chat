// SPDX-License-Identifier: AGPL-3.0-only
// Who finished a task, in words (the server: server/src/taskfinished.ts). A done or cancelled task shows
// this in place of its assignee: "Done by Designer", "Approved by @person-a", "Cancelled by @person-b",
// then when (ui/finishedby.tsx). Pure, so the tests can run it.
import type { Task } from "./api.ts";

export type Finished = NonNullable<Task["finished"]>;

const VERB: Record<Finished["how"], string> = { done: "Done", cancelled: "Cancelled", approved: "Approved", answered: "Answered" };

/** "Done by Designer": `name` is who finished it as people are shown (an agent's name, a person's @handle). */
export const finishedWords = (f: Finished, name: string) => `${VERB[f.how] ?? "Finished"} by ${name}`;
