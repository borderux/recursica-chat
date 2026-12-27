// SPDX-License-Identifier: AGPL-3.0-only
// A question on a task (the server: server/src/taskcomments.ts), the same in the task's window
// (screens/BoardTask.tsx) and under the agent's message in the chat (ui/chatquestion.tsx):
// - its title, about the question itself, and the question; in the task's window, whose title already
//   says it (`shown`), the title is said once, there, and the box starts with the question;
// - its options as a table: on the left the option's name, a "Recommended" badge on the one the agent
//   recommends (its reason in a tooltip, on hover, on focus and on a tap, read out by screen readers),
//   and a "Choose this" button; on the right what the option leads to;
// - a last row, "Add my own answer", with a text box, when the question takes one;
// - an option that takes files (`file`, such as "Upload a theme export"): a file picker in its row for
//   one zip, or .json and .css files. Choosing them uploads them to the task and answers with them;
//   the server's reason, if it refuses, shows in the row. Answered, the row lists them as downloads:
//   nothing opens or shows what's in them;
// - for a person who may not answer (work roles), the options without any button, and who may.
// - when the question asks whether its answer trains the agent (`training`), a checkbox with its label
//   under the answer controls, checked by default, sent with the answer (ui/trainingchoice.tsx);
// A click answers at once, through the task's own route, so the chat and the card hold one answer: the
// first one counts, and both show it. Once answered, the chosen row says it once: who chose it, by
// name, and when. The agent's own line after it says only what's new.
// - the question's details, when the agent gave some: what its team reads (a check's score, ids), folded
//   away under "Details" at the bottom, as plain text;
// - one of a series asked one at a time: its place, "2 of 5", and, once answered, that the next comes here;
// - a question with a pick (server/src/questionpick.ts): a dropdown of its choices instead of the table, one
//   or more at once, and, where its answer can be changed, "Change" (ui/questionpick.tsx);
// - a question whose choices sit in small menus (server/src/questionmenus.ts): the menus, then the other
//   choices as buttons (ui/questionmenus.tsx);
// - the picture it is about, with the spot marked (ui/questionpicture.tsx).
// - a question nobody answered in time (server/src/questionclosed.ts): its choices without a button, the one
//   the agent took marked, and a line that says so (ui/questionclosed.tsx). The same for one passed on;
// - where the agent offers it, a button to pass the question on to somebody else (ui/questionpassing.tsx).
// The record of every question and its answer, under the details, is QuestionRecord: each answer as one
// sentence that stands alone, then who chose it and when (ui/answersentence.tsx).
import { useId, useRef, useState, type FormEvent } from "react";
import { api, ApiError, type AnswerFile, type TaskComment } from "../api.ts";
import { DESIGN_ACCEPT, size } from "./files.tsx";
import { useStore } from "../store.tsx";
import { Markdown } from "./Markdown.tsx";
import { MentionedAgents } from "./mention.tsx";
import { LocalTime } from "./localtime.tsx";
import { AnswerSentence, usePersonName } from "./answersentence.tsx";
import { useMayAnswer } from "./workroles.tsx";
import { whoMayAnswer } from "../workroles.ts";
import { PassOn } from "./questionpassing.tsx";
import { questionLine } from "../answersentence.ts";
import { textUnderTitle } from "../questionsaid.ts";
import { trainingView, withTrains } from "../trainingchoice.ts";
import { TrainingChoice } from "./trainingchoice.tsx";
import { QuestionPicture } from "./questionpicture.tsx";
import { QuestionButtons, quickAnswers } from "./questionbuttons.tsx";
import { QuestionMenus } from "./questionmenus.tsx";
import { hasMenus } from "../questionmenus.ts";
import { ClosedQuestion } from "./questionclosed.tsx";
import { closedLead } from "../questionclosed.ts";
import { ChangePick, PickForm } from "./questionpick.tsx";
import { earlierAnswers, pickedLabels } from "../questionpick.ts";
import { nextWords, seriesWords } from "../questionseries.ts";
import "../questioncard.css";
import "../questionseries.css";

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
  const answerer = usePersonName();
  const can = useMayAnswer()(q);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState("");
  const [own, setOwn] = useState("");
  const ownId = useId();
  const ans = q.answer ?? null;
  const choices = q.choices ?? [];
  const [fileRefused, setFileRefused] = useState<{ choice: string; why: string } | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [picking, setPicking] = useState("");
  // whether the answer trains the agent, where the question asks: checked by default
  const [trains, setTrains] = useState(true);
  const answer = (body: { choice: string; files?: string[] } | { text: string }, files?: AnswerFile[]) => {
    if (busy || ans) return;
    setBusy(true);
    return api
      .post<{ comment: TaskComment }>(`/api/tasks/${q.taskId}/comments/${q.id}/answer`, withTrains(body, q, trains))
      .then((r) => {
        onAnswered(r.comment);
        // the question's own event follows over the socket; show the answer now
        onAnswered({ ...q, answer: { by: r.comment.author, choice: "choice" in body ? body.choice : "own", at: r.comment.createdAt, ...("text" in body ? { text: body.text } : {}), ...(files ? { files } : {}), ...(q.training ? { trains } : {}) } });
        setOwn("");
      })
      .catch((e) => {
        // a file choice's refusal shows in its row
        if ("files" in body && e instanceof ApiError && e.status === 400) return setFileRefused({ choice: body.choice, why: e.message });
        // not one of the question's roles: the reason shows here, where they answered
        if (e instanceof ApiError && e.status === 403) return setRefused(e.message);
        fail(e);
        // answered already, or gone: show what the server has now
        if (e instanceof ApiError) reload();
      })
      .finally(() => setBusy(false));
  };
  /** A file choice: upload the picked files to the task, then answer with them. The server checks both. */
  const sendFiles = async (choice: string, picked: File[]) => {
    if (busy || ans || !picked.length) return;
    setFileRefused(null);
    setBusy(true);
    let up: { files: { id: string; name: string; size: number }[] };
    try {
      up = await api.upload(`/api/tasks/${q.taskId}/files`, picked);
    } catch (e) {
      setBusy(false);
      if (e instanceof ApiError && e.status < 500) return setFileRefused({ choice, why: e.message });
      return fail(e);
    }
    setBusy(false);
    await answer({ choice, files: up.files.map((f) => f.id) }, up.files.map((f) => ({ ...f, sha256: "" })));
  };
  const sendOwn = (e: FormEvent) => {
    e.preventDefault();
    const text = own.trim();
    if (text) answer({ text });
  };
  const live = !ans && !q.closed && can;
  const who = q.forPerson ? q.forPerson.name || "someone else" : whoMayAnswer(q.workRoles);
  // the window's title already says it: said once
  const said = !!q.title && shown.includes(q.title);
  const text = textUnderTitle(q.title, q.body); // the question once, not in its title and again under it
  const step = seriesWords(q);
  const next = nextWords(q);
  return (
    <section className="bt-answer q-card" aria-label={q.title || `${name} needs you`} data-open-question={q.id}>
      {step && <div className="q-step" data-question-step={step}>{step}</div>}
      {!said && <div className="q-title">{q.title || (ans || q.closed ? `${name} asked` : `${name} needs you`)}</div>}
      {text && <div className="q-body">{q.author.type === "agent" ? <MentionedAgents.Provider value={q.mentioned}><Markdown text={text} /></MentionedAgents.Provider> : text}</div>}
      {q.picture && <QuestionPicture picture={q.picture} />}
      {!ans && !q.closed && !can && <p className="small q-who">{who ? `Only ${who} can answer this.` : "Only someone with a role can answer this."}</p>}
      {q.closed ? (
        <ClosedQuestion q={q} />
      ) : q.pick ? (
        ans ? (
          <div className="q-taken" data-option={ans.choice}>
            <b>{pickedLabels(q)}</b> <AnsweredBy words="Chosen by" by={answerer(ans.by)} at={ans.at} />
            <ChangePick q={q} onAnswered={onAnswered} reload={reload} />
          </div>
        ) : live ? (
          <PickForm q={q} trains={trains} onAnswered={onAnswered} reload={reload} />
        ) : (
          <ul className="q-pick-names small muted">{choices.map((c) => <li key={c.value}>{c.label}</li>)}</ul>
        )
      ) : hasMenus(q) ? (
        <QuestionMenus q={q} live={live} busy={busy} by={ans && <AnsweredBy words="Chosen by" by={answerer(ans.by)} at={ans.at} />} onChoose={(choice) => void answer({ choice })} onOwn={(text) => void answer({ text })} />
      ) : quickAnswers(q) ? (
        <QuestionButtons q={q} live={live} busy={busy} by={ans && <AnsweredBy words="Chosen by" by={answerer(ans.by)} at={ans.at} />} onChoose={(choice) => void answer({ choice })} />
      ) : (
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
                  {live && !c.file && (
                    <button type="button" className="btn sm q-choose" data-choice={c.value} disabled={busy} aria-label={`Choose this: ${c.label}`} onClick={() => answer({ choice: c.value })}>
                      Choose this
                    </button>
                  )}
                  {live && c.file && (
                    <button
                      type="button"
                      className="btn sm q-choose"
                      data-choice={c.value}
                      disabled={busy}
                      aria-label={`Choose files: ${c.label}`}
                      onClick={() => {
                        setPicking(c.value);
                        picker.current?.click();
                      }}
                    >
                      {busy && picking === c.value ? "Uploading…" : "Choose files"}
                    </button>
                  )}
                  {chosen && <AnsweredBy words="Chosen by" by={answerer(ans!.by)} at={ans!.at} />}
                </th>
                <td>
                  {c.description ?? ""}
                  {c.file && !ans && live && <p className="small muted q-file-hint">One .zip, or up to 8 .json and .css files, 5 MB each.</p>}
                  {c.file && fileRefused?.choice === c.value && !ans && (
                    <p className="small wr-refused q-file-refused" role="alert">
                      {fileRefused.why}
                    </p>
                  )}
                  {chosen && !!ans?.files?.length && (
                    <ul className="q-files">
                      {ans.files.map((f) => (
                        <li key={f.id}>
                          <a className="file-chip" href={`/api/files/${encodeURIComponent(f.id)}`} download={f.name} rel="noopener">
                            <span className="file-name">{f.name}</span>
                            <span className="file-size">{size(f.size)}</span>
                          </a>
                        </li>
                      ))}
                    </ul>
                  )}
                </td>
              </tr>
            );
          })}
          {q.ownAnswer && (live || ans?.choice === "own") && (
            <tr data-option="own" className={ans ? "q-chosen" : ""}>
              <th scope="row">
                <label className="q-name" htmlFor={ownId}>
                  {ans ? "Their own answer" : "Add my own answer"}
                </label>
                {ans && <AnsweredBy words="By" by={answerer(ans.by)} at={ans.at} />}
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
      )}
      {live && choices.some((c) => c.file) && (
        <input
          ref={picker}
          type="file"
          multiple
          accept={DESIGN_ACCEPT}
          hidden
          aria-label="Choose files to answer with"
          data-file-answer
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? []);
            e.target.value = "";
            void sendFiles(picking, picked);
          }}
        />
      )}
      {live && q.passOn && <PassOn q={q} busy={busy} onPassed={onAnswered} reload={reload} />}
      <TrainingChoice view={trainingView(q, live, trains)} busy={busy} onChange={setTrains} />
      {/* the answer, said once: on its row; this only tells a screen reader that it's in */}
      <div className="q-live" aria-live="polite">
        {ans ? <AnswerSentence q={q} /> : ""}
      </div>
      {next && <p className="small q-next" role="status">{next}</p>}
      {refused && !ans && !q.closed && (
        <div className="small wr-refused" role="alert">
          {refused}
        </div>
      )}
      {/* what the agent's team reads (scores, ids): folded away, as plain text, never needed to answer */}
      {q.details && (
        <details className="q-details" data-question-details>
          <summary className="small">Details</summary>
          <div className="small q-details-text">{q.details}</div>
        </details>
      )}
    </section>
  );
}

