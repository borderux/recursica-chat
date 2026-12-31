// SPDX-License-Identifier: AGPL-3.0-only
// A question with a time limit (the server: server/src/questiontakes.ts): the line that counts down, and whether
// what was taken can be changed. Pure, so the tests can run it.
import type { TaskComment } from "./api.ts";
import { choiceText } from "./questionmenus.ts";
import { clockText } from "./workclock.ts";

type Q = Pick<TaskComment, "choices" | "takes" | "closed" | "answer">;

/** Whether its agent will take something by itself: nobody has begun to answer, and it's still open. */
export const counts = (q: Q): boolean => q.takes?.at !== undefined && !q.takes.begun && !q.closed && !q.answer;

/** Taking "Copyright notice" in 1m 45s: what is taken, and when. "" where nothing is. */
export function takingLine(q: Q, at: number): string {
  if (!counts(q)) return "";
  const names = (q.takes!.choices ?? (q.takes!.choice ? [q.takes!.choice] : [])).map((v) => q.choices?.find((c) => c.value === v)).filter((c) => !!c).map((c) => `"${choiceText(c!)}"`);
  const what = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "the recommended answers");
  // the last second stands for a whole one, so it never says 0s while time is left
  const left = Math.ceil((q.takes!.at! - at) / 1000) * 1000;
  return left > 0 ? `Taking ${what} in ${clockText(left)}` : `Taking ${what} now`;
}

/** What its agent took by itself, in the agent's own words; "" where it said none. */
export const tookText = (q: Q): string => (q.answer ? "" : (q.closed?.text ?? ""));
export const canChange = (q: Q): boolean => !!tookText(q) && !q.closed?.final;
