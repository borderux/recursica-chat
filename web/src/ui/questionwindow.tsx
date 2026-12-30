// SPDX-License-Identifier: AGPL-3.0-only
// A question's own window over the Board and over the chat (screens/BoardTask.tsx, whose title is the
// question): what it needs and who may answer it, the question's card, and the files on it. None of the
// rows of a task's window: a question is no piece of work. When it shows is needsyou.ts questionWindow's.
import type { Task, TaskComment } from "../api.ts";
import { mergeComment, type useTaskComments } from "./taskcomments.tsx";
import { FileChips, type useTaskFiles } from "./files.tsx";
import { QuestionCard } from "./questioncard.tsx";
import { NoteBox } from "./answerboxes.tsx";
import { WhoAnswers } from "./whoanswers.tsx";
import { STATUS_LABELS } from "../board.ts";
import { isClosed, noteOf, type QuestionShown } from "../needsyou.ts";

const NEEDS = STATUS_LABELS.find(([s]) => s === "needs_you")![1];

export function QuestionWindow({ t, view, heading, name, comments, files }: { t: Task; view: QuestionShown; heading: string; name: string; comments: ReturnType<typeof useTaskComments>; files?: ReturnType<typeof useTaskFiles>[string] }) {
  const q = view === "loading" ? undefined : view.q;
  const note = view !== "loading" && view.note;
  const merge = (x: TaskComment) => comments.setList((l) => mergeComment(l ?? [], x));
  const lapsed = !!q?.closed; // its agent went on without an answer (questionclosed.ts)
  const waits = q ? (!q.answer && !lapsed) || note : t.status === "needs_you";
  const closed = waits && isClosed(t.status);
  return (
    <>
      <div className="bt-status" data-question-window={q?.id ?? ""}>
        <span className="bt-state" data-status={closed || lapsed ? t.status : waits ? "needs_you" : "answered"}>
          {closed || lapsed ? "Closed" : waits ? NEEDS : "Answered"}
        </span>
        {waits && !closed && <WhoAnswers roles={q?.workRoles ?? t.openQuestion?.roles ?? []} />}
      </div>
      {q && (note && !closed ? <NoteBox t={t} q={q} name={name} onPosted={merge} /> : <QuestionCard key={q.id} q={q} name={name} onAnswered={merge} reload={() => void comments.load()} shown={[heading]} note={noteOf(comments.list, q)?.body} closed={closed} />)}
      {!!files?.length && (
        <section className="bt-files" aria-label="Files">
          <FileChips files={files} />
        </section>
      )}
    </>
  );
}
