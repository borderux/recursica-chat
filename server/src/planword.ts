// SPDX-License-Identifier: AGPL-3.0-only
// The word people see for a plan, in the server's text that reaches a person in the app (errors on
// the people's routes). The web app's copy: web/src/planword.ts; keep the two the same. Code, the API,
// the agents' tools and the logs say "plan".
export const PLAN_WORD = "Task list";

/** The word inside a sentence: "a task list". */
export const planWord = PLAN_WORD.toLowerCase();
