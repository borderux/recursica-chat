// SPDX-License-Identifier: AGPL-3.0-only
// Who finished a done or cancelled task, and when: "Approved by @person-a, today at 11:43 AM"
// (taskfinished.ts), on its Board card and in its window, in place of its assignee.
import type { Task } from "../api.ts";
import { useStore } from "../store.tsx";
import { finishedWords } from "../taskfinished.ts";
import { LocalTime } from "./localtime.tsx";

export function FinishedBy({ t }: { t: Task }) {
  const { agent, who } = useStore();
  const f = t.finished;
  if (!f || (t.status !== "done" && t.status !== "cancelled")) return null;
  const name = f.by.type === "agent" ? (agent(f.by.id)?.name ?? f.by.name) : who(f.by.id);
  return (
    <span className="finished-by" data-finished={f.how}>
      {finishedWords(f, name)}, <LocalTime ms={f.at} iso={new Date(f.at).toISOString()} kind="time" />
    </span>
  );
}
