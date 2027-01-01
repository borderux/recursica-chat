// SPDX-License-Identifier: AGPL-3.0-only
// The list of pages on a card (server/src/pagelist.ts): its count and what stands below what. Pure, so the tests can run it.
import type { ListedPage } from "./api.ts";
import { pageNumbers } from "./pagenumbers.ts";

export interface PageRow {
  page: ListedPage;
  /** "1.2"; "" for a removed one. */
  number: string;
  below: PageRow[];
}

/** The pages as they stand below each other, with their numbers. */
export function pageRows(pages: readonly ListedPage[]): PageRow[] {
  const numbers = pageNumbers(pages.map((p) => ({ level: p.level, gone: p.mark === "removed" })));
  const top: PageRow[] = [];
  const open: PageRow[] = [];
  pages.forEach((page, i) => {
    const depth = Math.min(page.level - 1, open.length);
    const row = { page, number: numbers[i], below: [] };
    (depth ? open[depth - 1].below : top).push(row);
    open.splice(depth, open.length, row);
  });
  return top;
}

/** "8 screens": one that opens as a dialog counts too, since it's designed like any other; a removed one doesn't. */
export function pageCount(pages: readonly ListedPage[]): string {
  const n = pages.filter((p) => p.mark !== "removed").length;
  return `${n} ${n === 1 ? "screen" : "screens"}`;
}

/** What a new page can open from. */
export const opensFrom = (pages: readonly ListedPage[]): ListedPage[] => pages.filter((p) => !p.dialog && p.mark !== "removed" && p.level < 3);
