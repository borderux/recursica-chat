// SPDX-License-Identifier: AGPL-3.0-only
// Agent voice in a chat's thread (web/src/agentvoice.ts, server/src/agentvoice.ts): a status message as
// the agent's own, with its helpers, their links and their Stop, and a service's note as the agent.
// Their text shows each time marker in the reader's zone, as everywhere else (localtime.ts).
import { Fragment, useMemo, useState, type ReactNode } from "react";
import { api, type Message } from "../api.ts";
import { useStore } from "../store.tsx";
import { AgentAv, hhmm, tintVars } from "./ui.tsx";
import { answered, answerRows, helperCard, helperControls, helperHref, helperStateLabel, linkParts, plansShownAsStatus, shownLine, type StatusHelper, statusView, voiceOf } from "../agentvoice.ts";
import { WithTimes } from "./localtime.tsx";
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
    if (o.story && answered(m)) return agent(m.authorId) ? <StatusMessage key={m.id} m={m} /> : undefined;
    const v = voiceOf(m, plans);
    if (!v) return undefined;
    if (v.as === "hidden") return null;
    if (v.as === "status") return agent(m.authorId) ? <StatusMessage key={m.id} m={m} /> : undefined;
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

/** The rows an answer keeps from its status message, under its text in the thread: each finished, with its card and link. */
export function AnswerRows({ m }: { m: Message }) {
  const rows = answerRows(m);
  if (!rows.length) return null;
  return (
    <ul className="voice-helpers voice-answer-rows">
      {rows.map((h) => (
        <li key={h.id}>
          <span className={"voice-state " + h.state}>{helperStateLabel(h)}</span>
          <HelperName h={h} />
          {h.line && (
            <span className="voice-hline">
              <VoiceText text={h.line} />
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

function StatusMessage({ m }: { m: Message }) {
  const { agent, go, fail } = useStore();
  const a = agent(m.authorId)!;
  const view = statusView(m.meta);
  const shown = shownLine(view.line, view.done);
  const [busy, setBusy] = useState("");
  const stop = async (h: StatusHelper) => {
    setBusy(h.id);
    try {
      await api.post(`/api/status/${m.id}/helpers/${encodeURIComponent(h.id)}`, { action: "stop" });
    } catch (e) {
      fail(e);
    } finally {
      setBusy("");
    }
  };
  return (
    <div className="m gap voice-status" style={tintVars(a)} data-mid={m.id}>
      <AgentAv a={a} size={40} dot={false} onClick={() => go(`/agents/${a.id}`)} />
      <div className="stackm">
        <span className="name">{nameLine(a)}</span>
        <div className="bub agent">
          <div className={"voice-line" + (shown.ellipsis ? " voice-going" : "")}>
            <WithTimes text={shown.text} />
          </div>
          {view.rows.length > 0 && (
            <ul className="voice-helpers">
              {view.rows.map((h) => (
                <li key={h.id}>
                  <span className={"voice-state " + h.state}>{helperStateLabel(h)}</span>
                  <HelperName h={h} />
                  {h.line && (
                    <span className="voice-hline">
                      <VoiceText text={h.line} />
                    </span>
                  )}
                  {helperControls(h, view.done) && (
                    <span className="voice-ctl">
                      <button className="linkbtn" disabled={busy === h.id} title={`Stop ${h.name}`} onClick={() => stop(h)}>
                        Stop
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
        <span className="meta">
          <time>{hhmm(m.ts)}</time>
        </span>
      </div>
    </div>
  );
}
