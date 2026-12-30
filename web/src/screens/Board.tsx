// SPDX-License-Identifier: AGPL-3.0-only
// Board: the tasks of every chat a person may see, in columns by status (web/src/board.ts; the data:
// GET /api/board, server/src/board.ts). The filters live in the address, so a filtered board can be
// bookmarked, and back and forward work. A card opens its task in a window over the board
// (screens/BoardTask.tsx), with ?task=… in the address. A card is for reading at a glance: its title, one
// label for what it needs from people, its progress, its plan group (or its plan, when it's in none), so a
// title needn't say it, its assignee, when it changed and its comments, and its chat unless the board is
// filtered to one chat (two chats' cards can share a title). It has no
// status control: a task moves only by the status in its open task, through PATCH /api/tasks/:id like
// the Tasks screen: it moves at once, and goes back if the server says no. Its settings, chat and plan
// show in the open task too.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Task } from "../api.ts";
import { useBus, useStore } from "../store.tsx";
import { AgentAv, Empty, Icon, Modal, WorkingMark, ago, dayLabel } from "../ui/ui.tsx";
import { progressLine, showsWorking } from "../taskprogress.ts";
import { Silent, Turn, WorkClock } from "../ui/workclock.tsx";
import { COLUMNS, NO_FILTERS, PLAN_MENU_TEXT, boardUrl, cardAgent, cardPlan, filterCount, groupOfTask, planMenu, readQuery, readTask, shownColumns, writeQuery, type BoardQuery, type PlanGroupInfo, type PlanInfo, type Status } from "../board.ts";
import { workOrder } from "../boardorder.ts";
import { ArchivedTasksButton } from "../ui/archivedtasks.tsx";
import { BoardTabs } from "../ui/boardtabs.tsx";
import { useNarrow } from "../phone.ts";
import { PlanMenu, PlanSelect } from "../ui/planmenu.tsx";
import { ChatAvatar, TaskBox, chatTitle } from "./Chats.tsx";
import { CommentCount } from "../ui/taskcomments.tsx";
import { AnsweredLine, QuestionMark, questionNeed } from "../ui/taskquestions.tsx";
import { FinishedBy } from "../ui/finishedby.tsx";
import { StoppedMark, WaitingMark } from "../ui/stoppedbox.tsx";
import { WhoAnswers } from "../ui/whoanswers.tsx";
import { Assignee, TaskModal, Who } from "./BoardTask.tsx";
import { friendlyTime } from "../localtime.ts";
import { WithTimes } from "../ui/localtime.tsx";
import { ADD_TASK, NewTaskModal } from "./NewTask.tsx";
import { planWord } from "../planword.ts";
import "../board.css";

interface BoardData {
  tasks: Task[];
  plans: Record<string, string>;
  planInfo?: Record<string, PlanInfo>;
  planGroups?: PlanGroupInfo[];
  options: { agents: string[]; chats: string[]; people: string[]; plans: string[] };
  doneSince: number;
  doneHidden: number;
}

