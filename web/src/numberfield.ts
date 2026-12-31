// SPDX-License-Identifier: AGPL-3.0-only
// A field for a whole number from the smallest to the largest (ui/numberfield.tsx; the server checks it again:
// server/src/questiongroups.ts, server/src/tasknumbers.ts). Pure, so the tests can run it.
export interface NumberLimits {
  min: number;
  max: number;
  after?: string;
}

/** What stands in the field after typing or pasting `next` over `was`: digits only, never over the largest; else `was`. */
export function numberTyped(l: NumberLimits, was: string, next: string): string {
  const t = next.trim();
  if (!t) return "";
  if (!/^\d+$/.test(t) || Number(t) > l.max) return was;
  return String(Number(t));
}
/** The number in the field, or undefined while it's empty or too small. */
export function numberIn(l: NumberLimits, text: string): number | undefined {
  const n = Number(text);
  return /^\d+$/.test(text) && n >= l.min && n <= l.max ? n : undefined;
}
export const numberNeed = (l: NumberLimits) => `Enter a number from ${l.min} to ${l.max}`;
