// SPDX-License-Identifier: AGPL-3.0-only
// Metrics: how each model performed, for every signed-in person. For each route and model: calls,
// output speed (median and slowest 10%), time to first token (median and slowest 10%), and tokens in
// and out, over the last 24 hours, 7 days or 30 days, by hour or by day, for all agents or one.
// The numbers come from the model gateway through this server (server/src/modelmetrics.ts). The hour
// and day table lists the newest first, 30 rows at a time with a "Show more" button; the totals table
// is always whole.
import { useEffect, useMemo, useState } from "react";
import { api } from "../api.ts";
import {
  ALL_AGENTS,
  BUCKET_CHOICES,
  DASH_NOTE,
  FIRST_VIEW,
  NOT_SET_UP,
  RANGE_CHOICES,
  bucketLabel,
  count,
  emptyNote,
  failedNote,
  metricsPath,
  newestFirst,
  nextView,
  rate,
  rowsShown,
  seconds,
  showMoreLabel,
  shownNote,
  viewerTimeZone,
  type MetricsAnswer,
  type MetricsLine,
  type View,
} from "../modelmetrics.ts";
import "../modelmetrics.css";

type State = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; answer: MetricsAnswer };

export function MetricsScreen() {
  const [view, setView] = useState<View>(FIRST_VIEW);
  const [state, setState] = useState<State>({ kind: "loading" });
  const [agents, setAgents] = useState<string[]>([]);
  // how many more pages of hour or day rows the person asked for; a new view starts at the first 30
  const [more, setMore] = useState(0);
  useEffect(() => {
    let live = true;
    setState({ kind: "loading" });
    setMore(0);
    api
      .get<MetricsAnswer>(metricsPath(view, viewerTimeZone()))
      .then((answer) => {
        if (!live) return;
        setState({ kind: "ready", answer });
        if (answer.configured) setAgents(answer.agents);
      })
      .catch((e) => live && setState({ kind: "error", message: e instanceof Error ? e.message : String(e) }));
    return () => {
      live = false;
    };
  }, [view]);
  const change = (c: Parameters<typeof nextView>[1]) => setView((v) => nextView(v, c));
  const answer = state.kind === "ready" ? state.answer : null;
  const rows = useMemo(() => (answer?.configured ? newestFirst(answer.rows) : []), [answer]);
  const shown = rowsShown(rows.length, more);
  return (
    <div className="main solo">
      <div className="convo pane">
        <div className="page wide metrics">
          <div className="row">
            <h1 className="h2">Metrics</h1>
          </div>
          <p className="muted">How each model performed: how many calls it took, how fast it wrote, and how long until its first token.</p>
          {answer && !answer.configured ? (
            <div className="group metrics-note" role="status">{NOT_SET_UP}</div>
          ) : (
            <>
              <div className="metrics-controls">
                <div className="seg" role="radiogroup" aria-label="Time range">
                  {RANGE_CHOICES.map((r) => (
                    <span key={r.value} role="radio" aria-checked={view.range === r.value} tabIndex={0} className={view.range === r.value ? "on" : ""} onClick={() => change({ range: r.value })} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && change({ range: r.value })}>
                      {r.label}
                    </span>
                  ))}
                </div>
                <div className="seg" role="radiogroup" aria-label="Group by">
                  {BUCKET_CHOICES.map((b) => (
                    <span key={b.value} role="radio" aria-checked={view.bucket === b.value} tabIndex={0} className={view.bucket === b.value ? "on" : ""} onClick={() => change({ bucket: b.value })} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && change({ bucket: b.value })}>
                      {b.label}
                    </span>
                  ))}
                </div>
                <label className="metrics-agent">
                  <span>Agent</span>
                  <select value={view.agent} onChange={(e) => change({ agent: e.target.value })}>
                    <option value="">{ALL_AGENTS}</option>
                    {agents.map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {state.kind === "loading" && <div className="muted metrics-note" role="status">Loading metrics…</div>}
              {state.kind === "error" && <div className="group metrics-note" role="alert">{state.message}</div>}
              {answer?.configured && (answer.totals.length === 0 ? (
                <div className="group metrics-note" role="status">{emptyNote(view)}</div>
              ) : (
                <>
                  <MetricsTable caption="Totals for each route and model" lines={answer.totals} />
                  <MetricsTable caption={view.bucket === "hour" ? "Each hour, newest first" : "Each day, newest first"} lines={rows.slice(0, shown)} bucket={view.bucket} />
                  {shown < rows.length && (
                    <div className="metrics-more">
                      <span className="muted" role="status">{shownNote(rows.length, shown)}</span>
                      <button type="button" className="btn sm" onClick={() => setMore((m) => m + 1)}>
                        {showMoreLabel(rows.length, shown)}
                      </button>
                    </div>
                  )}
                  <p className="muted metrics-note">{DASH_NOTE}</p>
                </>
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function MetricsTable({ caption, lines, bucket }: { caption: string; lines: (MetricsLine & { start?: string })[]; bucket?: View["bucket"] }) {
  return (
    <div className="metrics-table-wrap">
      <table className="logt metrics-table">
        <caption>{caption}</caption>
        <thead>
          <tr>
            {bucket && <th scope="col">{bucket === "hour" ? "Hour" : "Day"}</th>}
            <th scope="col">Route</th>
            <th scope="col">Model</th>
            <th scope="col" className="num">Calls</th>
            <th scope="col" className="num">Output speed, median</th>
            <th scope="col" className="num">Output speed, slowest 10%</th>
            <th scope="col" className="num">First token, median</th>
            <th scope="col" className="num">First token, slowest 10%</th>
            <th scope="col" className="num">Tokens in</th>
            <th scope="col" className="num">Tokens out</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={`${l.start ?? ""}|${l.route}|${l.model}|${i}`}>
              {bucket && <td data-name={bucket === "hour" ? "Hour" : "Day"}>{bucketLabel(l.start ?? "", bucket)}</td>}
              <td data-name="Route">{l.route || "—"}</td>
              <td data-name="Model">{l.model || "—"}</td>
              <td className="num" data-name="Calls">
                <span>
                  {count(l.calls)}
                  {l.failed ? <span className="metrics-failed"> ({failedNote(l.failed)})</span> : null}
                </span>
              </td>
              <td className="num" data-name="Output speed, median">{rate(l.tpsMedian)}</td>
              <td className="num" data-name="Output speed, slowest 10%">{rate(l.tpsP10)}</td>
              <td className="num" data-name="First token, median">{seconds(l.ttftMedianMs)}</td>
              <td className="num" data-name="First token, slowest 10%">{seconds(l.ttftP90Ms)}</td>
              <td className="num" data-name="Tokens in">{count(l.tokensIn)}</td>
              <td className="num" data-name="Tokens out">{count(l.tokensOut)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
