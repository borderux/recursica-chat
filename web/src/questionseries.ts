// SPDX-License-Identifier: AGPL-3.0-only
// Questions an agent asks one at a time (the server: server/src/questionseries.ts): which one shows,
// "2 of 5", and what an answered one says while the next is on its way. Pure, so the tests can run it.
import type { TaskComment } from "./api.ts";

/** The question that shows in a question's place: its series' latest one, itself without a series. */
export function shownInPlace(q: TaskComment, list: readonly TaskComment[]): TaskComment {
  if (!q.series) return q;
  const mine = list.filter((c) => c.series?.id === q.series!.id && !c.deleted && !!c.choices?.length);
  return mine.find((c) => !c.answer && !c.closed) ?? mine.reduce((a, c) => (c.series!.at > a.series!.at ? c : a), q);
}

/** "2 of 5"; "" for a question alone. */
export const seriesWords = (q: Pick<TaskComment, "series">): string => (q.series && q.series.of > 1 ? `${q.series.at} of ${q.series.of}` : "");

/** Under an answer with more to come: the next question is on its way, to this place. "" otherwise. */
export function nextWords(q: Pick<TaskComment, "series" | "answer" | "choices">): string {
  if (!q.series || !q.answer || q.series.at >= q.series.of) return "";
  if (q.choices?.find((c) => c.value === q.answer!.choice)?.ends) return "";
  return `Your answer is kept. Question ${q.series.at + 1} of ${q.series.of} comes here next.`;
}

/** A spot as CSS percentages, a little larger than what it marks, inside the picture. */
export function spotBox(s: { x: number; y: number; w: number; h: number }, pad = 0.008): { left: string; top: string; width: string; height: string } {
  const pct = (v: number) => `${Math.round(v * 10000) / 100}%`;
  const [l, t] = [Math.max(0, s.x - pad), Math.max(0, s.y - pad)];
  const [r, b] = [Math.min(1, s.x + s.w + pad), Math.min(1, s.y + s.h + pad)];
  return { left: pct(l), top: pct(t), width: pct(r - l), height: pct(b - t) };
}
