// SPDX-License-Identifier: AGPL-3.0-only
// An agent's question in the chat (the server: server/src/chatquestions.ts): under the agent's message,
// the question card (ui/questioncard.tsx) as its window shows it, live; and once it's answered the question whole, without
// what can't be used any more (ui/answersinchat.tsx). Its buttons answer
// through the task's own route, so the chat and the card hold one answer: the first one counts, both
// show it, and the task leaves Needs you at once. A choice that waits for a note opens the note box; an
// open question gets the Answer box while its task needs its person. What shows is chatquestion.ts's.
import { useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, type Agent, type Task } from "../api.ts";
import { useBus } from "../store.tsx";
import { mergeComment, useTaskComments } from "./taskcomments.tsx";
import { QuestionCard } from "./questioncard.tsx";
import { TookBubble } from "./questiontakes.tsx";
import { tookText } from "../questiontakes.ts";
import { ChangePick } from "./questionpick.tsx";
import { AnswersInChat, AskedBubble } from "./answersinchat.tsx";
import { ChosenLine } from "./answersentence.tsx";
import { ChatWork } from "./chatwork.tsx";
import { MessageCard } from "./messagecard.tsx";
import { closedInChat, newerBelow } from "../questionclosed.ts";
import { Newest } from "./questionclosed.tsx";
import { Changing } from "./changing.tsx";
import { AnswerBox, NoteBox } from "./answerboxes.tsx";
import { staysFor, chatQuestionView, questionOf, type ChatQuestionRef } from "../chatquestion.ts";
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
export function ChatQuestion({ q, chatId, agent, said, bubble, rows, changing }: { changing: boolean; q: ChatQuestionRef; chatId: string; agent: Agent; said: string; bubble: ReactNode; rows: ReactNode }) {
  const { list, setList, load } = useTaskComments(q.taskId);
  // for an open question, and for one with buttons whose task is finished: it has nothing to answer any more
  const status = useTaskStatus(q.taskId, chatId);
  const merge = (x: Parameters<typeof mergeComment>[1]) => setList((l) => mergeComment(l ?? [], x));
  const answers = useContext(AnswersInChat);
  const { msgs } = useContext(ChatWork);
  const view = chatQuestionView(q, list, status, useMemo(() => new Set(msgs.map((m) => questionOf(m.meta)?.commentId).filter((x) => !!x) as string[]), [msgs]));
  // its agent makes the change asked for on it: the card stays, out of use (server/src/questionstays.ts)
  const held = view.kind === "question" && staysFor(view.q, list, status, changing);
  const asked = view.kind === "question" || view.kind === "note" ? view.q : undefined;
  const over = isClosed(status);
  // a message with small buttons, not a card: nothing waits for it (server/src/questionmessage.ts)
  if (view.kind === "question" && view.q.asMessage)
    return (
      <>
        {rows}
        <MessageCard key={view.q.id} q={view.q} said={onlyAsks(said, view.q) ? null : bubble} onAnswered={merge} reload={() => void load()} />
      </>
    );
  // answered, or nobody can answer it any more: the question stays whole, and only what can't be used is gone
  if (asked && ((view.kind === "question" && ((!!asked.answer && !held) || !!asked.closed || (over && !asked.optional && !asked.takes?.reopened))) || (view.kind === "note" && over))) {
    const took = !!tookText(asked);
    return (
      <>
        {rows}
        <AskedBubble q={asked} said={onlyAsks(said, asked) ? null : bubble} />
        {/* an answer from before answers stood in the chat as the person's own message */}
        {asked.answer && !answers.has(asked.id) && (
          <p className="small asked-line" data-answered-by={asked.answer.choice}>
            <ChosenLine q={asked} />
          </p>
        )}
        {asked.answer && asked.pick && (
          <div className="cq">
            <ChangePick q={asked} onAnswered={merge} reload={() => void load()} />
          </div>
        )}
        {took && <TookBubble q={asked} onChanged={merge} reload={() => void load()} />}
        {!asked.answer && !took && (
          <p className="small asked-line" role="status" data-closed-question={asked.id}>
            <Newest q={asked} chatId={chatId} text={closedInChat(asked, newerBelow(asked, list, msgs))} />
          </p>
        )}
      </>
    );
  }
  return (
    <>
    {!(asked && onlyAsks(said, asked)) && bubble}
    {rows}
    <div className="cq" data-chat-question={q.commentId ?? q.taskId}>
      {view.kind === "question" && (
        <fieldset className="q-hold" disabled={held}>
          <QuestionCard key={view.q.id} q={held ? { ...view.q, answer: null } : view.q} name={agent.name} onAnswered={merge} reload={() => void load()} closed={over && !view.q.optional && !view.q.takes?.reopened} />
        </fieldset>
      )}
      {held && <Changing q={view.q} agentId={agent.id} />}
      {view.kind === "note" && !isClosed(status) && <NoteBox t={{ id: q.taskId }} q={view.q} name={agent.name} onPosted={merge} />}
      {view.kind === "open" && <AnswerBox t={{ id: q.taskId, chatId }} handle={agent.handle} name={agent.name} />}
      {view.kind === "gone" && <div className="small muted" data-question-gone>This question isn't open any more.</div>}
    </div>
    </>
  );
}
