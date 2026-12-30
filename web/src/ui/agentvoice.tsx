// SPDX-License-Identifier: AGPL-3.0-only
// Agent voice in a chat's thread (web/src/agentvoice.ts, server/src/agentvoice.ts): a status message as
// the agent's own, with its helpers, their links and their Stop, and a service's note as the agent.
// Their text shows each time marker in the reader's zone, as everywhere else (localtime.ts).
import { Fragment, useMemo, useState, type ReactNode } from "react";
import { api, type Message } from "../api.ts";
import { useStore } from "../store.tsx";
import { AgentAv, hhmm, Icon, tintVars } from "./ui.tsx";
import { answered, answerRows, helperCard, helperControls, helperHref, helperStateLabel, linkParts, pausedRow, plansShownAsStatus, shownLine, type StatusHelper, statusView, voiceOf } from "../agentvoice.ts";
import { WithTimes } from "./localtime.tsx";
import { Silent, WorkClock } from "./workclock.tsx";
import type { WorkClock as Clock } from "../workclock.ts";
import { nameLine } from "../agentname.ts";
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

/** A helper's name: it opens the helper's card when the row names one, else its url; with both, the url follows the name. */
function HelperName({ h }: { h: StatusHelper }) {
  const { go } = useStore();
  const card = helperCard(h);
  const href = helperHref(h);
  if (!card) return <b>{href ? <a href={href} target="_blank" rel="noopener noreferrer">{h.name}</a> : h.name}</b>;
  return (
    <>
      <b>
        <a
          href={card}
          title={`Open ${h.name}'s card`}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; // a new tab opens it the browser's way
            e.preventDefault();
            go(card);
          }}
        >
          {h.name}
        </a>
      </b>
      {href && (
        <a className="voice-out" href={href} target="_blank" rel="noopener noreferrer" title={`Open what ${h.name} made`} aria-label={`Open what ${h.name} made`}>
          ↗
        </a>
      )}
    </>
  );
}

/** The steps of a piece of work: each with its state, its name, its line and how long it took. */
function Rows({ rows, className = "" }: { rows: StatusHelper[]; className?: string }) {
  return (
    <ul className={"voice-helpers" + className}>
      {rows.map((h) => (
        <li key={h.id}>
          <span className={"voice-state " + (h.clock?.silent && h.state === "running" ? "stopped" : pausedRow(h) ? "waiting" : h.state)}>{h.clock?.silent && h.state === "running" ? "not answering" : helperStateLabel(h)}</span>
          <HelperName h={h} />
          {h.line && (
            <span className="voice-hline">
              <VoiceText text={h.line} />
            </span>
          )}
          <WorkClock c={h.clock} />
        </li>
      ))}
    </ul>
  );
}

/** One line that opens the steps under it, and stays open whatever comes after it in the chat. */
function Folded({ line, clock, rows, more, className = "" }: { line: ReactNode; clock?: Clock; rows: StatusHelper[]; more?: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  if (!rows.length)
    return (
      <div className="voice-one">
        <span className="voice-line">{line}</span> <WorkClock c={clock} />
        {more}
      </div>
    );
  return (
    <>
      <div className="voice-one">
        <button type="button" className="voice-fold" aria-expanded={open} onClick={() => setOpen((x) => !x)} data-steps>
          <span className="voice-line">{line}</span>
          <WorkClock c={clock} />
          <Icon n={open ? "down" : "right"} size="sm" />
        </button>
        {more}
      </div>
      {open && <Rows rows={rows} className={className} />}
    </>
  );
}

/** The steps an answer keeps from its status message, under its text in the thread, folded to one line. */
export function AnswerRows({ m }: { m: Message }) {
  const rows = answerRows(m);
  if (!rows.length) return null;
  return (
    <div className="voice-answer">
      <Folded line={rows.length === 1 ? rows[0].name : `${rows.length} steps`} clock={m.meta?.clock} rows={rows} className=" voice-answer-rows" />
    </div>
  );
}

/** `open`: with its steps, as in the Story panel. */
function StatusMessage({ m, open = false }: { m: Message; open?: boolean }) {
  const { agent, go, fail } = useStore();
  const a = agent(m.authorId)!;
  const view = statusView(m.meta);
  const shown = shownLine(view.line, view.done);
  const clock = m.meta?.clock as Clock | undefined;
  const [busy, setBusy] = useState(false);
  const stop = async () => {
    setBusy(true);
    try {
      await api.post(`/api/status/${m.id}/stop`, {});
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const asked = !!m.meta?.stop || (view.rows.some((h) => h.request === "stop") && !view.rows.some((h) => helperControls(h, view.done) && h.state === "running"));
  const canStop = !view.done && !m.meta?.parked && !asked && (m.meta?.wholeStop === true || view.rows.some((h) => helperControls(h, view.done)));
  const stopper = canStop ? (
    <button type="button" className="btn sm voice-stop" disabled={busy} onClick={stop} data-stop-work>
      Stop
    </button>
  ) : !view.done && asked ? (
    <span className="small muted voice-stop">Stopping</span>
  ) : null;
  const line = <WithTimes text={shown.text} />;
  const runs = !!clock?.since;
  const silent = clock?.silent && !runs ? clock.silent : 0;
  // it goes on, or nobody hears it: its steps show; ended, or waiting for a person: one line
  const whole = open || !clock || (!view.done && !m.meta?.parked && (runs || !!silent));
  // one clock at a time: the running step's, else the whole work's
  const ticking = view.rows.some((h) => h.clock?.since);
  return (
    <div className="m gap voice-status" style={tintVars(a)} data-mid={m.id} data-work={view.done || m.meta?.parked ? "ended" : silent ? "silent" : runs ? "runs" : "waits"}>
      <AgentAv a={a} size={40} dot={false} onClick={() => go(`/agents/${a.id}`)} />
      <div className="stackm">
        <span className="name">{nameLine(a)}</span>
        <div className="bub agent">
          {whole ? (
            <>
              <div className="voice-one">
                <span className={"voice-line" + (shown.ellipsis && !clock ? " voice-going" : "")}>{line}</span>
                {!ticking && <WorkClock c={clock} />}
                {stopper}
              </div>
              {view.rows.length > 0 && <Rows rows={view.rows} />}
            </>
          ) : (
            <Folded line={line} clock={clock} rows={view.rows} more={stopper} />
          )}
          {!!silent && (
            <div className="voice-silent">
              <Silent at={silent} />
              {(view.done || m.meta?.parked) && <span className="small muted">This work stopped.</span>}
            </div>
          )}
        </div>
        <span className="meta">
          <time>{hhmm(m.ts)}</time>
        </span>
      </div>
    </div>
  );
}
