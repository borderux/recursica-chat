// SPDX-License-Identifier: AGPL-3.0-only
// What a task card shows in place while the task runs (server/src/taskprogress.ts).

import { withoutMinutes } from "./workclock.ts";

/** The progress line to show under a task's title: none once the task is done or cancelled, and no minutes, which the task's clock says. */
export const progressLine = (t: { status: string; progress?: string }) => (t.status === "done" || t.status === "cancelled" ? "" : withoutMinutes((t.progress ?? "").trim()));

/**
 * The line a finished task's own window shows: the agent's last progress line, such as who approved it
 * and when ("Approved in v2 by Person A, {time:…}"). The board's cards leave it out (progressLine).
 */
export const lastLine = (t: { status: string; progress?: string }) => (t.status === "done" || t.status === "cancelled" ? (t.progress ?? "").trim() : "");

/** Whether a task shows the live "Working" mark: only a task at "working", never one that waits its turn. */
export const showsWorking = (t: { status: string }) => t.status === "working";
