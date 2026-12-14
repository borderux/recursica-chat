// SPDX-License-Identifier: AGPL-3.0-only
// The word people see for a plan: one run of an agent's work, a card listing its parts, each part a task
// on the Board. Every piece of text in the app that names plans takes it from here, so the word changes
// in one line. Code, the API and the docs say "plan". The server's copy: server/src/planword.ts.
export const [PLAN_WORD, PLAN_WORDS] = ["Task list", "Task lists"] as const;

/** The word inside a sentence: "a task list", "its task lists". */
export const planWord = PLAN_WORD.toLowerCase();
export const planWords = PLAN_WORDS.toLowerCase();
