// SPDX-License-Identifier: AGPL-3.0-only
// Where a task's result opens (ui/taskresults.tsx). Pure, so the tests can run it.
import type { TaskResult } from "./api.ts";
import { helperHref, type StatusHelper } from "./agentvoice.ts";

/** The most links behind a step in the chat. */
export const LINKS_ON_STEP = 6;

export const resultHref = (r: Pick<TaskResult, "url" | "file">): string => r.url ?? `/api/files/${encodeURIComponent(r.file ?? "")}`;

export type Opens = { href: string } | { picture: string };
export const opened = (r: TaskResult): Opens => (r.url || r.file || !r.picture ? { href: resultHref(r) } : { picture: r.picture });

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
