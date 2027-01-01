// SPDX-License-Identifier: AGPL-3.0-only
// A task opened from the Board (screens/Board.tsx), in upstream's Modal over the board: its title,
// status, what it made (ui/taskresults.tsx), the time worked, its agent and plan group, and folded under "Details" the chat,
// plan, progress, last update, files and settings, built from the same parts as a task's row on the Tasks screen. The task's id lives in the board's address (?task=…), so Back
// closes it and a link opens it. Changing the status here is the board's own move. Its comments, live,
// are ui/taskcomments.tsx.
//
// Who changes the status (web/src/taskrules.ts; the server's rule: server/src/taskrules.ts): a task an
// agent runs is the agent's to move. Its window has no status menu: a person may only cancel it, with
// the "Cancel task" button at the bottom, and answer it when it needs them. When a question with
// choices waits on it, the window is that question's (ui/questionwindow.tsx): the question is its title, and
// nothing of the work shows but "Show the task", which opens the task's window as below. A task that is
// only a question has no other window. An answer leaves Needs input at once (the server:
// server/src/taskanswered.ts), and the window then says who answered what and that the agent is on it.
// The free-text Answer box shows only when the agent asked an open question. The record of what was asked
// and answered sits under the details (QuestionRecord), and the comments below it hold only comments.
// A task its agent stopped on a failure (ui/stoppedbox.tsx) says so in one plain sentence, then why,
// in full, with "Try again". A done or cancelled task shows who finished it and
// when in place of its assignee (ui/finishedby.tsx).
//
// Which tasks it shows: GET /api/tasks, the same rule as the board. A task the person can't see, or
// one that's gone or archived, shows "not found", and nothing of it.
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { api, type Task, type TaskComment } from "../api.ts";
import { useBus, useStore } from "../store.tsx";
import { AgentAv, Empty, Icon, Modal, UserAv, WorkingMark, ago, dayLabel } from "../ui/ui.tsx";
import { FileChips, TaskAttach, useTaskFiles } from "../ui/files.tsx";
import { TaskSettings } from "../ui/tasksettings.tsx";
import { TaskComments, isComment, mergeComment, useTaskComments } from "../ui/taskcomments.tsx";
import { QuestionCard, QuestionRecord } from "../ui/questioncard.tsx";
import { FinishedBy } from "../ui/finishedby.tsx";
import { TaskResults } from "../ui/taskresults.tsx";
import { RetryingBox, StoppedBox } from "../ui/stoppedbox.tsx";
import { isClosed, needsYouBox, noteOf, openQuestion, questionWindow } from "../needsyou.ts";
import { questionHeading } from "../questionsaid.ts";
import { QuestionWindow } from "../ui/questionwindow.tsx";
import { ArchiveTask } from "../ui/archivedtasks.tsx";
import { WhoAnswers } from "../ui/whoanswers.tsx";
import { AnswerBox, NoteBox } from "../ui/answerboxes.tsx";
import { useMyRoles } from "../ui/workroles.tsx";
import { mayAnswer } from "../workroles.ts";
import { lastLine, progressLine, showsWorking } from "../taskprogress.ts";
import { Silent, Turn, WorkClock } from "../ui/workclock.tsx";
import { WithTimes } from "../ui/localtime.tsx";
import { STATUS_LABELS, cardAgent, type Status } from "../board.ts";
import { isAgentRun, statusChoices } from "../taskrules.ts";
import { ChatAvatar, TaskBox, chatTitle } from "./Chats.tsx";
import { Renamable } from "../ui/planrename.tsx";
import { RENAME_TEXT } from "../planrename.ts";
import { PLAN_GROUP_WORD } from "../plangroupword.ts";
import { VersionList } from "../ui/groupversions.tsx";
import { TaskNumbers } from "../ui/tasknumbers.tsx";
import { PLAN_WORD } from "../planword.ts";

/** The status menu in the window of a person's task. A task an agent runs has none: only "Cancel task". */
export function StatusMenu({ t, label, className, onMove }: { t: Task; label: string; className: string; onMove: (s: Status) => void }) {
  const choices = statusChoices(t);
  return (
    <select
      className={"input sm " + className}
      value={t.status}
      disabled={!!t.archivedAt || choices.length < 2}
      aria-label={label}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => onMove(e.target.value as Status)}
    >
      {choices.map(([s, l]) => (
        <option key={s} value={s}>
          {l}
        </option>
      ))}
    </select>
  );
}

