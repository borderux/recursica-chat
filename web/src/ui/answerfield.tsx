// SPDX-License-Identifier: AGPL-3.0-only
// The one text field on a question's card (ui/questioncard.tsx): a change to ask for, or an answer in the
// person's own words. What it stands for is answerfield.ts's.
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { AnswerField } from "../answerfield.ts";

/** `begin`: words to start the field with. `turned`: a button on the card turned the field to its choice, so it takes the focus. */
// what was typed and not sent, by question: there again when the question opens again with "Change"
const drafts = new Map<string, string>();

export function AnswerFieldForm({ question, field, turned, begin, busy, onSend }: { question: string; field: AnswerField; turned: boolean; begin?: { text: string }; busy: boolean; onSend: (text: string) => void }) {
  const id = useId();
  const [text, setText] = useState(() => drafts.get(question) ?? "");
  useEffect(() => void (text.trim() ? drafts.set(question, text) : drafts.delete(question)), [question, text]);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (turned) box.current?.focus();
  }, [turned, field.value]);
  // a change to one of the card's pictures begins with its name, after what's written already
  useEffect(() => {
    const el = box.current;
    if (!begin || !el) return;
    setText((t) => (t.trim() ? `${t.trimEnd()}\n` : "") + begin.text);
    el.focus();
    el.form?.scrollIntoView({ block: "nearest" });
  }, [begin]);
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() || busy) return;
    drafts.delete(question);
    onSend(text.trim());
  };
  return (
    <form className="q-own" data-option={field.value} onSubmit={send}>
      <label className="q-own-label" htmlFor={id}>
        {field.label}
      </label>
      {field.hint && (
        <span id={`${id}-hint`} className="small muted q-own-hint">
          {field.hint}
        </span>
      )}
      <textarea ref={box} id={id} className="input" rows={2} value={text} aria-describedby={field.hint ? `${id}-hint` : undefined} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && send(e)} />
      <button className="btn sm" disabled={!text.trim() || busy}>
        Send
      </button>
    </form>
  );
}
