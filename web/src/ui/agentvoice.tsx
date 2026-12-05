// SPDX-License-Identifier: AGPL-3.0-only
// Agent voice in a chat's thread (web/src/agentvoice.ts, server/src/agentvoice.ts): a status message as
// the agent's own, with its helpers and their Stop and Background, and a service's note as the agent.
import { useMemo, useState, type ReactNode } from "react";
import { api, type Message } from "../api.ts";
import { useStore } from "../store.tsx";
import { AgentAv, hhmm, tintVars } from "./ui.tsx";
import { backgroundLine, helperControls, helperStateLabel, plansShownAsStatus, statusView, voiceOf, type StatusHelper } from "../agentvoice.ts";
import "../agentvoice.css";

/**
 * For the thread: what each message becomes with agent voice. A node to show in its place, null to
 * show nothing (a plan card a status message stands in for), or undefined to show it as before.
 */
export function useAgentVoice(msgs: Message[]): (m: Message) => ReactNode | null | undefined {
  const { agent } = useStore();
  const plans = useMemo(() => plansShownAsStatus(msgs), [msgs]);
  return (m) => {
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
          <span className="name">{a.name}</span>
          <div className="bub agent">{v.text}</div>
        </div>
      </div>
    );
  };
}

function StatusMessage({ m }: { m: Message }) {
  const { agent, go, fail } = useStore();
  const a = agent(m.authorId)!;
  const view = statusView(m.meta);
  const [busy, setBusy] = useState("");
  const ask = async (h: StatusHelper, action: "stop" | "background") => {
    setBusy(h.id);
    try {
      await api.post(`/api/status/${m.id}/helpers/${encodeURIComponent(h.id)}`, { action });
    } catch (e) {
      fail(e);
    } finally {
      setBusy("");
    }
  };
  return (
    <div className="m gap voice-status" style={tintVars(a)}>
      <AgentAv a={a} size={40} dot={false} onClick={() => go(`/agents/${a.id}`)} />
      <div className="stackm">
        <span className="name">{a.name}</span>
        <div className="bub agent">
          <div className={"voice-line" + (view.done ? " done" : "")}>{view.line}</div>
          {view.rows.length > 0 && (
            <ul className="voice-helpers">
              {view.rows.map((h) => (
                <li key={h.id}>
                  <span className={"voice-state " + h.state}>{helperStateLabel(h)}</span>
                  <b>{h.name}</b>
                  {h.line && <span className="voice-hline">{h.line}</span>}
                  {helperControls(h, view.done) && (
                    <span className="voice-ctl">
                      <button className="linkbtn" disabled={busy === h.id} title={`Stop ${h.name}`} onClick={() => ask(h, "stop")}>
                        Stop
                      </button>
                      <button className="linkbtn" disabled={busy === h.id} title={`Let ${h.name} finish out of this line`} onClick={() => ask(h, "background")}>
                        Background
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {view.background > 0 && <div className="voice-bg">{backgroundLine(view.background)}</div>}
        </div>
        <span className="meta">
          <time>{hhmm(m.ts)}</time>
        </span>
      </div>
    </div>
  );
}
