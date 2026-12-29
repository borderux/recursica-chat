// SPDX-License-Identifier: AGPL-3.0-only
// The one more thing a choice asks for, under the card's buttons (../choiceinputs.ts): a list to pick one
// item from, or a short text. It takes the focus when it opens, and Escape puts it away. Its button is
// never off: without an item or a text it says what's missing, at the field, for a screen reader too.
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { TaskComment } from "../api.ts";
import { found, giving, SEARCH_FROM } from "../choiceinputs.ts";
import "../questionpick.css";
import "../choiceinput.css";

type Choice = NonNullable<TaskComment["choices"]>[number];

export function ChoiceInput({ c, busy, onSend, onClose }: { c: Choice; busy: boolean; onSend: (given: { value: string; label: string }) => void; onClose: () => void }) {
  const id = useId();
  const [value, setValue] = useState("");
  const [search, setSearch] = useState("");
  const [missing, setMissing] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const first = () => form.current?.querySelector<HTMLInputElement>("input:checked") ?? form.current?.querySelector<HTMLInputElement>("input");
  useEffect(() => {
    first()?.focus();
    form.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const asks = c.list ?? c.field;
  if (!asks) return null;
  const items = c.list ? found(c.list.items, search) : [];
  // an item the search hides isn't picked any more
  const now = c.list && !items.some((x) => x.value === value) ? "" : value;
  const set = (v: string) => {
    setValue(v);
    setMissing("");
  };
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const r = giving(c, now);
    if ("given" in r) return onSend(r.given);
    setMissing(r.missing);
    first()?.focus();
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    // this closes first; the window closes on the next Escape
    e.stopPropagation();
    onClose();
  };
  const why = missing ? `${id}-why` : undefined;
  return (
    <form ref={form} className="q-more" noValidate onSubmit={send} onKeyDown={keys} data-choice-input={c.value}>
      {c.list ? (
        <>
          <span id={`${id}-l`} className="q-own-label">{asks.label}</span>
          {c.list.items.length >= SEARCH_FROM && <input className="input" type="search" placeholder="Search" aria-label={`Search: ${asks.label}`} value={search} onChange={(e) => setSearch(e.target.value)} />}
          <div className="q-pick-list q-more-list" role="radiogroup" aria-labelledby={`${id}-l`} aria-describedby={why} aria-invalid={missing ? true : undefined}>
            {items.map((x) => (
              <label key={x.value} className="q-pick-row" data-item={x.value}>
                <input type="radio" name={`${id}-item`} checked={now === x.value} onChange={() => set(x.value)} />
                <span>{x.label}</span>
              </label>
            ))}
          </div>
          <span role="status" className="small muted">{items.length ? "" : "Nothing found"}</span>
        </>
      ) : (
        <>
          <label className="q-own-label" htmlFor={`${id}-t`}>{asks.label}</label>
          <input id={`${id}-t`} className="input" type="text" autoComplete="off" maxLength={c.field!.max} value={value} aria-invalid={missing ? true : undefined} aria-describedby={why} onChange={(e) => set(e.target.value)} />
        </>
      )}
      {missing && <p id={why} className="small wr-refused" role="alert">{missing}</p>}
      <button className="btn sm primary" disabled={busy}>{asks.button}</button>
    </form>
  );
}
