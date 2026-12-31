// SPDX-License-Identifier: AGPL-3.0-only
// Agent voice in a chat's thread (web/src/agentvoice.ts, server/src/agentvoice.ts): a status message as
// the agent's own, with its helpers, their links and their Stop, and a service's note as the agent.
// Their text shows each time marker in the reader's zone, as everywhere else (localtime.ts).
import { asks } from "../questionlink.ts";
import { NeedsAnswer } from "./questionlink.tsx";
import { Fragment, useContext, useMemo, useState, type MouseEvent, type ReactNode, useEffect } from "react";
import { createPortal } from "react-dom";
import { api, type Message } from "../api.ts";
import { useStore } from "../store.tsx";
import { AgentAv, hhmm, Icon, tintVars, Modal } from "./ui.tsx";
import { goesOn } from "../worklast.ts";
import { ChatWork, GroupAbove } from "./chatwork.tsx";
import { MoreMenu } from "./moremenu.tsx";
import { answered, answerRows, helperCard, helperHref, helperStateLabel, inRows, linkParts, nextStep, pausedRow, plansShownAsStatus, shownLine, stopPlace, type StatusHelper, statusView, STOPPING, stopping, stoppedWords, voiceOf } from "../agentvoice.ts";
import { WithTimes } from "./localtime.tsx";
import { Silent, WorkClock } from "./workclock.tsx";
import type { WorkClock as Clock } from "../workclock.ts";
import { nameLine } from "../agentname.ts";
import { countOf, folds, lineOf, numbered, opensItself } from "../rowsteps.ts";
import { type Sign, StepSign } from "./stepsign.tsx";
import { Steps, useOpenRows } from "./rowsteps.tsx";
import { TaskNumbers } from "./tasknumbers.tsx";
import { OpenMade, StepResults, TaskResults } from "./taskresults.tsx";
import { opensMade } from "../taskresults.ts";
import "../agentvoice.css";

/** A status line, a helper's row or a note: each web address a link, and each time marker in the reader's zone. */
export function VoiceText({ text }: { text: string }) {
  return (
    <>
      {linkParts(text).map((p, i) =>
        p.url ? (
          <a key={i} href={p.url} target="_blank" rel="noopener noreferrer">
            {p.text}
          </a>
        ) : (
          <Fragment key={i}>
            <WithTimes text={p.text} />
          </Fragment>
        ),
      )}
    </>
  );
}

/**
 * For the thread: what each message becomes with agent voice. A node to show in its place, null to
 * show nothing (a plan card a status message stands in for), or undefined to show it as before.
 */
export function useAgentVoice(msgs: Message[], o: { story?: boolean } = {}): (m: Message) => ReactNode | null | undefined {
  const { agent } = useStore();
  const plans = useMemo(() => plansShownAsStatus(msgs), [msgs]);
  return (m) => {
    // in the story, an answer shows as the status message it was: its last line and rows; the thread shows its text
    if (o.story && answered(m)) return agent(m.authorId) ? <StatusMessage key={m.id} m={m} open /> : undefined;
    const v = voiceOf(m, plans);
    if (!v) return undefined;
    if (v.as === "hidden") return null;
    if (v.as === "status") return agent(m.authorId) ? <StatusMessage key={m.id} m={m} open={o.story} /> : undefined;
    const a = agent(v.agent);
    if (!a) return undefined;
    return (
      <div key={m.id} className="m gap voice-note" style={tintVars(a)}>
        <AgentAv a={a} size={28} dot={false} />
        <div className="stackm">
          <span className="name">{nameLine(a)}</span>
          <div className="bub agent">
            <WithTimes text={v.text} />
          </div>
        </div>
      </div>
    );
  };
}

/** A row's name. A step's opens the step's own window, always the same one; a line's under it opens its card when it names one, else its url. With both, the url follows the name. */
function HelperName({ h, onStep }: { h: StatusHelper; onStep?: () => void }) {
  const { go } = useStore();
  const card = helperCard(h);
  const href = helperHref(h);
  if (onStep)
    return (
      <>
        <button type="button" className="step-name" aria-haspopup="dialog" title={`Open ${h.name}`} onClick={onStep} data-step-name={h.id}>
          {h.name}
        </button>
        {href && h.state !== "done" && (
          <a className="voice-out" href={href} target="_blank" rel="noopener noreferrer" title={`Open what ${h.name} made`} aria-label={`Open what ${h.name} made`}>
            ↗
          </a>
        )}
      </>
    );
  if (!card) return href ? <a href={href} target="_blank" rel="noopener noreferrer">{h.name}</a> : <>{h.name}</>;
  return (
    <>
      <a
        href={card}
        title={`Open ${h.name}'s card`}
        onClick={(e: MouseEvent) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; // a new tab opens it the browser's way
          e.preventDefault();
          go(card);
        }}
      >
        {h.name}
      </a>
      {href && h.state !== "done" && (
        <a className="voice-out" href={href} target="_blank" rel="noopener noreferrer" title={`Open what ${h.name} made`} aria-label={`Open what ${h.name} made`}>
          ↗
        </a>
      )}
    </>
  );
}

