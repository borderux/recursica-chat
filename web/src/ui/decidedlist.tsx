// SPDX-License-Identifier: AGPL-3.0-only
// What an agent decided by itself (server/src/decidedlist.ts), on its question's card: one line each under its group's name,
// with "Change" where one can be changed. That asks the question again, and goes to it, or opens a field for the person's words.
import { useId, useRef, useState, type FormEvent } from "react";
import { api, ApiError, type DecidedLine, type TaskComment } from "../api.ts";
import { boardUrl, NO_FILTERS } from "../board.ts";
import { decidedGroups, FEW_DECIDED } from "../decidedlist.ts";
import { useStore } from "../store.tsx";
import { mayAnswer } from "../workroles.ts";
import { useMyRoles } from "./workroles.tsx";
import "../questionlink.css";
import "../decidedlist.css";

/** The question once it's open on this page; undefined when it isn't on it within about a second. */
async function opened(id: string): Promise<HTMLElement | undefined> {
  for (let n = 0; n < 12; n++) {
    const el = document.querySelector<HTMLElement>(`[data-open-question="${CSS.escape(id)}"]`);
    if (el) return el;
    await new Promise((done) => window.setTimeout(done, 100));
  }
  return undefined;
}

/** `onWords`: sends the person's words about one line, as the card's answer. Without it, the list is only shown. */
export function DecidedList({ q, busy = false, onWrite, onWords }: { q: Pick<TaskComment, "id" | "author" | "decided">; busy?: boolean; /** takes the person to the chat's message field instead (writeto.ts) */ onWrite?: (l: DecidedLine) => void; onWords?: (decided: string, text: string) => void }) {
  const { fail, go } = useStore();
  const mine = useMyRoles();
  const [open, setOpen] = useState("");
  const [asking, setAsking] = useState("");
  const buttons = useRef<Record<string, HTMLButtonElement | null>>({});
  const lines = q.decided!;
  const again = async (l: DecidedLine) => {
    const { taskId, id } = l.question!;
    setAsking(l.id);
    try {
      await api.post(`/api/tasks/${taskId}/comments/${id}/change`, {});
      const el = await opened(id);
      if (!el) return go(boardUrl({ ...NO_FILTERS, allDone: false }, taskId));
      el.scrollIntoView({ block: "center" });
      el.classList.remove("ask-flash");
      void el.offsetWidth; // a second click lights it up again
      el.classList.add("ask-flash");
      window.setTimeout(() => el.classList.remove("ask-flash"), 2400);
      el.querySelector<HTMLElement>("input:checked, input:not([hidden]), textarea, button")?.focus({ preventScroll: true });
    } catch (e) {
      fail(e instanceof ApiError ? e : new Error("That didn't go through. Try again."));
    } finally {
      setAsking("");
    }
  };
  const close = (id: string) => (setOpen(""), buttons.current[id]?.focus());
  return (
    <details className="dl" open={lines.length <= FEW_DECIDED || undefined} data-decided={lines.length}>
      <summary>
        What {q.author.name || "the agent"} decided ({lines.length})
      </summary>
      {decidedGroups(lines).map((g) => (
        <section key={g.name} aria-label={g.name}>
          <div className="dl-group">{g.name}</div>
          <ul>
            {g.lines.map((l) => (
              <li key={l.id} data-decided-line={l.id}>
                <div className="dl-line">
                  <span className="dl-what">
                    {l.label}: <b>{l.value}</b>
                  </span>
                  {onWords && (l.ask || (l.question && mayAnswer(l.question, mine))) && (
                    <button
                      ref={(el) => void (buttons.current[l.id] = el)}
                      type="button"
                      className="linkbtn"
                      disabled={busy || asking === l.id}
                      aria-label={`Change: ${l.label}`}
                      aria-expanded={l.ask && !onWrite ? open === l.id : undefined}
                      onClick={() => (l.ask && onWrite ? onWrite(l) : l.ask ? setOpen((x) => (x === l.id ? "" : l.id)) : void again(l))}
                    >
                      Change
                    </button>
                  )}
                </div>
                {onWords && l.ask && open === l.id && <Words label={l.label} busy={busy} onSend={(t) => onWords(l.id, t)} onClose={() => close(l.id)} />}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </details>
  );
}

function Words({ label, busy, onSend, onClose }: { label: string; busy: boolean; onSend: (text: string) => void; onClose: () => void }) {
  const id = useId();
  const [text, setText] = useState("");
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim() && !busy) onSend(text.trim());
  };
  return (
    <form
      className="dl-form"
      onSubmit={send}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation(); // the field alone, not the window its card is in
        onClose();
      }}
    >
      <label htmlFor={id}>What should it be instead?</label>
      <textarea id={id} className="input" rows={2} value={text} maxLength={2000} autoFocus aria-describedby={`${id}-w`} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && send(e)} />
      <span id={`${id}-w`} hidden>
        {label}
      </span>
      <div className="dl-do">
        <button type="submit" className="btn sm" disabled={!text.trim() || busy}>
          Send
        </button>
        <button type="button" className="btn sm" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}