/**
 * The yellow box of a task that needs its person (needsyou.ts needsYouBox). A question with buttons
 * waiting on it: that question and its buttons; answered, the same question under "Answered by". An
 * answer that waits for a note: the note box. The Answer box only when the agent asked an open
 * question. While the comments load, nothing.
 */
function NeedsYouBox({ t, handle, name, comments, shown }: { t: Task; handle: string; name: string; comments: ReturnType<typeof useTaskComments>; shown: string[] }) {
  const { list, setList, load } = comments;
  // a question this person may answer first (work roles, ui/workroles.tsx)
  const myRoles = useMyRoles();
  const mine = (c: { workRoles?: string[] }) => mayAnswer(c, myRoles);
  const box = needsYouBox(list, mine);
  const q = box && "question" in box ? box.question : box && "note" in box ? box.note : undefined;
  const merge = (x: TaskComment) => setList((l) => mergeComment(l ?? [], x));
  if (box && "note" in box) return <NoteBox t={t} q={box.note} name={name} onPosted={merge} />;
  if (q) return <QuestionCard key={q.id} q={q} name={name} onAnswered={merge} reload={() => void load()} shown={shown} note={noteOf(list, q)?.body} />;
  if (!box) return null;
  return <AnswerBox t={t} handle={handle} name={name} />;
}

/**
 * A question waiting on a task that isn't an agent's task in Needs you (a person's own task, or an
 * agent's that asked while it works): its card, at the top of the window, the comments never hold it.
 */
function OpenQuestionBox({ t, name, comments, shown }: { t: Task; name: string; comments: ReturnType<typeof useTaskComments>; shown: string[] }) {
  const { list, setList, load } = comments;
  const myRoles = useMyRoles();
  const q = openQuestion(list, (c) => mayAnswer(c, myRoles));
  if (!q) return null;
  return <QuestionCard key={q.id} q={q} name={name} onAnswered={(x) => setList((l) => mergeComment(l ?? [], x))} reload={() => void load()} shown={shown} closed={isClosed(t.status)} />;
}

export function Who({ av, name }: { av: ReactNode; name: string }) {
  return (
    <span className="board-name">
      {av}
      <span>{name}</span>
    </span>
  );
}

/** Who a task is assigned to: an agent, a person, or anyone. */
export function Assignee({ t, size = 20 }: { t: Task; size?: number }) {
  const { agent, user, who } = useStore();
  if (t.assigneeType === "agent" && t.assigneeId) return <Who av={<AgentAv a={agent(t.assigneeId)} size={size} dot={false} />} name={agent(t.assigneeId)?.name ?? "An agent"} />;
  if (t.assigneeType === "user" && t.assigneeId) return <Who av={<UserAv u={user(t.assigneeId)} size={size} />} name={who(t.assigneeId)} />;
  return <span className="muted">Anyone</span>;
}

const FOCUSABLE = 'a[href], button:not([disabled]), select:not([disabled]), input:not([disabled]):not([type="hidden"]):not([hidden]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
/** Whether this overlay is the top one: a window opened from inside this one (a setting's history) sits over it. */
const isTop = (overlay: Element | null | undefined) => {
  const all = document.querySelectorAll(".overlay");
  return !!overlay && all[all.length - 1] === overlay;
};

export interface TaskModalProps {
  id: string;
  /** the task as the board has it, with a move on its way already applied; undefined when it isn't on the board */
  task?: Task;
  /** a move on its way to the server, for a task that isn't on the board */
  moving?: Status;
  plans: Record<string, string>;
  /** the plan group of the task's plan, when it's in one */
  planGroup?: { id: string; name: string };
  onMove: (t: Task, s: Status) => void;
  onClose: () => void;
  /** opened over a chat (ui/cardinchat.tsx): the Board's address for this task, in place of "Open in chat" */
  inChat?: (t: Task) => string;
}

