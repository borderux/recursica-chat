// SPDX-License-Identifier: AGPL-3.0-only
// Passing a question on (../questionpassing.ts; the server: server/src/questionpassing.ts): a button under the
// question's choices, in the asking agent's words, and its list. First the roles, each with the people in this
// chat who have it, and "Someone else by name". A role nobody here has opens the people outside the chat who
// have it, for a person who may add them. One click sends it. Escape goes back a step, then closes the list.
import { useEffect, useId, useRef, useState } from "react";
import { api, ApiError, type TaskComment } from "../api.ts";
import { useStore } from "../store.tsx";
import { ADD_LABEL, ADD_WORDS, NO_ROLE_WORDS, openLabel, roleLine, type PassList, type PassPerson, type PassRole } from "../questionpassing.ts";
import "../questionpassing.css";

/** With more people than this by name, a search box. */
const SEARCH_FROM = 8;
type Send = { to?: string; person?: string; add?: boolean };

export function PassOn({ q, busy, onPassed, reload }: { q: TaskComment; busy: boolean; onPassed: (q: TaskComment) => void; reload: () => void }) {
  const { fail } = useStore();
  const [list, setList] = useState<PassList | null>(null);
  const [step, setStep] = useState<"" | "roles" | "name" | PassRole>("");
  const [sending, setSending] = useState(false);
  const [why, setWhy] = useState("");
  const [find, setFind] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const path = `/api/tasks/${q.taskId}/comments/${q.id}/pass-on`;
  const off = busy || sending;
  // each step starts at its top, for the keyboard and a screen reader
  useEffect(() => {
    if (step && list) panel.current?.focus();
  }, [step, list]);
  if (!q.passOn) return null;
  const failed = (e: unknown) => {
    if (!(e instanceof ApiError) || e.status >= 500) return fail(e);
    setWhy(e.message);
    if (e.status === 409) reload();
  };
  const read = async () => setList(await api.get<PassList>(path));
  const open = async () => {
    setWhy("");
    setFind("");
    setSending(true);
    try {
      await read();
      setStep("roles");
    } catch (e) {
      failed(e);
    } finally {
      setSending(false);
    }
  };
  const close = () => {
    setStep("");
    setWhy("");
    button.current?.focus();
  };
  const back = () => {
    setWhy("");
    if (step === "roles") close();
    else setStep("roles");
  };
  const send = async (body: Send) => {
    if (off) return;
    setSending(true);
    setWhy("");
    try {
      onPassed((await api.post<{ comment: TaskComment }>(path, body)).comment);
    } catch (e) {
      failed(e);
      // who is here, or who has which role, may have changed
      if (e instanceof ApiError && e.status < 500 && e.status !== 409) await read().catch(() => {});
    } finally {
      setSending(false);
    }
  };
  const person = (p: PassPerson, body: Send) => (
    <li key={p.id} data-pass-person={p.handle}>
      <span className="q-pass-who">
        <b>{p.name}</b> <span className="muted">@{p.handle}</span>
        {!p.canAnswer && <span className="small muted q-pass-note">{NO_ROLE_WORDS}</span>}
      </span>
      {p.canAnswer && (
        <button type="button" className="btn sm" disabled={off} aria-label={body.add ? `${ADD_LABEL}: ${p.name}` : `Ask ${p.name}`} onClick={() => void send(body)}>
          {body.add ? ADD_LABEL : "Ask"}
        </button>
      )}
    </li>
  );
  const role = typeof step === "object" ? step : undefined;
  const match = (p: PassPerson) => `${p.name} ${p.handle}`.toLowerCase().includes(find.trim().toLowerCase());
  const here = list?.people.here.filter(match) ?? [];
  const outside = list?.people.outside.filter(match) ?? [];
  return (
    <div className="q-pass">
      <button ref={button} type="button" className="linkbtn q-pass-open" data-pass-on aria-expanded={!!step} disabled={off} onClick={() => (step ? close() : void open())}>
        {q.passOn.label}
      </button>
      {step && list && (
        <div
          ref={panel}
          tabIndex={-1}
          role="group"
          aria-labelledby={titleId}
          className="q-pass-panel"
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.stopPropagation(); // the list first, the window on the next Escape
            back();
          }}
        >
          <div className="q-pass-head">
            <b id={titleId}>{role ? `Nobody in this chat has the role ${role.label}` : step === "name" ? "Who should answer this?" : "Who should answer this instead?"}</b>
            {step !== "roles" && (
              <button type="button" className="linkbtn" onClick={back}>
                Back
              </button>
            )}
          </div>
          {step === "roles" && (
            <ul className="q-pass-list">
              {list.roles.map((r) => (
                <li key={r.value} data-pass-role={r.value}>
                  <span className="q-pass-who">
                    <b>{r.label}</b>
                    <span className="small muted q-pass-note">{roleLine(r)}</span>
                  </span>
                  {r.here.length ? (
                    <button type="button" className="btn sm" disabled={off} aria-label={`Ask: ${r.label}`} onClick={() => void send({ to: r.value })}>
                      Ask
                    </button>
                  ) : (
                    <button type="button" className="btn sm" disabled={off} aria-label={`Choose: ${r.label}`} onClick={() => setStep(r)}>
                      Choose
                    </button>
                  )}
                </li>
              ))}
              <li data-pass-role="by-name">
                <span className="q-pass-who">
                  <b>Someone else by name</b>
                </span>
                <button type="button" className="btn sm" disabled={off} aria-label="Choose someone else by name" onClick={() => setStep("name")}>
                  Choose
                </button>
              </li>
            </ul>
          )}
          {role && (
            <>
              {role.outside.length > 0 && (
                <>
                  <p className="small q-pass-add">{ADD_WORDS}</p>
                  <ul className="q-pass-list">{role.outside.map((p) => person(p, { to: role.value, person: p.id, add: true }))}</ul>
                </>
              )}
              <button type="button" className="btn sm" data-pass-open disabled={off} onClick={() => void send({ to: role.value })}>
                {openLabel(role.label)}
              </button>
            </>
          )}
          {step === "name" && (
            <>
              {list.people.here.length + list.people.outside.length > SEARCH_FROM && <input className="input sm" type="search" aria-label="Search people" placeholder="Search people" value={find} onChange={(e) => setFind(e.target.value)} />}
              {here.length > 0 && <ul className="q-pass-list" aria-label="In this chat">{here.map((p) => person(p, { person: p.id }))}</ul>}
              {outside.length > 0 && (
                <>
                  <p className="small q-pass-add">
                    <b>Not in this chat.</b> {ADD_WORDS}
                  </p>
                  <ul className="q-pass-list" aria-label="Not in this chat">{outside.map((p) => person(p, { person: p.id, add: true }))}</ul>
                </>
              )}
              {!here.length && !outside.length && <p className="small muted">{find.trim() ? "Nobody by that name." : "Nobody else is in this chat."}</p>}
            </>
          )}
        </div>
      )}
      {why && (
        <p className="small wr-refused" role="alert">
          {why}
        </p>
      )}
    </div>
  );
}
