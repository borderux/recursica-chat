// SPDX-License-Identifier: AGPL-3.0-only
// The word people see for a plan group (server/src/plangroups.ts). Every piece of text in the app that
// names plan groups takes it from here, so the word changes in one line. Code, the API and the docs
// say "plan group".
export const [PLAN_GROUP_WORD, PLAN_GROUP_WORDS] = ["Goal", "Goals"] as const;

/** The word inside a sentence: "a goal", "all goals". */
export const planGroupWord = PLAN_GROUP_WORD.toLowerCase();
export const planGroupWords = PLAN_GROUP_WORDS.toLowerCase();