/** Its agent is there and doesn't work on it right now (server/src/workclock.ts). */
const turnRow = (h: StatusHelper) => h.state === "running" && !!h.clock?.turn;

/** A row's sign, and its word. */
function signOf(h: StatusHelper, asks: boolean): { sign: Sign; says: string } {
  if (h.clock?.silent && h.state === "running") return { sign: "failed", says: "not answering" };
  if (turnRow(h) || (h.state === "waiting" && asks)) return { sign: "waiting", says: "waiting" };
  if (asks && pausedRow(h)) return { sign: "paused", says: "waiting" };
  return { sign: pausedRow(h) || (h.state === "stopped" && h.paused) ? "paused" : h.state, says: helperStateLabel(h) };
}

/** The steps of a piece of work: each with its sign, its name and how long it took, and under it its pages with their numbers. */
function Rows({ mid, rows, className = "", still = false }: { /** the message they're of */ mid: string; rows: StatusHelper[]; className?: string; /** without their clocks */ still?: boolean }) {
  const { tasks } = useContext(ChatWork);
  const asking = (h: StatusHelper) => tasks.find((t) => t.id === h.taskId && asks(t) && h.state !== "done");
  const kept = useOpenRows(mid);
  // the step whose window is open: by its id, so it stays that step's, whatever runs (StepWindow)
  const [step, setStep] = useState("");
  const shownStep = rows.find((h) => h.id === step && !h.under);
  const isOpen = (h: StatusHelper) => !folds(h, rows) || kept.open(h.id, opensItself(h));
  const all = inRows(rows);
  const shown = all.filter((h) => !h.under || !rows.some((x) => x.id === h.under && !isOpen(x)));
  return (
    <>
    {shownStep && <StepWindow h={shownStep} rows={rows} still={still} onClose={() => setStep("")} />}
    <ul className={"voice-helpers" + className}>
      {shown.map((h) => {
        const open = isOpen(h), count = h.under ? "" : countOf(h, rows), made = h.state === "done" && h.taskId ? tasks.find((t) => t.id === h.taskId) : undefined, opens = opensMade(h, made?.results), line = lineOf(h, open), { sign, says } = signOf(h, !!asking(h));
        return (
          <li key={h.id} className={(h.under ? "voice-under " : "") + "is-" + sign}>
            <StepSign sign={sign} says={says} />
            {h.under && <span className="voice-no">{h.number}</span>}
            <span className="voice-name">
              <span><HelperName h={h} onStep={h.under ? undefined : () => setStep(h.id)} /></span>
              {count && <span className="voice-count" data-count> {count}</span>}
              {folds(h, rows) && (
                <button type="button" className="row-open" aria-expanded={open} aria-label={h.steps?.length ? `What is done for ${h.name}` : `${numbered(h, rows) ? "The pages" : "The parts"} of ${h.name}`} onClick={() => kept.toggle(h.id, !open)} data-row-open={h.id}>
                  <Icon n={open ? "down" : "right"} size="sm" />
                </button>
              )}
              {opens && <OpenMade name={h.name} to={opens} />}
            </span>
            {!still && h.state !== "waiting" && <WorkClock c={h.clock} />}
            {asking(h) ? (
              <span className="voice-hline">
                <NeedsAnswer t={asking(h)} />
              </span>
            ) : line && (
              <span className="voice-hline">
                <VoiceText text={line} />
              </span>
            )}
            {!opens && <StepResults t={made} />}
            {!!h.steps?.length && open && <Steps steps={h.steps} still={still} />}
          </li>
        );
      })}
    </ul>
    </>
  );
}

