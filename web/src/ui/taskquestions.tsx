// SPDX-License-Identifier: AGPL-3.0-only
// A question on a task (the server: server/src/taskcomments.ts): a comment with 2 to 6 choices, which
// a service asks for the agent it drives. In the task's window (ui/taskcomments.tsx) it shows one button
// per choice; a click answers it at once, with no confirmation, as a comment from the person. Once
// answered, the buttons stay, turned off, under "Answered by <name>: <label>". If someone answered first,
// the server's reason shows and the list reloads. The Board card says what a waiting one needs: "Needs your
// approval" when it has an approve choice (the task's openApprovals), "Needs your answer" otherwise.
// A question for some work roles shows "For: ..." above its buttons, and a person who holds none of them
// sees the server's refusal under the buttons (ui/workroles.tsx).
// Once a person's answer moves the task on (server/src/taskanswered.ts), the card and the window say who
// answered what, and when, and that the agent is on it (AnsweredLine).
import { useState } from "react";
import { api, ApiError, type Task, type TaskComment } from "../api.ts";
import { useStore } from "../store.tsx";
import { Icon } from "./ui.tsx";
import { QuestionFor } from "./workroles.tsx";
import { LocalTime } from "./localtime.tsx";
import "../taskquestions.css";

/** Whether a question on the task waits for an answer. */
export const hasOpenQuestion = (t: Task) => (t.openQuestions ?? 0) > 0;

/** What a waiting question needs from people, in words for a Board card's label; "" when none waits. */
export function questionNeed(t: Task): string {
  if (!hasOpenQuestion(t)) return "";
  return (t.openApprovals ?? 0) > 0 ? "Needs your approval" : "Needs your answer";
}

/** The label on a Board card while a question waits: one label that says what's needed. */
export function QuestionMark({ t }: { t: Task }) {
  const need = questionNeed(t);
  if (!need) return null;
  const n = t.openQuestions ?? 0;
  const label = n === 1 ? "A question waits for an answer" : `${n} questions wait for an answer`;
  return (
    <span className="status waiting tq-mark" title={label}>
      {need}
    </span>
  );
}

/**
 * Who answered what, and when, and that the agent goes on: 'Person A answered "Approve" today at 8:44 PM.
 * Designer is on it.' Shown while the answer that moved the task on from Needs you stands (Task.answered).
 */
export function AnsweredLine({ t, agentName, className }: { t: Task; agentName?: string; className: string }) {
  const a = t.answered;
  if (!a) return null;
  return (
    <div className={className} data-answered={t.id}>
      <Icon n="check" size="sm" />
      <span>
        {a.by.name || "Someone"} answered "{a.label}" <LocalTime ms={a.at} iso={new Date(a.at).toISOString()} kind="time" />. {agentName ? `${agentName} is on it.` : "The agent is on it."}
      </span>
    </div>
  );
}

/** A question's buttons, under its text. `onAnswered` takes the new answer; `reload` fetches the list again. */
export function QuestionChoices({ c, onAnswered, reload }: { c: TaskComment; onAnswered: (a: TaskComment) => void; reload: () => void }) {
  const { user, who, fail } = useStore();
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState("");
  const choices = c.choices ?? [];
  const ans = c.answer ?? null;
  const pick = (value: string) => {
    if (busy || ans) return;
    setBusy(true);
    api
      .post<{ comment: TaskComment }>(`/api/tasks/${c.taskId}/comments/${c.id}/answer`, { choice: value })
      .then((r) => {
        onAnswered(r.comment);
        // the question's own event follows over the socket; show the answer now
        onAnswered({ ...c, answer: { by: r.comment.author, choice: value, at: r.comment.createdAt } });
      })
      .catch((e) => {
        // not one of the question's roles: the reason shows here, where they answered
        if (e instanceof ApiError && e.status === 403) return setRefused(e.message);
        fail(e);
        // answered already, or gone: show what the server has now
        if (e instanceof ApiError) reload();
      })
      .finally(() => setBusy(false));
  };
  const byName = ans ? (ans.by.type === "user" && user(ans.by.id) ? who(ans.by.id) : ans.by.name || "someone") : "";
  const chosen = ans ? (choices.find((x) => x.value === ans.choice)?.label ?? ans.choice) : "";
  return (
    <div className="tq" data-question={c.id}>
      <QuestionFor c={c} />
      <div className="tq-choices" role="group" aria-label="Choices">
        {choices.map((x) => {
          const mine = ans?.choice === x.value;
          return (
            <button key={x.value} type="button" className={"btn sm tq-btn" + (mine ? " tq-chosen" : "")} data-choice={x.value} disabled={busy || !!ans} aria-pressed={ans ? mine : undefined} onClick={() => pick(x.value)}>
              {mine && <Icon n="check" size="sm" />}
              {x.label}
            </button>
          );
        })}
      </div>
      <div className="small tq-state" aria-live="polite">
        {ans ? (
          <>
            Answered by <b>{byName}</b>: {chosen}
          </>
        ) : (
          <span className="muted">Pick one to answer. The answer can't be changed.</span>
        )}
      </div>
      {refused && !ans && (
        <div className="small wr-refused" role="alert">
          {refused}
        </div>
      )}
    </div>
  );
}
