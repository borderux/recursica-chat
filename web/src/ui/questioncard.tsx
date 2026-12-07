// SPDX-License-Identifier: AGPL-3.0-only
// A question on a task (the server: server/src/taskcomments.ts), the same in the task's window
// (screens/BoardTask.tsx) and under the agent's message in the chat (ui/chatquestion.tsx):
// - its title, about the question itself, and the question; in the task's window, whose title already
//   says it (`shown`), the title is said once, there, and the box starts with the question;
// - its options as a table: on the left the option's name, a "Recommended" badge on the one the agent
//   recommends (its reason in a tooltip, on hover, on focus and on a tap, read out by screen readers),
//   and a "Choose this" button; on the right what the option leads to;
// - a last row, "Add my own answer", with a text box, when the question takes one;
// - for a person who may not answer (work roles), the options without any button, and who may.
// A click answers at once, through the task's own route, so the chat and the card hold one answer: the
// first one counts, and both show it. Once answered, the chosen row is marked with who chose it.
// The record of every question and its answer, under the details, is QuestionRecord.
import { useId, useState, type FormEvent } from "react";
import { api, ApiError, type TaskComment } from "../api.ts";
import { useStore } from "../store.tsx";
import { Markdown } from "./Markdown.tsx";
import { LocalTime } from "./localtime.tsx";
import { useMyRoles } from "./workroles.tsx";
import { mayAnswer, whoMayAnswer } from "../workroles.ts";
import "../questioncard.css";

/** The person who answered, as people are shown: their @username, else their name. */
function useAnswerer() {
  const { user, who } = useStore();
  return (by: { type: string; id: string; name: string; handle?: string }) => (by.type === "user" && user(by.id) ? who(by.id) : by.handle ? `@${by.handle}` : by.name || "Someone");
}

/** The "Recommended" badge: the agent's one-line reason in its tooltip, reachable by keyboard and read out by screen readers. */
function Recommended({ reason }: { reason?: string }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <span className="q-rec-wrap">
      <button type="button" className="q-rec" data-recommended aria-describedby={reason ? id : undefined} onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onBlur={() => setOpen(false)} onKeyDown={(e) => {
          // the tip closes first; the window closes on the next Escape
          if (e.key !== "Escape" || !open) return;
          e.stopPropagation();
          setOpen(false);
        }}>
        Recommended
      </button>
      {reason && (
        <span role="tooltip" id={id} className={"q-tip" + (open ? " q-tip-open" : "")}>
          {reason}
        </span>
      )}
    </span>
  );
}

