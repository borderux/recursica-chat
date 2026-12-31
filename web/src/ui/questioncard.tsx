// SPDX-License-Identifier: AGPL-3.0-only
// A question on a task (the server: server/src/taskcomments.ts), the same in the task's window
// (screens/BoardTask.tsx) and under the agent's message in the chat (ui/chatquestion.tsx):
// - its title, about the question itself, and the question; in the question's window, whose title already
//   says it (`shown`), the title is said once, there, and the box starts with what else there is to say;
// - a named button that opens the thing it's about in a new tab (`link`, server/src/questioncards.ts);
// - its options as buttons in a row (ui/questionbuttons.tsx), or, when one has something to say beside it,
//   as a table: on the left a button that carries the option's own name, a "Recommended"
//   badge on the one the agent recommends (its reason in a tooltip, on hover, on focus and on a tap, read
//   out by screen readers); on the right what the option leads to;
// - under them the one text field, for a change to ask for or an answer in the person's own words
//   (answerfield.ts, ui/answerfield.tsx): an option that waits for words is answered with them, at once;
// - an option that needs one more thing opens a list or a short field under the options (ui/choiceinput.tsx);
// - an option that takes files (`file`, such as "Upload a theme export"): its button opens a file picker for
//   one zip, or .json and .css files. Choosing them uploads them to the task and answers with them;
//   the server's reason, if it refuses, shows in the row;
// - for a person who may not answer (work roles), the options without any button, and who may.
// - when the question asks whether its answer trains the agent (`training`), a checkbox with its label
//   under the answer controls, checked by default, sent with the answer (ui/trainingchoice.tsx);
// - the question's details, when the agent gave some: what its team reads (a check's score, ids), folded
//   away under "Details" at the bottom, as plain text;
// - one of a series asked one at a time: its place, "2 of 5", and, once answered, that the next comes here;
// - a question with a pick (server/src/questionpick.ts): a dropdown of its choices instead of the table, one
//   or more at once, and, where its answer can be changed, "Change" (ui/questionpick.tsx);
// - a question whose choices sit in small menus (server/src/questionmenus.ts): the menus, then the other
//   choices as buttons (ui/questionmenus.tsx);
// - the picture it is about, with the spot marked (ui/questionpicture.tsx), or several (ui/questionpictures.tsx);
// - several questions answered with one button, or in a window (ui/questiongroups.tsx).
// - a question nobody answered in time (server/src/questionclosed.ts): one line in the chat says so and what the
//   agent took; the window keeps the choices, without a button (ui/questionclosed.tsx).
// - a question with a time limit (server/src/questiontakes.ts): what its agent will take, counting down on it.
// A click answers at once, through the task's own route, so the chat and the card hold one answer: the
// first one counts, and both show it. Once answered, the whole card in the chat is one short line that
// opens the window: "Use the light one, chosen by Person A". The window says what was chosen, who chose it
// and when, with the files or the words that came with it, and its button, details and training choice stay
// to look at. It never says "done": a no is an answer like any other. Once its task is finished without an
// answer, the card says so, and there is nothing to answer.
// The record of every question and its answer, under the details, is QuestionRecord: each answer as one
// sentence that stands alone, then who chose it and when (ui/answersentence.tsx).
import { useId, useRef, useState } from "react";
import { api, ApiError, type AnswerFile, type TaskComment } from "../api.ts";
import { DESIGN_ACCEPT } from "./files.tsx";
import { Icon } from "./ui.tsx";
import { useStore } from "../store.tsx";
import { Markdown } from "./Markdown.tsx";
import { MentionedAgents } from "./mention.tsx";
import { LocalTime } from "./localtime.tsx";
import { AnswerSentence, ChosenLine, usePersonName } from "./answersentence.tsx";
import { useMyRoles } from "./workroles.tsx";
import { mayAnswer, whoMayAnswer } from "../workroles.ts";
import { questionLine } from "../answersentence.ts";
import { questionHeading, textUnderTitle, wholeTitle } from "../questionsaid.ts";
import { answerField, buttonChoices, changeChoice, fieldAnswer, turn, OWN } from "../answerfield.ts";
import { boardUrl, NO_FILTERS } from "../board.ts";
import { AnswerFieldForm } from "./answerfield.tsx";
import { asksMore } from "../choiceinputs.ts";
import { ChoiceInput } from "./choiceinput.tsx";
import { trainingView, withTrains } from "../trainingchoice.ts";
import { TrainingChoice } from "./trainingchoice.tsx";
import { QuestionPicture } from "./questionpicture.tsx";
import { QuestionPictures } from "./questionpictures.tsx";
import { useWords } from "./writeto.tsx";
import { DecidedList } from "./decidedlist.tsx";
import { PageList } from "./pagelist.tsx";
import { GroupsButton, QuestionGroups, type GroupsAnswer } from "./questiongroups.tsx";
import { QuestionButtons, quickAnswers } from "./questionbuttons.tsx";
import { QuestionMenus } from "./questionmenus.tsx";
import { hasMenus } from "../questionmenus.ts";
import { ChangeTaken, Taking, TakingAgain, useBegin } from "./questiontakes.tsx";
import { canChange } from "../questiontakes.ts";
import { ClosedQuestion } from "./questionclosed.tsx";
import { closedLead } from "../questionclosed.ts";
import { Newest } from "./questionclosed.tsx";
import { ChangePick, PickForm } from "./questionpick.tsx";
import { earlierAnswers } from "../questionpick.ts";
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

