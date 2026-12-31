// SPDX-License-Identifier: AGPL-3.0-only
// A question that shows as an ordinary message of its agent (server/src/questionmessage.ts): its whole text in the
// agent's bubble, and its choices as small buttons under it, like any message's buttons (ui/messagebuttons.tsx). One
// that takes words, such as "Change", opens the field, and only then. Once answered or closed, the buttons are gone.
import { useRef, useState, type ReactNode } from "react";
import { api, ApiError, type TaskComment } from "../api.ts";
import { useStore } from "../store.tsx";
import { answerField, turn } from "../answerfield.ts";
import { choiceText } from "../questionmenus.ts";
import { mayAnswer } from "../workroles.ts";
import { useWords } from "./writeto.tsx";
import { AnswerFieldForm } from "./answerfield.tsx";
import { AskedBubble } from "./answersinchat.tsx";
import { useMyRoles } from "./workroles.tsx";
import "../messagebuttons.css";

export function MessageCard({ q, said, onAnswered, reload }: { q: TaskComment; said: ReactNode; onAnswered: (a: TaskComment) => void; reload: () => void }) {
  const { fail } = useStore();
  const mine = useMyRoles();
  const [turned, setTurned] = useState("");
  const [busy, setBusy] = useState(false);
  // its words are written in the chat's message field (writeto.ts)
  const write = useWords(q, onAnswered, reload);
  const row = useRef<HTMLDivElement>(null);
  const live = !q.answer && !q.closed && mayAnswer(q, mine);
  const field = live && turned ? answerField({ choices: q.choices }, turned) : null;
  const send = (choice: string, note?: string) => {
    if (busy) return;
    setBusy(true);
    api
      .post<{ comment: TaskComment }>(`/api/tasks/${q.taskId}/comments/${q.id}/answer`, { choice, ...(note ? { note } : {}) })
      .then((r) => {
        onAnswered(r.comment);
        onAnswered({ ...q, answer: { by: r.comment.author, choice, at: r.comment.createdAt } });
      })
      .catch((e) => {
        fail(e);
        if (e instanceof ApiError) reload(); // answered already, or gone: show what the server has now
      })
      .finally(() => setBusy(false));
  };
  return (
    <>
      <AskedBubble q={q} said={said} />
      {live && (
        <div ref={row} className="mb-row" data-message-card={q.id}>
          {q.choices!.map((c) => (
            <button key={c.value} type="button" className="btn sm" data-choice={c.value} disabled={busy} aria-expanded={c.note && !write ? turned === c.value : undefined} onClick={() => (c.note && write ? write({ choice: c.value }) : c.note ? setTurned((now) => turn(now, c.value)) : send(c.value))}>
              {choiceText(c)}
            </button>
          ))}
        </div>
      )}
      {field && (
        <div
          className="mc-field"
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.stopPropagation();
            setTurned("");
            row.current?.querySelector<HTMLElement>(`[data-choice="${turned}"]`)?.focus();
          }}
        >
          <AnswerFieldForm question={q.id} field={field} turned busy={busy} onSend={(t) => send(field.value, t)} />
        </div>
      )}
    </>
  );
}
