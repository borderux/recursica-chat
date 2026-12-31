// SPDX-License-Identifier: AGPL-3.0-only
// A task list in the chat: its open tasks first, the finished ones as one line, such as "2 done", that
// opens them. "Archive" sits in the menu with the three dots (plancard.css).
import { useState } from "react";
import { api, type Message, type Task } from "../api.ts";
import { boardOf } from "../board.ts";
import { finishedLine, planSteps } from "../plansteps.ts";
import { PLAN_WORD, planWord } from "../planword.ts";
import { TaskBox } from "../screens/Chats.tsx";
import { useStore } from "../store.tsx";
import { asks } from "../questionlink.ts";
import { NeedsAnswer } from "./questionlink.tsx";
import { progressLine, showsWorking } from "../taskprogress.ts";
import { agentRunNote, personMoves } from "../taskrules.ts";
import { WithTimes } from "./localtime.tsx";
import { Silent, Turn, WorkClock } from "./workclock.tsx";
import { MoreMenu } from "./moremenu.tsx";
import { AgentAv, Icon, UserAv, WorkingMark } from "./ui.tsx";
import "../plancard.css";

export function PlanCard({ m }: { m: Message }) {
  const { fail, go } = useStore();
  const [all, setAll] = useState(false);
  const steps: Task[] = m.meta.steps ?? [];
  const { open, finished } = planSteps(steps);
  const planId: string = m.meta.planId ?? "";
  const archived = steps.length > 0 && steps.every((s) => s.archivedAt);
  const archive = () => api.post(`/api/plans/${planId}/${archived ? "restore" : "archive"}`, {}).catch(fail);
  return (
    <div className="card plan-card">
      <div className="card-h">
        <span className="plan-t">{m.body || PLAN_WORD}</span>
        {planId && <MoreMenu label={archived ? `Restore ${planWord}` : `Archive ${planWord}`} icon={archived ? "refresh" : "box"} onPick={archive} />}
      </div>
      <div className="card-b">
        {open.length > 0 && <ul className="todo">{open.map((t) => <Step key={t.id} t={t} chatId={m.chatId} />)}</ul>}
        {finished.length > 0 && (
          <button type="button" className="plan-done" aria-expanded={all} onClick={() => setAll((v) => !v)}>
            <Icon n="check" size="sm" />
            {finishedLine(finished)}
            <Icon n={all ? "down" : "right"} size="sm" />
          </button>
        )}
        {all && <ul className="todo">{finished.map((t) => <Step key={t.id} t={t} chatId={m.chatId} />)}</ul>}
      </div>
      <div className="card-f">
        <button className="btn sm ghost" onClick={() => go(boardOf(m.chatId))}>
          Open tasks
          <Icon n="right" size="sm" />
        </button>
      </div>
    </div>
  );
}

function Step({ t, chatId }: { t: Task; chatId: string }) {
  const { agent, user, fail } = useStore();
  const toggle = () => api.patch(`/api/tasks/${t.id}`, { status: t.status === "done" ? "todo" : "done" }).catch(fail);
  return (
    <li>
      {personMoves(t) ? (
        <TaskBox t={t} onToggle={toggle} />
      ) : (
        <span title={agentRunNote(agent(t.assigneeId)?.name ?? "An agent")} aria-disabled="true">
          <TaskBox t={t} />
        </span>
      )}
      <span className={"plan-text" + (t.status === "done" || t.status === "cancelled" ? " done-t" : "")}>
        {t.title}
        {asks(t) ? <NeedsAnswer t={t} /> : progressLine(t) && <span className="task-progress"><WithTimes text={progressLine(t)} /></span>} {t.work?.silent && <Silent at={t.work.silent} />} {t.work?.turn && !progressLine(t) && <Turn />}
      </span>
      <span className="who">
        <WorkClock c={t.work} />
        {t.status === "needs_you" && <Icon n="lock" size="sm" className="muted" />}
        {t.assigneeType === "agent" && <WorkingMark a={agent(t.assigneeId)} chatId={chatId} done={!showsWorking(t)} />}
        {t.assigneeType === "agent" && <AgentAv a={agent(t.assigneeId)} size={28} dot={false} />}
        {t.assigneeType === "user" && <UserAv u={user(t.assigneeId)} size={28} />}
      </span>
    </li>
  );
}