/** `shown`: the titles its window says already, none in the chat. `note`: the words the person sent with their choice. `closed`: its task is finished. */
export function QuestionCard({ q, name, onAnswered, reload, shown = [], note = "", closed = false }: { closed?: boolean; q: TaskComment; name: string; onAnswered: (a: TaskComment) => void; reload: () => void; shown?: readonly string[]; note?: string }) {
  const { fail } = useStore();
  const mine = useMyRoles();
  const can = mayAnswer(q, mine);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState("");
  // the choice whose button turned the text field to it (answerfield.ts)
  const [turned, setTurned] = useState("");
  const ans = q.answer ?? null;
  const choices = q.choices ?? [];
  const [fileRefused, setFileRefused] = useState<{ choice: string; why: string } | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [picking, setPicking] = useState("");
  // whether the answer trains the agent, where the question asks: checked by default
  const [trains, setTrains] = useState(true);
  const answer = (body: { choice: string; files?: string[]; note?: string; value?: string } | { choice: string; text: string; decided: string } | { text: string }, files?: AnswerFile[], given?: { value: string; label: string }) => {
    if (busy || ans) return;
    setBusy(true);
    return api
      .post<{ comment: TaskComment }>(`/api/tasks/${q.taskId}/comments/${q.id}/answer`, withTrains(body, q, trains))
      .then((r) => {
        onAnswered(r.comment);
        // the question's own event follows over the socket; show the answer now
        onAnswered({ ...q, answer: { by: r.comment.author, choice: "choice" in body ? body.choice : "own", at: r.comment.createdAt, ...("text" in body ? { text: body.text } : {}), ...("decided" in body ? { decided: body.decided, said: r.comment.body } : {}), ...(files ? { files } : {}), ...(given ? { given } : {}), ...(q.training ? { trains } : {}) } });
        if ("note" in body) reload(); // the words went on the task as their own comment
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
  /** A choice's button: it answers at once, turns the text field to a choice that waits for words, or opens what the choice asks for. */
  const waits = (c?: (typeof choices)[number]) => !!c?.note || asksMore(c);
  const take = (choice: string) => (write && choices.find((c) => c.value === choice)?.note ? write({ choice }) : waits(choices.find((c) => c.value === choice)) ? setTurned((now) => turn(now, choice)) : void answer({ choice }));
  // its agent closed it because nobody answered in time
  const lapsed = !ans && !!q.closed;
  const live = !ans && can && !closed && !lapsed;
  const over = !ans && closed && !lapsed;
  // the first click or letter in the card, and nothing is taken by itself any more
  const { begins, picks } = useBegin(q, live, onAnswered);
  const onRow = live && !!q.takes?.choice && !q.takes.chosen && !q.pick && !q.groups && !hasMenus(q) && !quickAnswers(q);
  const who = whoMayAnswer(q.workRoles);
  const inWindow = shown.length > 0;
  // one line in the chat: answered, or closed by its agent
  const short = !!ans || (lapsed && !inWindow);
  // the window's title already says it: said once
  const heading = questionHeading(q);
  const said = !!heading && shown.includes(heading);
  const text = textUnderTitle(q.title || (said ? heading : ""), q.body); // the question once, not in its title and again under it
  const more = live ? choices.find((c) => c.value === turned && asksMore(c)) : undefined;
  // one field at a time
  const field = live && !more ? answerField(q, turned) : null;
  const [begin, setBegin] = useState<{ text: string }>();
  // in a chat its words are written in the message field at the bottom, not here (writeto.ts)
  const write = useWords(q, onAnswered, reload);
  // several questions at once: the server's own answer is shown, since it says all of it in one line
  const answerGroups = (a: GroupsAnswer) => {
    if (busy || ans) return Promise.resolve(false);
    setBusy(true);
    return api
      .post<{ comment: TaskComment }>(`/api/tasks/${q.taskId}/comments/${q.id}/answer`, withTrains(a, q, trains))
      .then((r) => {
        onAnswered(r.comment);
        onAnswered({ ...q, answer: { by: r.comment.author, choice: a.choice, groups: a.groups, said: r.comment.body, at: r.comment.createdAt } });
        return true;
      })
      .catch((e) => {
        // what's missing is said on the form; answered already, or gone: show what the server has now
        if (e instanceof ApiError && e.status !== 400) reload();
        throw e;
      })
      .finally(() => setBusy(false));
  };
  const card = useRef<HTMLElement>(null);
  const closeMore = () => {
    card.current?.querySelector<HTMLElement>(`button[data-choice="${turned}"]`)?.focus();
    setTurned("");
  };
  // its groups in a window: the button stands in the row of the others
  const editAll = live && q.groupsButton ? <GroupsButton q={q} busy={busy} onSend={answerGroups} /> : null;
  const step = seriesWords(q);
  const next = nextWords(q);
  return (
    <section ref={card} className={ans || over || lapsed ? "q-card q-answered" : "bt-answer q-card"} aria-label={wholeTitle(q) || (ans || lapsed ? `${name} asked` : `${name} needs input`)} data-open-question={q.id} onClickCapture={begins} onInputCapture={begins}>
      {!short && step && <div className="q-step" data-question-step={step}>{step}</div>}
      {!short && !said && <div className="q-title">{wholeTitle(q) || (lapsed ? `${name} asked` : `${name} needs input`)}</div>}
      {!short && text && <div className="q-body">{q.author.type === "agent" ? <MentionedAgents.Provider value={q.mentioned}><Markdown text={text} /></MentionedAgents.Provider> : text}</div>}
      {!short && q.picture && <QuestionPicture picture={q.picture} />}
      {!short && q.pictures && <QuestionPictures pictures={q.pictures} onAsk={live && changeChoice(q) ? (label) => (write ? write({ choice: changeChoice(q)!.value }, `${label}: `) : (setTurned(""), setBegin({ text: `${label}: ` }))) : undefined} />}
      {!short && q.decided && <DecidedList q={q} busy={busy} onWrite={live && write ? (l) => write({ decided: l.id, label: l.label }) : undefined} onWords={live ? (decided, text) => void answer({ choice: "change", text, decided }) : undefined} />}
      {!short && q.pages && <PageList q={q} onChanged={live && q.pagesEdit ? onAnswered : undefined} />}
      {q.link && (!short || inWindow) && (
        <a className="btn sm q-look" href={q.link.url} target="_blank" rel="noopener noreferrer nofollow" data-question-link>
          {q.link.label}
          <Icon n="arrow" size="sm" />
        </a>
      )}
      {over && <p className="small muted q-closed" data-question-closed>This question is closed. Nobody answered it.</p>}
      {!ans && !over && !lapsed && !can && !(inWindow && who) && <p className="small q-who">{who ? `Only ${who} can answer this.` : "Only someone with a role can answer this."}</p>}
      {lapsed && <ClosedQuestion q={q} short={!inWindow} />}
      {lapsed && canChange(q) && <div><ChangeTaken q={q} onChanged={onAnswered} reload={reload} /></div>}
      {!ans && !over && !lapsed && q.notice && <p className="small q-notice" data-notice>{q.notice}</p>}
      {ans || over || lapsed ? null : q.pick ? (
        live ? (
          <PickForm q={q} trains={trains} onPicked={picks} onAnswered={onAnswered} reload={reload} />
        ) : (
          <ul className="q-pick-names small muted">{choices.map((c) => <li key={c.value}>{c.label}</li>)}</ul>
        )
      ) : q.groups && !q.groupsButton ? (
        live && <QuestionGroups q={q} busy={busy} onPicked={picks} onSend={answerGroups} />
      ) : hasMenus(q) ? (
        <QuestionMenus q={q} live={live} busy={busy} turned={turned} onChoose={take} />
      ) : quickAnswers(q) ? (
        <QuestionButtons q={q} live={live} busy={busy} turned={turned} onChoose={take}>{editAll}</QuestionButtons>
      ) : (
        <table className="q-options">
          <tbody>
            {(live ? buttonChoices(q) : choices).map((c) => (
              <tr key={c.value} data-option={c.value}>
                <th scope="row">
                  <div className="q-name">
                    {live ? (
                      <button
                        type="button"
                        className="btn sm q-choose"
                        data-choice={c.value}
                        disabled={busy}
                        aria-pressed={c.note ? turned === c.value : undefined}
                        aria-expanded={asksMore(c) ? turned === c.value : undefined}
                        onClick={() => {
                          if (!c.file) return take(c.value);
                          setPicking(c.value);
                          picker.current?.click();
                        }}
                      >
                        {c.file && busy && picking === c.value ? "Uploading" : c.label}
                      </button>
                    ) : (
                      <span>{c.label}</span>
                    )}
                    {c.recommended && <Recommended reason={c.reason} />}
                  </div>
                  {onRow && c.value === q.takes!.choice && <Taking q={q} />}
                </th>
                <td>
                  {c.description ?? ""}
                  {c.file && live && <p className="small muted q-file-hint">One .zip, or up to 8 .json and .css files, 5 MB each.</p>}
                  {c.file && fileRefused?.choice === c.value && (
                    <p className="small wr-refused q-file-refused" role="alert">
                      {fileRefused.why}
                    </p>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {live && <TakingAgain q={q} />}
      {live && !onRow && <Taking q={q} />}
      {!quickAnswers(q) && editAll}
      {more && <ChoiceInput key={more.value} c={more} busy={busy} onSend={(given) => void answer({ choice: more.value, value: given.value }, undefined, given)} onClose={closeMore} />}
      {field && write && (
        <button type="button" className="btn sm q-write" data-write={field.value} title={field.hint} disabled={busy} onClick={() => write(field.value === OWN ? { own: true } : { choice: field.value })}>
          {field.label}
        </button>
      )}
      {field && !write && <AnswerFieldForm key={q.id} question={q.id} field={field} turned={!!turned} begin={begin} busy={busy} onSend={(t) => void answer(fieldAnswer(field, t))} />}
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
      {!over && !lapsed && (!ans || inWindow) && <TrainingChoice view={trainingView(q, live, trains)} busy={busy} onChange={setTrains} />}
      {/* the answer in one short line, in the place a screen reader already listens to: it says it too */}
      <div className={ans ? "q-said" : "q-live"} data-answered-by={ans ? ans.choice : undefined} aria-live="polite">
        {ans && !inWindow ? (
          <ChosenLine q={q} href={boardUrl({ ...NO_FILTERS, allDone: false }, q.taskId)} />
        ) : ans ? (
          <>
            <AnswerSentence q={q} files short={said} />
            {note && <span className="q-said-note"> "{note}"</span>}
          </>
        ) : (
          ""
        )}
      </div>
      {ans && q.pick && <ChangePick q={q} onAnswered={onAnswered} reload={reload} />}
      {next && !closed && <p className="small q-next" role="status">{next}</p>}
      {refused && !ans && !lapsed && (
        <div className="small wr-refused" role="alert">
          {refused}
        </div>
      )}
      {/* what the agent's team reads (scores, ids): folded away, as plain text, never needed to answer */}
      {q.details && (!short || inWindow) && (
        <details className="q-details" data-question-details>
          <summary className="small">Details</summary>
          <div className="small q-details-text">{q.details}</div>
        </details>
      )}
    </section>
  );
}

/** What was asked on a task and how it was answered, under its details: never as comments. */
export function QuestionRecord({ list, chatId, onAnswered, reload, closed = false }: { closed?: boolean; chatId: string; list: TaskComment[] | null; onAnswered: (a: TaskComment) => void; reload: () => void }) {
  const asked = (list ?? []).filter((c) => !c.deleted && !!c.choices);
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
              <Newest q={q} chatId={chatId} text={closedLead(q)} />, <LocalTime ms={q.closed.at} iso={new Date(q.closed.at).toISOString()} kind="time" />.
            </li>
          ) : (
            <li key={q.id} data-record={q.id}>
              <span className="q-record-q">{questionLine(q)}</span> <span className="small muted">{closed ? "Nobody answered." : "Waiting for an answer."}</span>
            </li>
          ),
        )}
      </ol>
    </section>
  );
}
