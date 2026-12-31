// SPDX-License-Identifier: AGPL-3.0-only
// The open chat's message field, for a card that takes a person's words (../writeto.ts). Outside a chat, such as in a
// task's window over the board, there is no such field, and the card keeps its own.
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { api, ApiError, type TaskComment } from "../api.ts";
import { useStore } from "../store.tsx";
import { TYPING_MS, writeLine, type WriteTo } from "../writeto.ts";
import { Icon } from "./ui.tsx";
import "../writeto.css";

interface Field {
  to: WriteTo | null;
  start: (w: WriteTo) => void;
  end: () => void;
  field: RefObject<HTMLTextAreaElement | null>;
}
const Ctx = createContext<Field | null>(null);
export const useWriteField = () => useContext(Ctx);

export function WriteField({ chatId, children }: { chatId: string; children: ReactNode }) {
  const [at, setAt] = useState<{ chatId: string; to: WriteTo } | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const to = at?.chatId === chatId ? at.to : null; // another chat's isn't this one's
  const start = useCallback(
    (w: WriteTo) => {
      setAt({ chatId, to: w });
      field.current?.focus(); // in the click itself, or a phone brings up no keyboard
    },
    [chatId],
  );
  const end = useCallback(() => setAt(null), []);
  return <Ctx.Provider value={useMemo(() => ({ to, start, end, field }), [to, start, end])}>{children}</Ctx.Provider>;
}

export type Words = { choice: string } | { own: true } | { decided: string; label: string };

/** For a question's card in a chat: takes the person to the message field, for this. Undefined where there's none. */
export function useWords(q: TaskComment, onAnswered: (a: TaskComment) => void, reload: () => void): ((w: Words, begin?: string) => void) | undefined {
  const f = useWriteField();
  const { agent, me } = useStore();
  const told = useRef(0);
  if (!f) return undefined;
  return (w, begin) => {
    const decided = "decided" in w ? w.decided : undefined;
    f.start({
      key: `${me.id}:${q.id}${decided ? `:${decided}` : ""}`,
      line: writeLine(q, { own: "own" in w, line: "decided" in w ? w.label : undefined }),
      q: { id: q.id, taskId: q.taskId, ...(decided ? { decided } : {}) },
      ...(begin ? { begin } : {}),
      handle: q.author.type === "agent" ? (agent(q.author.id)?.handle ?? q.author.handle) : undefined,
      typing: q.takes
        ? () => {
            if (Date.now() - told.current < TYPING_MS) return;
            told.current = Date.now();
            api.post(`/api/tasks/${q.taskId}/comments/${q.id}/begin`, {}).catch(() => {}); // the answer itself tells what's wrong
          }
        : undefined,
      send: async (text) => {
        const body = "own" in w ? { text } : "decided" in w ? { choice: "change", text, decided: w.decided } : { choice: w.choice, note: text };
        try {
          const r = await api.post<{ comment: TaskComment }>(`/api/tasks/${q.taskId}/comments/${q.id}/answer`, body);
          onAnswered(r.comment);
          reload(); // the question with its answer, and a note as its own comment
        } catch (e) {
          if (e instanceof ApiError) reload();
          throw e;
        }
      },
    });
  };
}

/** Above the message field: what the words are for, why they weren't taken, and the x that goes back to an ordinary message. */
export function WriteLine({ to, why, onCancel }: { to: WriteTo; why: string; onCancel: () => void }) {
  return (
    <div className="write-to" data-write-to={to.q?.id ?? to.key}>
      <span className="write-to-what" id="write-to">
        {to.line}
      </span>
      <button type="button" className="btn icon ghost sm" aria-label="Cancel, and write an ordinary message" title="Cancel" onClick={onCancel}>
        <Icon n="x" size="sm" />
      </button>
      {why && (
        <p className="small wr-refused" role="alert">
          {why}
        </p>
      )}
    </div>
  );
}