/** A step's own window: its name, its sign and its time, its parts or pages as a list, and what each of them made. */
function StepWindow({ h, rows, still, onClose }: { h: StatusHelper; rows: StatusHelper[]; still: boolean; onClose: () => void }) {
  const { go } = useStore();
  const { tasks } = useContext(ChatWork);
  const parts = rows.filter((x) => x.under === h.id && x !== h);
  const taskOf = (x: StatusHelper) => tasks.find((t) => t.id === x.taskId);
  const madeBy = (x: StatusHelper) => x.taskId ?? x.resultsOf;
  const ids = [...new Set([h, ...parts].map(madeBy).filter((x) => !!x))];
  const one = (x: StatusHelper) => {
    const t = taskOf(x), waits = !!t && asks(t) && x.state !== "done", { sign, says } = signOf(x, waits);
    return { t, waits, sign, says, line: lineOf(x, true), clock: !still && x.state !== "waiting" ? <WorkClock c={x.clock} /> : null };
  };
  const own = one(h);
  return createPortal(
    <div onClick={(e) => e.stopPropagation()} data-step-window={h.id}>
      <Modal title={h.name} icon={<StepSign sign={own.sign} says={own.says} />} sub={own.clock} onClose={onClose} width={560}>
        {own.waits && <p className="step-waits"><NeedsAnswer t={own.t} /></p>}
        {own.line && !COUNTS.test(own.line) && <p className="step-line"><VoiceText text={own.line} /></p>}
        {!!h.steps?.length && <Steps steps={h.steps} still={still} />}
        {parts.length > 0 && (
          <ul className="step-parts" aria-label={numbered(h, rows) ? "Pages" : "Parts"}>
            {parts.map((x) => {
              const p = one(x), card = helperCard(x), made = opensMade(x, x.state === "done" ? tasks.find((t) => t.id === madeBy(x))?.results : undefined);
              return (
                <li key={x.id} className={"is-" + p.sign} data-step-part={x.id}>
                  <StepSign sign={p.sign} says={p.says} />
                  <span className="step-part-name">
                    {x.number && <span className="step-part-no">{x.number}</span>}
                    {x.name}
                    {made && <OpenMade name={x.name} to={made} />}
                    {card && x.taskId !== h.taskId && (
                      <button type="button" className="linkbtn small" aria-label={`Show the task: ${x.name}`} onClick={() => go(card)}>
                        Task
                      </button>
                    )}
                    {p.waits ? <NeedsAnswer t={p.t} /> : p.line && <span className="step-part-line"><VoiceText text={p.line} /></span>}
                  </span>
                  {p.clock}
                </li>
              );
            })}
          </ul>
        )}
        <TaskResults t={{ results: ids.flatMap((id) => tasks.find((t) => t.id === id)?.results ?? []) }} />
        {h.taskId && <TaskNumbers taskId={h.taskId} chatId={tasks.find((t) => t.id === h.taskId)?.chatId ?? ""} />}
        {helperCard(h) && (
          <button type="button" className="linkbtn step-task" onClick={() => go(helperCard(h)!)}>
            Show the task
          </button>
        )}
      </Modal>
    </div>,
    document.body,
  );
}
const COUNTS = /^\d+ of \d+( pages?)?$/;

