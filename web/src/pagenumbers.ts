// SPDX-License-Identifier: AGPL-3.0-only
// The numbers of pages that stand below each other, 1, 1.1 and 1.1.1: the same wherever the pages are listed. Pure, so
// the tests can run it.

/** Each page's number by its level, from 1; "" for a dialog and for one that is gone, and none is left out for them. None has one when none has a level. */
export function pageNumbers(pages: readonly { level?: number; dialog?: boolean; gone?: boolean }[]): string[] {
  if (!pages.some((p) => p.level)) return pages.map(() => "");
  const counts: number[] = [];
  return pages.map((p) => {
    if (p.gone || p.dialog) return "";
    // never deeper than one below the page above it
    const depth = Math.min(Math.max(p.level ?? 1, 1), counts.length + 1);
    counts.length = Math.max(counts.length, depth);
    counts[depth - 1] = (counts[depth - 1] ?? 0) + 1;
    counts.length = depth;
    return counts.join(".");
  });
}
