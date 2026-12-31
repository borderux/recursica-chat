// SPDX-License-Identifier: AGPL-3.0-only
// The dropdown a person answers a question from (server/src/questionpick.ts), on the question's card in the
// task's window and in the chat, and in the window's record of questions and answers:
// - a button that opens the list right under it, so nothing is covered and "Use this" stays in reach.
//   The list is real checkboxes, or radio buttons when only one may be picked, so the keyboard and a
//   screen reader work as they do anywhere. The arrows move in it, Escape closes it;
// - a choice that can't be picked is in the list with its reason. It takes focus, so the reason is read;
// - "Use this" is off until something is picked. Nothing is picked beforehand;
// - the question may give that button its own words, and up to three choices of its own buttons beside it,
//   such as "Use no project": one click answers with that one;
// - "Change", where the answer can be changed: the same list, starting from the answer that counts now.
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { api, ApiError, type TaskComment } from "../api.ts";
import { useStore } from "../store.tsx";
import { useMyRoles } from "./workroles.tsx";
import { mayAnswer } from "../workroles.ts";
import { withTrains } from "../trainingchoice.ts";
import { questionLine } from "../answersentence.ts";
import { afterClick, besides, canUse, dropdownWords, listed } from "../questionpick.ts";
import type { Picked } from "./questiontakes.tsx";
import "../questionpick.css";

interface FormProps {
  q: TaskComment;
  /** Whether a first answer trains the agent, where the question asks. A changed answer keeps the last one's. */
  trains?: boolean;
  /** Changing an answer: the list starts open, and `onClose` puts it away. */
  onClose?: () => void;
  onAnswered: (a: TaskComment) => void;
  reload: () => void;
  /** What is picked and not sent yet, when it can be sent (questiontakes.tsx). */
  onPicked?: (p: Picked) => void;
}

export function PickForm({ q, trains = true, onClose, onAnswered, reload, onPicked }: FormProps) {
  const { fail } = useStore();
  const id = useId();
  const [open, setOpen] = useState(!!onClose);
  const [picked, setPicked] = useState<string[]>((q.answer?.choices ?? []).filter((v) => !q.pick?.beside?.includes(v)));
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState("");
  const opener = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const choices = listed(q);
  const asked = questionLine(q);
  const words = dropdownWords(q, picked);
  useEffect(() => {
    if (onClose) opener.current?.focus();
    // once, when "Change" opens it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    onPicked?.(canUse(q, picked) ? { choices: choices.filter((c) => picked.includes(c.value)).map((c) => c.value) } : undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked]);
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (canUse(q, picked)) answer(choices.filter((c) => picked.includes(c.value)).map((c) => c.value));
  };
  const answer = (sent: string[]) => {
    if (busy) return;
    setBusy(true);
    setRefused("");
    const keeps = q.answer ? (q.answer.trains ?? null) : trains;
    api
      .post<{ comment: TaskComment }>(`/api/tasks/${q.taskId}/comments/${q.id}/answer`, keeps === null ? { choices: sent } : withTrains({ choices: sent }, q, keeps))
      .then((r) => {
        onAnswered(r.comment);
        // the question's own event follows over the socket; show the answer now
        onAnswered({ ...q, answer: { by: r.comment.author, choice: sent[0], choices: sent, at: r.comment.createdAt, ...(q.training && keeps !== null ? { trains: keeps } : {}) } });
        onClose?.();
      })
      .catch((x) => {
        if (x instanceof ApiError && x.status < 500) setRefused(x.message);
        else fail(x);
        // answered already, or gone: show what the server has now
        if (x instanceof ApiError) reload();
      })
      .finally(() => setBusy(false));
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Escape" && open) {
      // the list closes first; the window closes on the next Escape
      e.stopPropagation();
      setOpen(false);
      opener.current?.focus();
      return;
    }
    const boxes = [...(list.current?.querySelectorAll<HTMLInputElement>("input") ?? [])];
    const at = boxes.indexOf(e.target as HTMLInputElement);
    if (at >= 0 && e.key === "Enter") {
      // Enter picks, as Space does: it never sends an answer half picked
      e.preventDefault();
      boxes[at].click();
    } else if (at >= 0 && q.pick?.many && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      boxes[at + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
    } else if (at < 0 && e.key === "ArrowDown" && e.target === opener.current) {
      e.preventDefault();
      setOpen(true);
      requestAnimationFrame(() => (list.current?.querySelector<HTMLInputElement>("input:checked") ?? list.current?.querySelector<HTMLInputElement>("input"))?.focus());
    }
  };
  return (
    <form className="q-pick" onSubmit={send} onKeyDown={keys} data-question-pick={q.id}>
      <button ref={opener} type="button" className="input q-pick-open" aria-expanded={open} aria-controls={open ? `${id}-list` : undefined} aria-label={`${asked} ${words}`} onClick={() => setOpen(!open)}>
        <span className={picked.length ? "" : "muted"}>{words}</span>
        <span className="q-pick-arrow" aria-hidden="true" />
      </button>
      {open && (
        <div ref={list} id={`${id}-list`} className="q-pick-list" role={q.pick?.many ? "group" : "radiogroup"} aria-label={asked}>
          {choices.map((c, i) => {
            const why = c.unavailable ?? c.description;
            return (
              <label key={c.value} className={"q-pick-row" + (c.unavailable ? " q-pick-off" : "")} data-choice={c.value}>
                <input
                  type={q.pick?.many ? "checkbox" : "radio"}
                  name={`${id}-choice`}
                  checked={picked.includes(c.value)}
                  aria-disabled={c.unavailable ? true : undefined}
                  aria-labelledby={`${id}-l${i}`}
                  aria-describedby={why ? `${id}-w${i}` : undefined}
                  onChange={() => setPicked(afterClick(q, picked, c))}
                />
                <span>
                  <span id={`${id}-l${i}`} className="q-pick-label">
                    {c.label}
                  </span>
                  {why && (
                    <span id={`${id}-w${i}`} className="small q-pick-why">
                      {why}
                    </span>
                  )}
                </span>
              </label>
            );
          })}
        </div>
      )}
      <div className="q-pick-f">
        <button className="btn sm primary" disabled={busy || !canUse(q, picked)}>
          {q.pick?.button ?? "Use this"}
        </button>
        {besides(q).map((c) => (
          <button key={c.value} type="button" className="btn sm" data-choice={c.value} disabled={busy || !canUse(q, [c.value])} onClick={() => answer([c.value])}>
            {c.label}
          </button>
        ))}
        {onClose && (
          <button type="button" className="btn sm" onClick={onClose}>
            Keep it as it is
          </button>
        )}
      </div>
      {refused && (
        <p className="small wr-refused" role="alert">
          {refused}
        </p>
      )}
    </form>
  );
}

/** "Change" beside an answer that can be changed, for a person who may answer; then the dropdown in its place. */
export function ChangePick({ q, onAnswered, reload }: Pick<FormProps, "q" | "onAnswered" | "reload">) {
  const can = mayAnswer(q, useMyRoles());
  const [changing, setChanging] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const was = useRef(false);
  useEffect(() => {
    if (was.current && !changing) button.current?.focus();
    was.current = changing;
  }, [changing]);
  if (!q.pick?.again || !q.answer || !can) return null;
  if (changing) return <PickForm q={q} onClose={() => setChanging(false)} onAnswered={onAnswered} reload={reload} />;
  return (
    <button ref={button} type="button" className="btn sm q-pick-change" aria-label={`Change the answer: ${questionLine(q)}`} onClick={() => setChanging(true)}>
      Change
    </button>
  );
}