/** One line that opens the steps under it, and stays open whatever comes after it in the chat. */
function Folded({ mid, text, clock, rows, more, className = "" }: { mid: string; text: string; clock?: Clock; rows: StatusHelper[]; more?: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  const last = text.trimEnd().lastIndexOf(" ") + 1;
  if (!rows.length)
    return (
      <div className="voice-one">
        <span className="voice-line"><WithTimes text={text} /></span> <WorkClock c={clock} />
        {more}
      </div>
    );
  return (
    <>
      <div className="voice-one">
        <button type="button" className="voice-fold" aria-expanded={open} onClick={() => setOpen((x) => !x)} data-steps>
          <span className="voice-line">
            <WithTimes text={text.slice(0, last)} />
            {/* never alone on a line */}
            <span className="voice-tail">
              <WithTimes text={text.slice(last)} /> <Icon n={open ? "down" : "right"} size="sm" />
            </span>
          </span>
          <WorkClock c={clock} />
        </button>
        {more}
      </div>
      {open && <Rows mid={mid} rows={rows} className={className} />}
    </>
  );
}

/** The steps an answer keeps from its status message, under its text in the thread, folded to one line. */
export function AnswerRows({ m }: { m: Message }) {
  const rows = answerRows(m);
  const steps = rows.filter((r) => !r.under);
  if (!rows.length) return null;
  return (
    <div className="voice-answer">
      <Folded mid={m.id} text={steps.length === 1 ? steps[0].name : `${steps.length} steps`} clock={m.meta?.clock} rows={rows} className=" voice-answer-rows" />
    </div>
  );
}

/** One Stop for the whole work while it runs; while it waits, the same in its menu, which asks once before it ends all of it; or that it was asked for. */
export function StopWork({ m }: { m: Message }) {
  const { fail } = useStore();
  const [busy, setBusy] = useState(false);
  const [asks, setAsks] = useState(false);
  const { msgs } = useContext(ChatWork);
  const place = stopPlace(m.meta);
  useEffect(() => setAsks(false), [place]);
  if (!place) return null;
  if ((place === "sent" || place === "asked") && m.meta.clock?.silent) return null; // no sign of life, which stands below
  if (place === "sent" || place === "asked") return <span className="small muted voice-stop" data-stopping>{STOPPING}</span>;
  // "stop" ends all of its work here, so it isn't offered for one of several
  if (place === "menu" && m.meta.wholeStop !== true && msgs.filter((x) => x.authorId === m.authorId && goesOn(x)).length > 1) return null;
  const stop = (end: boolean) => {
    setBusy(true);
    setAsks(false);
    api
      .post(`/api/status/${m.id}/stop`, end ? { end } : {})
      .catch(fail)
      .finally(() => setBusy(false));
  };
  if (place === "menu")
    return (
      <span className="voice-stop" data-stop-menu>
        <MoreMenu label="End this work" icon="x" onPick={() => setAsks(true)} />
        {asks && (
          <Modal
            title="End this work?"
            onClose={() => setAsks(false)}
            footer={
              <>
                <button type="button" className="btn" onClick={() => setAsks(false)}>
                  Keep it
                </button>
                <button type="button" className="btn primary" disabled={busy} onClick={() => stop(true)} data-end-work>
                  End this work
                </button>
              </>
            }
          >
            Its open question closes, and nothing goes on after it. What's finished stays.
          </Modal>
        )}
      </span>
    );
  return (
    <button type="button" className="btn sm voice-stop" disabled={busy} onClick={() => stop(false)} data-stop-work>
      Stop
    </button>
  );
}

/** `open`: with its steps, as in the Story panel. */
export function StatusMessage({ m, open = false, first = true, last = true }: { m: Message; open?: boolean; first?: boolean; last?: boolean }) {
  const { agent, go } = useStore();
  const a = agent(m.authorId)!;
  const view = statusView(m.meta);
  const shown = shownLine(view.line, view.done);
  const clock = m.meta?.clock as Clock | undefined;
  const { tasks, msgs, winding } = useContext(ChatWork);
  // stopped, but its service still works on it: that shows, and "Stopped" only after it
  const winds = m.meta?.stopped === true && winding?.has(m.authorId) && !msgs.some((x) => x.authorId === m.authorId && (x.kind as string) === "status" && x.ts > m.ts);
  const still = winds || stopping(m.meta);
  const ended = m.meta?.stopped === true ? stoppedWords(shown.text, !!winds) : undefined;
  const stopper = (
    <>
      {ended?.mark && <span className="small muted voice-stop" data-stopped={winds ? undefined : true}>{ended.mark}</span>}
      <StopWork m={m} />
    </>
  );
  const next = nextStep(m.meta ?? {}, tasks.some((t) => t.assigneeId === m.authorId && t.status === "needs_you"));
  const said = next ? `Next: ${next}` : (ended?.line ?? shown.text);
  const line = <WithTimes text={said} />;
  const runs = !!clock?.since;
  const silent = clock?.silent && !runs ? clock.silent : 0;
  // it goes on, or nobody hears it: its steps show; ended, or waiting for a person: one line
  const whole = open || !clock || (!view.done && !m.meta?.parked && (runs || !!silent || !!next));
  return (
    <div className={"m voice-status" + (first ? " gap" : "")} style={tintVars(a)} data-mid={m.id} data-work={view.done || m.meta?.parked ? "ended" : silent ? "silent" : runs ? "runs" : "waits"}>
      {last ? <AgentAv a={a} size={40} dot={false} onClick={() => go(`/agents/${a.id}`)} /> : <span className="spacer" />}
      <div className="stackm">
        {first && <span className="name">{nameLine(a)}</span>}
        <GroupAbove m={m} />
        <div className="bub agent">
          {whole ? (
            <>
              <div className="voice-one">
                <span className={"voice-line" + (shown.ellipsis && !clock ? " voice-going" : "")}>{line}</span>
                {!still && <WorkClock c={clock} />}
                {stopper}
              </div>
              {view.rows.length > 0 && <Rows mid={m.id} rows={view.rows} still={still} />}
            </>
          ) : (
            <Folded mid={m.id} text={said} clock={still ? undefined : clock} rows={view.rows} more={stopper} />
          )}
          {!!silent && (
            <div className="voice-silent">
              <Silent at={silent} />
              {(view.done || m.meta?.parked) && <span className="small muted">This work stopped.</span>}
            </div>
          )}
        </div>
        {last && (
          <span className="meta">
            <time>{hhmm(Math.max(m.ts, Number(m.meta?.changedAt) || 0))}</time>
          </span>
        )}
      </div>
    </div>
  );
}