/** What was asked on a task and how it was answered, under its details: never as comments. */
export function QuestionRecord({ list, onAnswered, reload }: { list: TaskComment[] | null; onAnswered: (a: TaskComment) => void; reload: () => void }) {
  const asked = (list ?? []).filter((c) => !c.deleted && !!c.choices?.length);
  const answerer = usePersonName();
  if (!asked.length) return null;
  return (
    <section className="q-record" aria-label="Questions and answers">
      <div className="bt-h">Questions and answers</div>
      <ol>
        {asked.map((q) =>
          q.answer ? (
            // the answer as one sentence that stands alone, then who chose it and when
            <li key={q.id} data-record={q.id}>
              <AnswerSentence q={q} files />
              {q.pick && <ChangePick q={q} onAnswered={onAnswered} reload={reload} />}
              {earlierAnswers(q, list ?? []).map((a) => (
                <div key={a.id} className="small muted" data-earlier-answer>
                  Before: {a.body}, <LocalTime ms={a.createdAt} iso={new Date(a.createdAt).toISOString()} kind="time" />, by {answerer(a.author)}.
                </div>
              ))}
            </li>
          ) : q.closed ? (
            <li key={q.id} data-record={q.id}>
              {closedLead(q)}, <LocalTime ms={q.closed.at} iso={new Date(q.closed.at).toISOString()} kind="time" />.
            </li>
          ) : (
            <li key={q.id} data-record={q.id}>
              <span className="q-record-q">{questionLine(q)}</span> <span className="small muted">Waiting for an answer.</span>
            </li>
          ),
        )}
      </ol>
    </section>
  );
}

/** Under the answer's row, the one place the card says it: who answered, and when. */
function AnsweredBy({ words, by, at }: { words: string; by: string; at: number }) {
  return (
    <span className="small q-by" data-answered-by>
      {words} <b>{by}</b> <LocalTime ms={at} iso={new Date(at).toISOString()} kind="time" />
    </span>
  );
}
