// SPDX-License-Identifier: AGPL-3.0-only
// Under a question's card that stays while its agent makes the change asked for on it: what the agent does, for
// how long, what for, and Stop; or that nothing is heard from the agent (server/src/questionstays.ts). The line at the top
// says the same (agentsnow.ts).
import { useContext } from "react";
import type { TaskComment } from "../api.ts";
import { changeNow } from "../agentsnow.ts";
import { goesOn } from "../worklast.ts";
import { StopWork } from "./agentvoice.tsx";
import { ChatWork } from "./chatwork.tsx";
import { Silent, WorkClock } from "./workclock.tsx";

export function Changing({ q, agentId }: { q: TaskComment; agentId: string }) {
  const { msgs, tasks } = useContext(ChatWork);
  const status = msgs.findLast((m) => m.authorId === agentId && goesOn(m));
  // their own message may stand above a tall card
  const asked = msgs.find((m) => m.meta?.answers?.commentId === q.id)?.body;
  const now = changeNow(q.answer?.at ?? 0, tasks.find((t) => t.id === q.taskId)?.work, status);
  return (
    <div className="q-changing" data-changing={q.id} role="status">
      {now.kind === "silent" ? <Silent at={now.clock!.silent!} /> : <span>{now.on}</span>}
      <WorkClock c={now.clock} />
      {status && <StopWork m={status} />}
      {asked && <span className="q-asked">{asked}</span>}
    </div>
  );
}
