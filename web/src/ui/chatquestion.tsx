// SPDX-License-Identifier: AGPL-3.0-only
// An agent's question in the chat (the server: server/src/chatquestions.ts): under the agent's message,
// the question card (ui/questioncard.tsx) as its window shows it, live; a link to the card only where the card isn't here. Its buttons answer
// through the task's own route, so the chat and the card hold one answer: the first one counts, both
// show it, and the task leaves Needs you at once. A choice that waits for a note opens the note box; an
// open question gets the Answer box while its task needs its person. What shows is chatquestion.ts's.
import { useEffect, useState, type ReactNode } from "react";
import { api, type Agent, type Task } from "../api.ts";
import { useBus, useStore } from "../store.tsx";
import { Icon } from "./ui.tsx";
import { mergeComment, useTaskComments } from "./taskcomments.tsx";
import { QuestionCard } from "./questioncard.tsx";
import { AnswerBox, NoteBox } from "./answerboxes.tsx";
import { boardUrl, NO_FILTERS } from "../board.ts";
import { chatQuestionView, type ChatQuestionRef } from "../chatquestion.ts";
import { isClosed } from "../needsyou.ts";
import { onlyAsks } from "../questionsaid.ts";
import "../board.css";
import "../chatquestion.css";

/** A stopped task waits in Needs you for its button, not for an answer (ui/stoppedbox.tsx). */
const asking = (t?: Task): Task["status"] => (!t ? "cancelled" : t.stopped ? "todo" : t.status);

/** The task's status, live: from the chat's tasks, then each `task` event; undefined while it loads. */
function useTaskStatus(taskId: string, chatId: string): Task["status"] | undefined {
  const [status, setStatus] = useState<Task["status"] | undefined>(undefined);
  useEffect(() => {
    let on = true;
    api
      .get<{ tasks: Task[] }>(`/api/tasks?chat=${encodeURIComponent(chatId)}`)
      .then((r) => on && setStatus(asking(r.tasks.find((t) => t.id === taskId))))
      .catch(() => {});
    return () => {
      on = false;
    };
  }, [taskId, chatId]);
  useBus((e) => {
    if (e.type === "task" && e.task.id === taskId) setStatus(asking(e.task));
  });
  return status;
}

/** `said` is the message's text and `bubble` shows it: left out when it only asks what the card asks (questionsaid.ts). */
export function ChatQuestion({ q, chatId, agent, said, bubble, rows }: { q: ChatQuestionRef; chatId: string; agent: Agent; said: string; bubble: ReactNode; rows: ReactNode }) {
  const { go } = useStore();
  const { list, setList, load } = useTaskComments(q.taskId);
  // for an open question, and for one with buttons whose task is finished: it has nothing to answer any more
  const status = useTaskStatus(q.taskId, chatId);
  const view = chatQuestionView(q, list, status);
  const href = boardUrl({ ...NO_FILTERS, allDone: false }, q.taskId);
  const merge = (x: Parameters<typeof mergeComment>[1]) => setList((l) => mergeComment(l ?? [], x));
  const asked = view.kind === "question" || view.kind === "note" ? view.q : undefined;
  return (
    <>
    {!(asked && onlyAsks(said, asked)) && bubble}
    {rows}
    <div className="cq" data-chat-question={q.commentId ?? q.taskId}>
      {(view.kind === "gone" || view.kind === "none") && (
        <a
          className="cq-card"
          href={href}
          onClick={(e) => {
            e.preventDefault();
            go(href);
          }}
        >
          <Icon n="arrow" size="sm" />
          Open the card{q.title ? `: ${q.title}` : ""}
        </a>
      )}
      {view.kind === "question" && <QuestionCard key={view.q.id} q={view.q} name={agent.name} onAnswered={merge} reload={() => void load()} closed={isClosed(status)} />}
      {view.kind === "note" && isClosed(status) && <QuestionCard key={view.q.id} q={view.q} name={agent.name} onAnswered={merge} reload={() => void load()} closed />}
      {view.kind === "note" && !isClosed(status) && <NoteBox t={{ id: q.taskId }} q={view.q} name={agent.name} onPosted={merge} />}
      {view.kind === "open" && <AnswerBox t={{ id: q.taskId, chatId }} handle={agent.handle} name={agent.name} />}
      {view.kind === "gone" && <div className="small muted">The question isn't on the card any more.</div>}
    </div>
    </>
  );
}
