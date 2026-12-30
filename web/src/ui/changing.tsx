// SPDX-License-Identifier: AGPL-3.0-only
// Under a question's card that stays while its agent makes the change asked for on it: that it's being
// changed, for how long, and Stop; or that nothing is heard from the agent (server/src/questionstays.ts).
import { createContext, useContext } from "react";
import type { Message, Task, TaskComment } from "../api.ts";
import { goesOn } from "../worklast.ts";
import { StopWork } from "./agentvoice.tsx";
import { Silent, WorkClock } from "./workclock.tsx";

/** The chat's messages and tasks, for a card that shows its agent's work. */
export const ChatWork = createContext<{ msgs: Message[]; tasks: Task[] }>({ msgs: [], tasks: [] });

export function Changing({ q, agentId }: { q: TaskComment; agentId: string }) {
  const { msgs, tasks } = useContext(ChatWork);
  const work = tasks.find((t) => t.id === q.taskId)?.work;
  const status = msgs.findLast((m) => m.authorId === agentId && goesOn(m));
  // from the person's answer on, not the time the task had before it
  const from = q.answer?.at ?? 0;
  const clock = work && from ? (work.since ? { worked: 0, since: Math.max(from, work.since) } : { worked: Math.max(0, (work.silent ?? from) - from), since: null }) : undefined;
  return (
    <div className="q-changing" data-changing={q.id} role="status">
      {work?.silent ? <Silent at={work.silent} /> : <span>Changing this</span>}
      <WorkClock c={clock} />
      {status && <StopWork m={status} />}
    </div>
  );
}
