// SPDX-License-Identifier: AGPL-3.0-only
// Where a task's result opens (ui/taskresults.tsx). Pure, so the tests can run it.
import type { TaskResult } from "./api.ts";
import { helperHref, type StatusHelper } from "./agentvoice.ts";

/** The most links behind a step in the chat. */
export const LINKS_ON_STEP = 6;

export const resultHref = (r: Pick<TaskResult, "url" | "file">): string => r.url ?? `/api/files/${encodeURIComponent(r.file ?? "")}`;

export type Opens = { href: string } | { picture: string; name: string };
export const opened = (r: TaskResult): Opens => (r.url || r.file || !r.picture ? { href: resultHref(r) } : { picture: r.picture, name: r.name });

/** A result's name without its version: "Labels, version 2" is "Labels". */
const plainName = (name: string): string => name.replace(/, version \d+$/i, "").trim().toLowerCase();
/**
 * Each thing once, in its newest version. A thing made again stands beside the one before, the oldest first, and the
 * older ones say where the newest is; one whose word about that is gone is known by its name.
 */
export function newestOf(results: readonly TaskResult[]): TaskResult[] {
  const older = (r: TaskResult) => !!r.newestFile || (!!r.newest && results.some((x) => x !== r && x.url === r.newest));
  const now = results.filter((r) => !older(r)), left = now.length ? now : results;
  return left.filter((r, i) => !left.some((x, k) => k > i && plainName(x.name) === plainName(r.name)));
}

/** The link's words: a page that has only its wireframe so far says so. */
export const openText = (to: Opens): string => ("picture" in to && plainName(to.name) === "wireframe" ? "Open the wireframe" : "Open");
/** Words for a screen reader, which also hears that a link opens a new tab. */
export const saidOf = (to: Opens, words: string): string => ("href" in to ? `${words}, opens in a new tab` : words);
/** What a screen reader says: the words, then whose it is, such as "Open the wireframe, 3 Orders", so ten of them differ. */
export const openLabel = (to: Opens, h: Pick<StatusHelper, "name" | "number">): string => saidOf(to, `${openText(to)}, ${h.number ? `${h.number} ` : ""}${h.name}`);

/**
 * What a finished row's "Open" opens: a page itself or its picture, never a file of its data; for a step, the one thing
 * it made. Always the newest version. None when it made several things, which have their names.
 */
export function opensMade(h: Pick<StatusHelper, "state" | "url" | "under">, results: readonly TaskResult[] = []): Opens | undefined {
  if (h.state !== "done") return undefined;
  const page = helperHref(h), made = newestOf(results);
  if (h.under) {
    const r = made.findLast((x) => x.url) ?? made.findLast((x) => x.picture);
    return page ? { href: page } : r && opened({ ...r, file: undefined });
  }
  if (made.length > 1) return undefined;
  return made.length ? opened(made[0]) : page ? { href: page } : undefined;
}