export function QuestionCard({ q, name, onAnswered, reload, shown = [] }: { q: TaskComment; name: string; onAnswered: (a: TaskComment) => void; reload: () => void; shown?: readonly string[] }) {
  const { fail } = useStore();
  const answerer = useAnswerer();
  const mine = useMyRoles();
  const can = mayAnswer(q, mine);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState("");
  const [own, setOwn] = useState("");
  const ownId = useId();
  const ans = q.answer ?? null;
  const choices = q.choices ?? [];
  const answer = (body: { choice: string } | { text: string }) => {
    if (busy || ans) return;
    setBusy(true);
    api
      .post<{ comment: TaskComment }>(`/api/tasks/${q.taskId}/comments/${q.id}/answer`, body)
      .then((r) => {
        onAnswered(r.comment);
        // the question's own event follows over the socket; show the answer now
        onAnswered({ ...q, answer: { by: r.comment.author, choice: "choice" in body ? body.choice : "own", at: r.comment.createdAt, ...("text" in body ? { text: body.text } : {}) } });
        setOwn("");
      })
      .catch((e) => {
        // not one of the question's roles: the reason shows here, where they answered
        if (e instanceof ApiError && e.status === 403) return setRefused(e.message);
        fail(e);
        // answered already, or gone: show what the server has now
        if (e instanceof ApiError) reload();
      })
      .finally(() => setBusy(false));
  };
  const sendOwn = (e: FormEvent) => {
    e.preventDefault();
    const text = own.trim();
    if (text) answer({ text });
  };
  const live = !ans && can;
  const who = whoMayAnswer(q.workRoles);
  // the window's title already says it: said once
  const said = !!q.title && shown.includes(q.title);
  return (
    <section className="bt-answer q-card" aria-label={q.title || `${name} needs you`} data-open-question={q.id}>
      {!said && <div className="q-title">{q.title || (ans ? `${name} asked` : `${name} needs you`)}</div>}
      <div className="q-body">{q.author.type === "agent" ? <Markdown text={q.body} /> : q.body}</div>
      {!ans && !can && <p className="small q-who">{who ? `Only ${who} can answer this.` : "Only someone with a role can answer this."}</p>}
      <table className="q-options">
        <tbody>
          {choices.map((c) => {
            const chosen = ans?.choice === c.value;
            return (
              <tr key={c.value} data-option={c.value} className={chosen ? "q-chosen" : ans ? "q-not" : ""}>
                <th scope="row">
                  <div className="q-name">
                    <span>{c.label}</span>
                    {c.recommended && <Recommended reason={c.reason} />}
                  </div>
                  {live && (
                    <button type="button" className="btn sm q-choose" data-choice={c.value} disabled={busy} aria-label={`Choose this: ${c.label}`} onClick={() => answer({ choice: c.value })}>
                      Choose this
                    </button>
                  )}
                  {chosen && <span className="small q-by">Chosen by {answerer(ans!.by)}</span>}
                </th>
                <td>{c.description ?? ""}</td>
              </tr>
            );
          })}
          {q.ownAnswer && (live || ans?.choice === "own") && (
            <tr data-option="own" className={ans ? "q-chosen" : ""}>
              <th scope="row">
                <label className="q-name" htmlFor={ownId}>
                  {ans ? "Their own answer" : "Add my own answer"}
                </label>
                {ans && <span className="small q-by">By {answerer(ans.by)}</span>}
              </th>
              <td>
                {ans ? (
                  <p className="q-own-text">{ans.text}</p>
                ) : (
                  <form className="q-own" onSubmit={sendOwn}>
                    <textarea id={ownId} className="input" rows={2} value={own} onChange={(e) => setOwn(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && sendOwn(e)} />
                    <button className="btn sm primary" disabled={!own.trim() || busy}>
                      Answer
                    </button>
                  </form>
                )}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {ans && (
        <div className="small q-state" aria-live="polite">
          Answered by <b>{answerer(ans.by)}</b> <LocalTime ms={ans.at} iso={new Date(ans.at).toISOString()} kind="time" />. {name} goes on from here.
        </div>
      )}
      {refused && !ans && (
        <div className="small wr-refused" role="alert">
          {refused}
        </div>
      )}
    </section>
  );
}

/** What was asked on a task and how it was answered, under its details: never as comments. */
export function QuestionRecord({ list }: { list: TaskComment[] | null }) {
  const answerer = useAnswerer();
  const asked = (list ?? []).filter((c) => !c.deleted && !!c.choices?.length);
  if (!asked.length) return null;
  return (
    <section className="q-record" aria-label="Questions and answers">
      <div className="bt-h">Questions and answers</div>
      <ol>
        {asked.map((q) => {
          const a = q.answer;
          const label = a ? (a.choice === "own" ? `"${a.text ?? ""}"` : (q.choices!.find((c) => c.value === a.choice)?.label ?? a.choice)) : "";
          return (
            <li key={q.id} data-record={q.id}>
              <span className="q-record-q">{q.title || q.body.split("\n")[0].replace(/\*\*/g, "")}</span>
              <span className="small muted">
                {" "}
                {a ? (
                  <>
                    {answerer(a.by)} answered {label}, <LocalTime ms={a.at} iso={new Date(a.at).toISOString()} kind="time" />.
                  </>
                ) : (
                  "Waiting for an answer."
                )}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
