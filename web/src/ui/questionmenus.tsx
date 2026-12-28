// SPDX-License-Identifier: AGPL-3.0-only
// A question with small menus (server/src/questionmenus.ts), on its card and in the chat:
// - a row for each menu: its name and the choice in use now. A click opens its choices right under it,
//   and closes any other;
// - a pick answers at once. The choice in use now is marked and only closes the menu. One that can't be
//   picked is listed with its reason, and takes focus, so the reason is read;
// - the choices are buttons, not radio buttons: with those, moving through a list with the arrows would
//   pick, and so answer. Here the arrows move, Enter or Space picks, and Escape closes;
// - then the choices outside the menus as buttons, and the person's own words where the question takes them.
// Answered, the choice taken with its menu's name, and who took it.
import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import type { TaskComment } from "../api.ts";
import { choiceText, menusOf, type Choice } from "../questionmenus.ts";
import "../questionmenus.css";

interface Props {
  q: TaskComment;
  live: boolean;
  busy: boolean;
  /** Who answered, and when. */
  by?: ReactNode;
  onChoose: (choice: string) => void;
  onOwn: (text: string) => void;
}

export function QuestionMenus({ q, live, busy, by, onChoose, onOwn }: Props) {
  const id = useId();
  const [open, setOpen] = useState("");
  const [own, setOwn] = useState("");
  const { menus, buttons } = menusOf(q);
  if (q.answer) {
    const taken = q.choices?.find((c) => c.value === q.answer!.choice);
    return (
      <div className="q-taken" data-option={q.answer.choice}>
        {q.answer.choice === "own" ? <p className="q-own-text">{q.answer.text}</p> : <b>{taken ? choiceText(taken) : q.answer.choice}</b>} {by}
      </div>
    );
  }
  const pick = (c: Choice, opener: Element | null) => {
    if (c.unavailable || busy) return;
    setOpen("");
    if (c.now) (opener as HTMLElement | null)?.focus();
    else onChoose(c.value);
  };
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const opener = e.currentTarget.querySelector<HTMLElement>(".q-menu-open");
    if (e.key === "Escape" && open) {
      // the menu closes first; the window closes on the next Escape
      e.stopPropagation();
      setOpen("");
      opener?.focus();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>(".q-menu-row")];
    if (!rows.length) return;
    e.preventDefault();
    const at = rows.indexOf(e.target as HTMLElement);
    rows[Math.min(rows.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)))].focus();
  };
  return (
    <div className="q-menus">
      {menus.map((m, i) =>
        live ? (
          <div key={m.name} className="q-menu" data-menu={m.name} onKeyDown={keys}>
            <button type="button" className="q-menu-open" aria-expanded={open === m.name} aria-controls={open === m.name ? `${id}-m${i}` : undefined} disabled={busy} onClick={() => setOpen(open === m.name ? "" : m.name)}>
              <span className="q-menu-name">{m.name}</span>
              <span className="q-menu-says">{m.says}</span>
              <span className="q-pick-arrow" aria-hidden="true" />
            </button>
            {open === m.name && (
              <div id={`${id}-m${i}`} className="q-menu-list" role="group" aria-label={m.name}>
                {m.choices.map((c, n) => {
                  const why = c.unavailable ?? c.description;
                  return (
                    <button
                      key={c.value}
                      type="button"
                      className={"q-menu-row" + (c.unavailable ? " q-menu-off" : "")}
                      data-choice={c.value}
                      aria-current={c.now}
                      aria-disabled={c.unavailable ? true : undefined}
                      aria-labelledby={`${id}-m${i}-${n}`}
                      aria-describedby={why ? `${id}-w${i}-${n}` : undefined}
                      onClick={(e) => pick(c, e.currentTarget.closest(".q-menu")!.querySelector(".q-menu-open"))}
                    >
                      <span id={`${id}-m${i}-${n}`} className="q-menu-label">
                        {c.label}
                        {c.now && <span className="small q-menu-now"> In use now</span>}
                      </span>
                      {why && (
                        <span id={`${id}-w${i}-${n}`} className="small q-menu-why">
                          {why}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <div key={m.name} className="small muted">
            {m.name}: {m.says}
          </div>
        ),
      )}
      {live && buttons.length > 0 && (
        <div className="q-quick" role="group" aria-label="Your answer">
          {buttons.map((c) => (
            <button key={c.value} type="button" className={c.ends ? "btn sm q-way-out" : c.small ? "btn sm" : "btn"} data-choice={c.value} disabled={busy} title={c.description} onClick={() => onChoose(c.value)}>
              {c.label}
            </button>
          ))}
        </div>
      )}
      {live && q.ownAnswer && (
        <form
          className="q-own q-menu-own"
          data-option="own"
          onSubmit={(e) => {
            e.preventDefault();
            if (own.trim()) onOwn(own.trim());
          }}
        >
          <label className="small" htmlFor={`${id}-own`}>
            Or say it in your own words
          </label>
          <textarea id={`${id}-own`} className="input" rows={2} value={own} onChange={(e) => setOwn(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && e.currentTarget.form?.requestSubmit()} />
          <button className="btn sm" disabled={!own.trim() || busy}>
            Answer
          </button>
        </form>
      )}
    </div>
  );
}
