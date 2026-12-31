// SPDX-License-Identifier: AGPL-3.0-only
// Where a task's result opens (ui/taskresults.tsx). Pure, so the tests can run it.
import type { TaskResult } from "./api.ts";

/** The most links behind a step in the chat. */
export const LINKS_ON_STEP = 6;

export const resultHref = (r: Pick<TaskResult, "url" | "file">): string => r.url ?? `/api/files/${encodeURIComponent(r.file ?? "")}`;
