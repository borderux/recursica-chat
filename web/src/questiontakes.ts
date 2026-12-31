// SPDX-License-Identifier: AGPL-3.0-only
// A question with a time limit (the server: server/src/questiontakes.ts): the line that counts down, and whether
// what was taken can be changed. Pure, so the tests can run it.
import type { TaskComment } from "./api.ts";
import { choiceText } from "./questionmenus.ts";
import { clockText } from "./workclock.ts";

type Q = Pick<TaskComment, "choices" | "takes" | "closed" | "answer"> & { author?: Pick<TaskComment["author"], "name"> };

/** Whether its agent will take something by itself: nobody has begun to answer, and it's still open. */
export const counts = (q: Q): boolean => q.takes?.at !== undefined && !q.takes.begun && !q.closed && !q.answer;

/** Whether its card tells the server about a click or a letter: the first one stops the time, and each later one keeps it stopped. */
export const watched = (q: Q): boolean => counts(q) || (!!q.takes?.begun && !q.takes.reopened && !q.closed && !q.answer);

/** Said on the card when the time runs again. */
export const againLine = (q: Q): string => (counts(q) && q.takes!.again ? "Nobody has gone on here for 5 minutes, so the time runs again." : "");

/** Designer takes "Copyright notice" in 1m 45s: who takes what, and when. "" where nothing is. */
export function takingLine(q: Q, at: number): string {
  if (!counts(q)) return "";
  const t = q.takes!.chosen ?? q.takes!;
  const names = (t.choices ?? (t.choice ? [t.choice] : [])).map((v) => q.choices?.find((c) => c.value === v)).filter((c) => !!c).map((c) => `"${choiceText(c!)}"`);
  const listed = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
  // what somebody picked here and didn't send
  const what = q.takes!.chosen ? `what was picked here${listed ? `, ${listed},` : ""}` : (listed ?? "the recommended answers");
  // the last second stands for a whole one, so it never says 0s while time is left
  const left = Math.ceil((q.takes!.at! - at) / 1000) * 1000;
  const takes = q.author?.name ? `${q.author.name} takes` : "Taking";
  return left > 0 ? `${takes} ${what} in ${clockText(left)}` : `${takes} ${what} now`;
}

/** What its agent took by itself, in the agent's own words; "" where it said none. */
export const tookText = (q: Q): string => (q.answer ? "" : (q.closed?.text ?? ""));
export const canChange = (q: Q): boolean => !!tookText(q) && !q.closed?.final;
