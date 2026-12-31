// SPDX-License-Identifier: AGPL-3.0-only
// Where a task's result opens (ui/taskresults.tsx). Pure, so the tests can run it.
import type { TaskResult } from "./api.ts";
import { helperHref, type StatusHelper } from "./agentvoice.ts";

/** The most links behind a step in the chat. */
export const LINKS_ON_STEP = 6;

export const resultHref = (r: Pick<TaskResult, "url" | "file">): string => r.url ?? `/api/files/${encodeURIComponent(r.file ?? "")}`;

export type Opens = { href: string } | { picture: string; name: string };
export const opened = (r: TaskResult): Opens => (r.url || r.file || !r.picture ? { href: resultHref(r) } : { picture: r.picture, name: r.name });

/** The link's words: a page that has only its wireframe so far says so. */
export const openText = (to: Opens): string => ("picture" in to && to.name.trim().toLowerCase() === "wireframe" ? "Open the wireframe" : "Open");
/** What a screen reader says: the words, then whose it is, such as "Open the wireframe, 3 Orders", so ten of them differ. */
export const openLabel = (to: Opens, h: Pick<StatusHelper, "name" | "number">): string => `${openText(to)}, ${h.number ? `${h.number} ` : ""}${h.name}`;

/**
 * What a finished row's "Open" opens: a page itself or its picture, never a file of its data; for a step, the one thing
 * it made. None when it made several, which have their names.
 */
export function opensMade(h: Pick<StatusHelper, "state" | "url" | "under">, results: readonly TaskResult[] = []): Opens | undefined {
  if (h.state !== "done") return undefined;
  const page = helperHref(h);
  if (h.under) {
    const r = results.find((x) => x.url) ?? results.find((x) => x.picture);
    return page ? { href: page } : r && opened({ ...r, file: undefined });
  }
  if (results.length > 1) return undefined;
  return results.length ? opened(results[0]) : page ? { href: page } : undefined;
}