export function BoardScreen({ search }: { search: string }) {
  const { go, fail } = useStore();
  // a phone and a tablet have the columns as tabs, so an address's column only says which one opens
  const narrow = useNarrow();
  const asked = readQuery(search);
  const q = narrow ? { ...asked, column: "" as const } : asked;
  const qs = writeQuery(q);
  const taskId = readTask(search);
  const [data, setData] = useState<BoardData | null>(null);
  // moves on their way to the server: shown at once, dropped again if the server refuses
  const [moving, setMoving] = useState<Record<string, Status>>({});
  const [sheet, setSheet] = useState(false);
  // the add-a-task form (NewTask.tsx), and the button that opened it, which gets the focus back
  const [adding, setAdding] = useState(false);
  const addButton = useRef<HTMLButtonElement | null>(null);
  const closeAdd = () => {
    setAdding(false);
    requestAnimationFrame(() => addButton.current?.focus());
  };
  const addTaskButton = (
    <button
      ref={addButton}
      type="button"
      className="btn icon ghost sm board-add"
      aria-label={ADD_TASK}
      data-tip={ADD_TASK}
      onClick={() => setAdding(true)}
    >
      <Icon n="plus" size="sm" />
    </button>
  );

  // only the latest load lands: an older answer (other filters, or from before a move) never overwrites it
  const seq = useRef(0);
  const load = useCallback(() => {
    const n = ++seq.current;
    return api.get<BoardData>(`/api/board${qs}`).then((d) => {
      if (n === seq.current) setData(d);
    });
  }, [qs]);
  useEffect(() => {
    load().catch(fail);
  }, [load, fail]);
  const later = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(later.current), []);
  useBus((e) => {
    // reconnected (reconnect.ts): catch up on what changed while the connection was down
    if (e.type === "hello") load().catch(() => {});
    // a plan joined a plan group, or a plan group or a plan was renamed (server/src/plangroups.ts, planrenames.ts)
    if (e.type === "plan_group" || (e.type === "message_updated" && e.message.kind === "plan" && data && e.message.body !== data.plans[String(e.message.meta?.planId ?? "")])) {
      clearTimeout(later.current);
      later.current = window.setTimeout(() => load().catch(() => {}), 300);
      return;
    }
    if (e.type !== "task") return;
    // the card changes in place at once; a reload a moment later brings new cards, and applies the filters
    setData((d) => d && { ...d, tasks: e.task.archivedAt ? d.tasks.filter((t) => t.id !== e.task.id) : d.tasks.map((t) => (t.id === e.task.id ? e.task : t)) });
    clearTimeout(later.current);
    later.current = window.setTimeout(() => load().catch(() => {}), 300);
  });

  const setQuery = (patch: Partial<BoardQuery>) => go(boardUrl({ ...q, ...patch }));
  // a task opens as a step in the history, marked as the board's own, so closing it is Back
  const openTask = (id: string) => {
    go(boardUrl(q, id));
    history.replaceState({ boardTask: true }, "", location.href);
  };
  const closing = useRef(false);
  useEffect(() => {
    closing.current = false;
  }, [taskId]);
  const closeTask = () => {
    if (closing.current) return;
    closing.current = true;
    if (history.state?.boardTask) history.back();
    else go(boardUrl(q), true); // opened from a link: the board takes its place
  };
  const move = (t: Task, status: Status) => {
    if (status === t.status || t.archivedAt) return;
    setMoving((m) => ({ ...m, [t.id]: status }));
    api
      .patch<{ task: Task }>(`/api/tasks/${t.id}`, { status })
      .then((r) => setData((d) => d && { ...d, tasks: d.tasks.map((x) => (x.id === r.task.id ? r.task : x)) }))
      .catch((x) => {
        fail(x);
        load().catch(() => {});
      })
      .finally(() =>
        setMoving((m) => {
          const { [t.id]: _gone, ...rest } = m;
          return rest;
        }),
      );
  };

  const tasks = (data?.tasks ?? []).map((t) => (moving[t.id] ? { ...t, status: moving[t.id] } : t));
  const n = filterCount(q);
  const cols = useRef<HTMLDivElement>(null);
  const opened = tasks.find((t) => t.id === taskId);

  return (
    <div className="board-screen">
      <div className="board-top">
        <h2>Board</h2>
        <div className="board-filters">
          <FilterMenus q={q} data={data} onChange={setQuery} />
          {n > 0 && (
            <button className="btn sm ghost" onClick={() => setQuery(NO_FILTERS)}>
              <Icon n="x" size="sm" />
              Show everything
            </button>
          )}
        </div>
        {n > 0 && (
          <button className="btn sm ghost board-all" onClick={() => setQuery(NO_FILTERS)}>
            <Icon n="x" size="sm" />
            Show everything
          </button>
        )}
        <button className={"btn sm board-filter-btn" + (n ? " on" : "")} onClick={() => setSheet(true)} aria-haspopup="dialog">
          <Icon n="filter" size="sm" />
          Filters{n ? ` (${n})` : ""}
        </button>
        <ArchivedTasksButton chatId={q.chat} />
      </div>
      {data && !data.tasks.length && !n && !data.doneHidden ? (
        <div className="big-empty board-empty">
          <Empty icon="board">No tasks yet. Agents add them when they post a {planWord}, and you can add one yourself.</Empty>
          <button type="button" ref={addButton} className="btn" onClick={() => setAdding(true)}>
            <Icon n="plus" size="sm" />
            {ADD_TASK}
          </button>
        </div>
      ) : (
        <>
        <BoardTabs cols={cols} first={asked.column} ready={!!data} tabs={shownColumns(q).map((c) => ({ key: c.key, label: c.label, count: tasks.filter((t) => c.statuses.includes(t.status)).length }))} />
        <div ref={cols} className={"board-cols" + (q.column ? " board-one" : "")} role="list" aria-label="Task board">
          {shownColumns(q).map((col) => {
            const list = workOrder(tasks.filter((t) => col.statuses.includes(t.status)), data?.planGroups ?? [], data?.planInfo ?? {});
            return (
              <section
                key={col.key}
                role="listitem"
                aria-label={col.label}
                data-col={col.key}
                className={`board-col col-${col.key}`}
              >
                <header className="board-col-h">
                  <i className="board-dot" />
                  <b>{col.label}</b>
                  <span className="board-count num">{list.length}</span>
                  {col.key === "todo" && addTaskButton}
                  {col.key === "done" && data && (data.doneHidden > 0 || q.allDone) && (
                    <button className="btn sm ghost board-window" onClick={() => setQuery({ allDone: !q.allDone })}>
                      {q.allDone ? "Last 14 days" : `Show all (${data.doneHidden} older)`}
                    </button>
                  )}
                </header>
                <div className="board-cards">
                  {list.map((t) => (
                    <Card key={t.id} t={t} part={cardPlan(t, data?.planGroups ?? [], data?.plans ?? {})} showChat={!q.chat} onOpen={() => openTask(t.id)} />
                  ))}
                  {!list.length && <div className="board-none small muted">{col.key === "done" && !q.allDone ? "Nothing done in the last 14 days" : col.key === "needs_you" && q.column ? "Nothing needs input right now" : "Nothing here"}</div>}
                </div>
              </section>
            );
          })}
        </div>
        </>
      )}
      {taskId && (
        <TaskModal
          key={taskId}
          id={taskId}
          task={opened}
          moving={moving[taskId]}
          plans={data?.plans ?? {}}
          planGroup={opened && groupOfTask(data?.planGroups ?? [], opened)}
          onMove={move}
          onClose={closeTask}
        />
      )}
      {adding && (
        <NewTaskModal
          chatId={q.chat || undefined}
          onClose={closeAdd}
          onAdded={() => {
            closeAdd();
            load().catch(() => {});
          }}
        />
      )}
      {sheet && (
        <Modal
          title="Filters"
          onClose={() => setSheet(false)}
          footer={
            <>
              <button className="btn ghost" disabled={!n} onClick={() => setQuery(NO_FILTERS)}>
                Clear all
              </button>
              <span className="grow" />
              <button className="btn primary" onClick={() => setSheet(false)}>
                Done
              </button>
            </>
          }
        >
          <div className="board-sheet">
            <FilterMenus q={q} data={data} onChange={setQuery} labelled />
            <label className="board-field">
              <span>Done</span>
              <select className="input sm" value={q.allDone ? "all" : ""} onChange={(e) => setQuery({ allDone: e.target.value === "all" })}>
                <option value="">Last 14 days</option>
                <option value="all">All</option>
              </select>
            </label>
          </div>
        </Modal>
      )}
    </div>
  );
}