export function TaskModal(props: TaskModalProps) {
  const { id } = props;
  const { agent, chat, go } = useStore();
  const files = useTaskFiles();
  const labelId = useId();
  const box = useRef<HTMLDivElement>(null);
  // "Cancel task" asks once more before it cancels
  const [cancelling, setCancelling] = useState(false);
  const comments = useTaskComments(id);
  // a question's window, until "Show the task" (ui/questionwindow.tsx)
  const [wholeTask, setWholeTask] = useState(false);
  const myRoles = useMyRoles();

  // the task from the same list as the board: also the one that says "not found"
  const [own, setOwn] = useState<Task | null | undefined>(undefined);
  const seq = useRef(0);
  const loadOwn = useCallback(() => {
    const n = ++seq.current;
    return api.get<{ tasks: Task[] }>("/api/tasks").then((r) => {
      if (n === seq.current) setOwn(r.tasks.find((t) => t.id === id) ?? null);
    });
  }, [id]);
  useEffect(() => {
    loadOwn().catch(() => {
      // the board says so when it can't load; here the task stays unknown
    });
  }, [loadOwn]);
  const later = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(later.current), []);
  const ownRef = useRef(own);
  ownRef.current = own;
  useBus((e) => {
    // reconnected (reconnect.ts): the task may have changed, or gone, while the connection was down
    if (e.type === "hello") loadOwn().catch(() => {});
    // a chat archived, or its members changed: the task may no longer be the person's to see
    if (e.type === "chat") {
      clearTimeout(later.current);
      later.current = window.setTimeout(() => loadOwn().catch(() => {}), 300);
    }
    if (e.type !== "task" || e.task.id !== id) return;
    if (e.task.archivedAt) setOwn(null);
    else if (ownRef.current) setOwn(e.task);
    else loadOwn().catch(() => {});
  });
  // the task left the board (hidden, archived, gone): ask again, rather than show the last copy
  const onBoard = !!props.task;
  const wasOnBoard = useRef(onBoard);
  useEffect(() => {
    if (wasOnBoard.current && !onBoard) loadOwn().catch(() => {});
    wasOnBoard.current = onBoard;
  }, [onBoard, loadOwn]);

  const t: Task | null | undefined = own === null ? null : (props.task ?? (own && props.moving ? { ...own, status: props.moving } : own));
  const status = t?.status;
  useEffect(() => setCancelling(false), [status]);

  // close: only when this is the top window, so Escape in a setting's history closes that alone
  const closeRef = useRef(props.onClose);
  closeRef.current = props.onClose;
  const close = useCallback(() => {
    const overlay = box.current?.closest(".modal")?.parentElement;
    if (overlay && !isTop(overlay)) return;
    closeRef.current();
  }, []);

  // upstream's Modal, made a labelled dialog that holds the focus, and gives it back to the card
  useEffect(() => {
    const dlg = box.current?.closest<HTMLElement>("[role=dialog]");
    const overlay = dlg?.parentElement;
    if (!dlg || !overlay) return;
    dlg.setAttribute("aria-labelledby", labelId);
    dlg.tabIndex = -1;
    dlg.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !isTop(overlay)) return;
      const list = [...dlg.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);
      const at = document.activeElement;
      if (!list.length) {
        e.preventDefault();
        dlg.focus();
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      if (e.shiftKey && (at === first || at === dlg || !dlg.contains(at))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (at === last || !dlg.contains(at))) {
        e.preventDefault();
        first.focus();
      }
    };
    const onFocus = (e: FocusEvent) => {
      if (isTop(overlay) && !dlg.contains(e.target as Node)) dlg.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("focusin", onFocus);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", onFocus);
      document.querySelector<HTMLElement>(`[data-task="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
    };
  }, [labelId, id]);

  if (t === undefined)
    return (
      <Modal title={<span id={labelId}>Task</span>} onClose={close} width={640}>
        <div className="bt" ref={box}>
          <div className="small muted">Loading...</div>
        </div>
      </Modal>
    );
  if (t === null)
    return (
      <Modal
        title={<span id={labelId}>Task not found</span>}
        onClose={close}
        width={640}
        footer={
          <>
            <span className="grow" />
            <button className="btn" onClick={close}>
              {props.inChat ? "Back to the chat" : "Back to the board"}
            </button>
          </>
        }
      >
        <div className="bt bt-missing" ref={box}>
          <Empty icon="alert">This task may have been deleted or archived, or it's in a chat you can't see.</Empty>
        </div>
      </Modal>
    );

  const c = chat(t.chatId);
  const aid = cardAgent(t, (x) => !!agent(x));
  const a = aid ? agent(aid) : undefined;
  // a finished task keeps its last line here, such as who approved it and when; its card on the board doesn't
  const line = progressLine(t) || lastLine(t);
  const plan = props.plans[t.planId] ?? "";
  const finished = t.status === "done" || t.status === "cancelled";
  const onward = props.inChat ? props.inChat(t) : `/chats/${t.chatId}`;
  const runner = isAgentRun(t) ? agent(t.assigneeId) : undefined;
  // a question waiting on the task: its title heads the window, and who may answer it acts next
  const waiting = t.status === "needs_you" && t.openQuestion ? t.openQuestion : null;
  const question = wholeTask ? null : questionWindow(t, comments.list, (q) => mayAnswer(q, myRoles));
  const asked = question && question !== "loading" ? question.q : undefined;
  const heading = (asked && questionHeading(asked)) || waiting?.title || t.title;
  const mayCancel = !question && isAgentRun(t) && !finished && !t.archivedAt;
  // the work behind the question, or what people wrote about it, one click away
  const note = asked && noteOf(comments.list, asked);
  const hasTask = !!asked && (!t.asks || !!comments.list?.some((x) => isComment(x) && !x.deleted && x.id !== note?.id));
  return (
    <Modal
      title={
        <span id={labelId}>
          {heading}
        </span>
      }
      onClose={close}
      width={640}
      footer={
        <>
          <a
            className="btn"
            href={onward}
            onClick={(e) => {
              e.preventDefault();
              go(onward);
            }}
          >
            <Icon n={props.inChat ? "layers" : "chat"} size="sm" />
            {props.inChat ? "Open the Board" : "Open in chat"}
          </a>
          <span className="grow" />
          {hasTask && (
            <button type="button" className="btn ghost" data-show-task onClick={() => setWholeTask(true)}>
              Show the task
            </button>
          )}
          {mayCancel &&
            (cancelling ? (
              <span className="bt-cancel" role="group" aria-label="Cancel this task?">
                <span className="small">Cancel this task?</span>
                <button
                  type="button"
                  className="btn danger"
                  onClick={() => {
                    setCancelling(false);
                    props.onMove(t, "cancelled");
                  }}
                >
                  Cancel task
                </button>
                <button type="button" className="btn" onClick={() => setCancelling(false)}>
                  Keep it
                </button>
              </span>
            ) : (
              <button type="button" className="btn" data-cancel-task onClick={() => setCancelling(true)}>
                Cancel task
              </button>
            ))}
          {!question && !t.archivedAt && !cancelling && <ArchiveTask t={t} onDone={close} />}
        </>
      }
    >
      <div className="bt" ref={box} data-open-task={t.id}>
        {question ? <QuestionWindow t={t} view={question} heading={heading} name={runner?.name ?? a?.name ?? "The agent"} comments={comments} files={files[t.id]} /> : (
        <>
        <div className="bt-status">
          <span className="todo board-box">
            <TaskBox t={t} />
          </span>
          {runner ? (
            <span className="bt-state" data-status={t.status}>
              {t.status === "cancelled" ? "Canceled" : (STATUS_LABELS.find(([x]) => x === t.status)?.[1] ?? t.status)}
            </span>
          ) : (
            <StatusMenu t={t} label="Status" className="bt-select" onMove={(s) => props.onMove(t, s)} />
          )}
          {!runner && t.status === "checking" && <span className="status working">Checking</span>}
          {!runner && t.status === "cancelled" && <span className="status off">Canceled</span>}
          {a && t.assigneeType === "agent" && <WorkingMark a={a} chatId={t.chatId} done={!showsWorking(t)} />}
        </div>
        {t.stopped ? <StoppedBox t={t} name={runner?.name ?? a?.name ?? "The agent"} /> : <RetryingBox t={t} name={runner?.name ?? a?.name ?? "the agent"} />}
        {t.stopped ? null : runner && t.status === "needs_you" ? (
          <NeedsYouBox key={t.id} t={t} handle={runner.handle} name={runner.name} comments={comments} shown={[heading, t.title]} />
        ) : (
          <OpenQuestionBox t={t} name={a?.name ?? "The agent"} comments={comments} shown={[heading, t.title]} />
        )}
        <TaskResults t={t} />
        {!!t.description && (
          <section className="bt-desc" aria-label="Description">
            <div className="bt-h">Description</div>
            <p className="bt-desc-text">{t.description}</p>
          </section>
        )}
        <dl className="bt-facts">
          {heading !== t.title && (
            <>
              <dt>Task</dt>
              <dd>{t.title}</dd>
            </>
          )}
          {t.work && (t.work.since || t.work.worked > 0) && (
            <>
              <dt>Time worked</dt>
              <dd>
                <WorkClock c={t.work} /> {t.work.silent && <Silent at={t.work.silent} />} {t.work.turn && <Turn />}
              </dd>
            </>
          )}
          {a ? (
            <>
              <dt>Agent</dt>
              <dd>
                <Who av={<AgentAv a={a} size={22} dot={false} />} name={a.name} />
              </dd>
            </>
          ) : (
            <>
              <dt>Assignee</dt>
              <dd>
                <Assignee t={t} size={22} />
              </dd>
            </>
          )}
          {props.planGroup && (
            <>
              <dt>{PLAN_GROUP_WORD}</dt>
              <dd>
                <Renamable name={props.planGroup.name} text={RENAME_TEXT.group} save={(name) => api.patch(`/api/plan-groups/${props.planGroup!.id}`, { name })} />
              </dd>
            </>
          )}
        </dl>
        <TaskNumbers taskId={t.id} chatId={t.chatId} />
        <details className="bt-more" data-task-details>
          <summary>Details</summary>
          <dl className="bt-facts">
            {line && (
              <>
                <dt>Progress</dt>
                <dd className="board-progress">
                  <WithTimes text={line} />
                </dd>
              </>
            )}
            {finished && t.finished && (
              <>
                <dt>{t.status === "done" ? "Finished" : "Canceled"}</dt>
                <dd>
                  <FinishedBy t={t} />
                </dd>
              </>
            )}
            {waiting && !finished && (
              <>
                <dt>Assignee</dt>
                <dd>
                  <WhoAnswers roles={waiting.roles} />
                </dd>
              </>
            )}
            <dt>Chat</dt>
            <dd>
              <span className="board-chat">
                {c && <ChatAvatar c={c} size={22} />}
                <span>{c ? chatTitle(c, agent) : "A chat"}</span>
              </span>
            </dd>
            <dt>{PLAN_WORD}</dt>
            <dd>
              {plan ? (
                <Renamable name={plan} text={RENAME_TEXT.plan} save={(title) => api.patch(`/api/plans/${t.planId}`, { title })} />
              ) : (
                <span className="muted">None</span>
              )}
            </dd>
            <dt>Updated</dt>
            <dd>
              {Date.now() - t.updatedAt < 60_000 ? "just now" : ago(t.updatedAt)}
              <span className="muted">, {dayLabel(t.updatedAt)}</span>
            </dd>
          </dl>
          <TaskSettings t={t} />
          <section className="bt-files" aria-label="Files">
            {!!files[t.id]?.length && (
              <>
                <div className="bt-h">Files</div>
                <FileChips files={files[t.id]} />
              </>
            )}
            <div>
              <TaskAttach taskId={t.id} />
            </div>
          </section>
        </details>
        <QuestionRecord list={comments.list} chatId={t.chatId} onAnswered={(x) => comments.setList((l) => mergeComment(l ?? [], x))} reload={() => void comments.load()} closed={finished} />
        <VersionList chatId={t.chatId} groupId={props.planGroup?.id} />
        <TaskComments t={t} comments={comments} asking={!!waiting || !!openQuestion(comments.list)} />
        </>
        )}
      </div>
    </Modal>
  );
}
