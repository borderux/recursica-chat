// SPDX-License-Identifier: AGPL-3.0-only
// A question on a task (the server: server/src/taskcomments.ts), on its Board card: what a waiting one
// needs, "Needs your approval" when it has an approve choice (the task's openApprovals), "Needs your
// answer" otherwise. The question itself, in the task's window and in the chat, is ui/questioncard.tsx.
// Once a person's answer moves the task on (server/src/taskanswered.ts), the card and the window say who
// answered what, and when, and that the agent is on it (AnsweredLine).
import type { Task } from "../api.ts";
import { Icon } from "./ui.tsx";
import { useStore } from "../store.tsx";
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
 * Who answered what, and when, and that the agent goes on: '@person-a answered "Approve" today at 8:44 PM.
 * Designer is on it.' Shown while the answer that moved the task on from Needs you stands (Task.answered).
 */
export function AnsweredLine({ t, agentName, className }: { t: Task; agentName?: string; className: string }) {
  const { user, who } = useStore();
  const a = t.answered;
  if (!a) return null;
  // as people are shown everywhere else: their @username, else their name
  const by = user(a.by.id) ? who(a.by.id) : a.by.name || "Someone";
  return (
    <div className={className} data-answered={t.id}>
      <Icon n="check" size="sm" />
      <span>
        {by} answered "{a.label}" <LocalTime ms={a.at} iso={new Date(a.at).toISOString()} kind="time" />. {agentName ? `${agentName} is on it.` : "The agent is on it."}
      </span>
    </div>
  );
}