type FilterKey = "agent" | "chat" | "person" | "column";

/** The filter menus: inline on a wide screen, stacked in the sheet on a phone and a tablet, without the columns, which are tabs there. The last is the plan menu (ui/planmenu.tsx). */
function FilterMenus({ q, data, onChange, labelled }: { q: BoardQuery; data: BoardData | null; onChange: (p: Partial<BoardQuery>) => void; labelled?: boolean }) {
  const { agent, chat, who } = useStore();
  const o = data?.options ?? { agents: [], chats: [], people: [], plans: [] };
  const byName = (l: [string, string][]) => l.sort((a, b) => a[1].localeCompare(b[1]));
  const chatName = (id: string) => {
    const c = chat(id);
    return c ? chatTitle(c, agent) : "A chat";
  };
  const menus: [FilterKey, string, string, [string, string][]][] = [
    ["agent", "Agent", "All agents", byName(o.agents.map((id) => [id, agent(id)?.name ?? "An agent"]))],
    ["chat", "Chat", "All chats", byName(o.chats.map((id) => [id, chatName(id)]))],
    ["person", "Person", "Everyone", byName(o.people.map((id) => [id, who(id)]))],
    ["column", "Column", "All columns", COLUMNS.map((c) => [c.key, c.label])],
  ];
  // plan groups newest first, then the plans in none, as the server orders them, each plan with its agent and start
  const plans = planMenu(data?.planGroups ?? [], o.plans, data?.plans ?? {}, data?.planInfo ?? {}, (id) => agent(id)?.name ?? "An agent", dayLabel);
  return (
    <>
      {menus.filter(([k]) => !labelled || k !== "column").map(([k, label, all, opts]) => {
        const v = q[k];
        // a value from an old link that no longer matches anything still shows, so it can be cleared
        const list: [string, string][] = v && !opts.some(([id]) => id === v) ? [...opts, [v, "Not on the board"]] : opts;
        const menu = (
          <select className={"input sm" + (v ? " on" : "")} aria-label={label} value={v} onChange={(e) => onChange({ [k]: e.target.value } as Partial<BoardQuery>)}>
            <option value="">{all}</option>
            {list.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        );
        return labelled ? (
          <label key={k} className="board-field">
            <span>{label}</span>
            {menu}
          </label>
        ) : (
          <span key={k}>{menu}</span>
        );
      })}
      {labelled ? (
        <label className="board-field">
          <span>{PLAN_MENU_TEXT.label}</span>
          <PlanSelect q={q} menu={plans} onChange={onChange} />
        </label>
      ) : (
        <PlanMenu q={q} menu={plans} onChange={onChange} />
      )}
    </>
  );
}

/** `part`: the plan group or plan the task is part of, if any. `showChat`: the board shows more than one chat, so the card says which chat it's in (two chats' cards can share a title). */
function Card(props: { t: Task; part: ReturnType<typeof cardPlan>; showChat: boolean; onOpen: () => void }) {
  const { t, part } = props;
  const { agent, chat } = useStore();
  const c = props.showChat ? chat(t.chatId) : undefined;
  const aid = cardAgent(t, (id) => !!agent(id));
  const a = aid ? agent(aid) : undefined;
  const open = props.onOpen;
  // one label for what the task needs: a waiting question's says it, so the progress line ("awaiting
  // approval") would only say it again
  const need = questionNeed(t);
  const line = need || t.stopped ? "" : progressLine(t);
  const asked = t.status === "needs_you" && !t.stopped ? t.openQuestion : null;
  // a question waiting on it: its title heads the card, so two cards that need people read apart
  const title = (t.status === "needs_you" && t.openQuestion?.title) || t.title;
  // a question that was answered isn't canceled work, whatever its agent closed it with
  const canceled = t.status === "cancelled" && !(t.asks && (t.finished?.how === "answered" || t.finished?.how === "approved"));
  return (
    <article
      className="board-card"
      data-task={t.id}
      onClick={open}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          open();
        }
      }}
      tabIndex={0}
      aria-label={`${title}${need ? `. ${need}` : ""}${part ? `. ${part.label}: ${part.name}` : ""}. Open the task`}
      aria-haspopup="dialog"
    >
      <div className="board-card-t">
        <span className="todo board-box">
          <TaskBox t={t} />
        </span>
        <b className={t.status === "done" || t.status === "cancelled" ? "done-t" : ""}>{title}</b>
      </div>
      {(t.status === "checking" || canceled || (a && showsWorking(t)) || need || t.retrying?.waiting) && (
        <div className="board-marks">
          <WaitingMark t={t} name={a?.name ?? "the agent"} />
          <QuestionMark t={t} />
          {t.status === "checking" && <span className="status working">Checking</span>}
          {canceled && <span className="status off">Canceled</span>}
          {t.assigneeType === "agent" && <WorkingMark a={a} chatId={t.chatId} done={!showsWorking(t)} />}
        </div>
      )}
      <StoppedMark t={t} />
      {t.status === "working" && <AnsweredLine t={t} agentName={a?.name} className="board-answered" />}
      {(line || (t.work && !asked)) && (
        <div className="board-progress">
          {line && <WithTimes text={line} />} <WorkClock c={t.work} /> {t.work?.silent && <Silent at={t.work.silent} />} {t.work?.turn && !line && <Turn />}
        </div>
      )}
      <dl className="board-who">
        {props.showChat && (
          <>
            <dt>Chat</dt>
            <dd className="board-card-chat">
              <span className="board-chat">
                {c && <ChatAvatar c={c} size={20} />}
                <span>{c ? chatTitle(c, agent) : "A chat"}</span>
              </span>
            </dd>
          </>
        )}
        {a && !(t.assigneeType === "agent" && t.assigneeId === aid) && (
          <>
            <dt>Agent</dt>
            <dd>
              <Who av={<AgentAv a={a} size={20} dot={false} />} name={a.name} />
            </dd>
          </>
        )}
        {part && (
          <>
            <dt>{part.label}</dt>
            <dd className="board-card-plan" title={part.name}>
              {part.name}
            </dd>
          </>
        )}
        {(t.status === "done" || t.status === "cancelled") && t.finished ? (
          <dd className="board-finished">
            <FinishedBy t={t} />
          </dd>
        ) : (
          <>
            <dt>{asked ? "Who can answer" : "Assignee"}</dt>
            <dd>{asked ? <WhoAnswers roles={asked.roles} /> : <Assignee t={t} />}</dd>
          </>
        )}
      </dl>
      {/* a phone and a tablet: one line in place of the rows and the foot (phone.css) */}
      <div className="board-line">
        {a && <Who av={<AgentAv a={a} size={20} dot={false} />} name={a.name} />}
        {props.showChat && <span className="board-line-chat">{c ? chatTitle(c, agent) : "A chat"}</span>}
        <CommentCount t={t} />
      </div>
      <div className="board-foot">
        <span className="small muted" title={`Updated ${friendlyTime(t.updatedAt, "time").title}`}>
          Updated {Date.now() - t.updatedAt < 60_000 ? "just now" : ago(t.updatedAt)}
        </span>
        <CommentCount t={t} />
      </div>
    </article>
  );
}
