// SPDX-License-Identifier: AGPL-3.0-only
// The free-text boxes of a task that needs its person, in the task's window (screens/BoardTask.tsx) and
// under an agent's question in the chat (ui/chatquestion.tsx): the note box, for a choice that waits for
// the person's note, posted as a comment on the task; and the Answer box, for an open question, which
// posts an @mention in the task's chat.
import { useState, type FormEvent } from "react";
import { api, type Task, type TaskComment } from "../api.ts";
import { useStore } from "../store.tsx";
import { Icon } from "./ui.tsx";
import { useWriteField } from "./writeto.tsx";
import { afterAll, writeLine } from "../writeto.ts";
import { choiceText } from "../questionmenus.ts";

/**
 * An answer that waits for the person's note, such as what to change: the note goes on the task as a
 * comment, and the agent goes on (server/src/taskanswered.ts).
 */
export function NoteBox({ t, q, name, onPosted }: { t: Pick<Task, "id">; q: TaskComment; name: string; onPosted: (c: TaskComment) => void }) {
  const { me, fail } = useStore();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const a = q.answer!;
  const taken = q.choices?.find((c) => c.value === a.choice);
  const label = taken ? choiceText(taken) : a.choice;
  const f = useWriteField();
  const by = a.by.type === "user" && a.by.id === me.id ? "You" : a.by.name || "Someone";
  const send = (e: FormEvent) => {
    e.preventDefault();
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    api
      .post<{ comment: TaskComment }>(`/api/tasks/${t.id}/comments`, { body })
      .then((r) => {
        setText("");
        onPosted(r.comment);
      })
      .catch(fail)
      .finally(() => setBusy(false));
  };
  // in a chat, in the message field at the bottom
  if (f)
    return (
      <div className="bt-answer" data-note-for={q.id}>
        <span className="bt-h">
          {by} picked "{label}". Tell {name} more
        </span>
        <button type="button" className="btn sm" data-write="note" onClick={() => f.start({ key: `${me.id}:note:${q.id}`, line: writeLine(q, {}), q: { id: q.id, taskId: q.taskId }, handle: q.author.handle, send: (body) => api.post<{ comment: TaskComment }>(`/api/tasks/${t.id}/comments`, { body }).then((r) => onPosted(r.comment)) })}>
          Write it
        </button>
      </div>
    );
  return (
    <form className="bt-answer" onSubmit={send} data-note-for={q.id}>
      <label className="bt-h" htmlFor={`note-${t.id}`}>
        {by} picked "{label}". Tell {name} more
      </label>
      <textarea
        id={`note-${t.id}`}
        className="input"
        rows={3}
        value={text}
        placeholder={`What should ${name} do?`}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send(e);
        }}
      />
      <div className="bt-answer-f">
        <span className="small muted">{name} goes on once it's sent. It's kept as a comment on the task.</span>
        <button className="btn primary sm" disabled={!text.trim() || busy}>
          <Icon n="send" size="sm" />
          Send
        </button>
      </div>
    </form>
  );
}

/** A task that needs its person: the answer goes to its chat, to the agent, and the agent moves the task. */
export function AnswerBox({ t, handle, name }: { t: Pick<Task, "id" | "chatId">; handle: string; name: string }) {
  const { fail, me } = useStore();
  const f = useWriteField();
  const [text, setText] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const send = (e: FormEvent) => {
    e.preventDefault();
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    api
      .post(`/api/chats/${t.chatId}/messages`, { body: `@${handle} ${body}` })
      .then(() => {
        setText("");
        setSent(true);
      })
      .catch(fail)
      .finally(() => setBusy(false));
  };
  // in a chat, in the message field at the bottom
  if (f)
    return (
      <div className="bt-answer">
        <span className="bt-h">{name} needs input</span>
        <button type="button" className="btn sm" data-write="open" onClick={() => f.start({ key: `${me.id}:open:${t.id}`, line: `Answering: ${name}`, send: (body) => api.post(`/api/chats/${t.chatId}/messages`, { body: afterAll({ handle }, body) }) })}>
          Answer
        </button>
      </div>
    );
  return (
    <form className="bt-answer" onSubmit={send}>
      <label className="bt-h" htmlFor={`answer-${t.id}`}>
        {name} needs input
      </label>
      <textarea
        id={`answer-${t.id}`}
        className="input"
        rows={3}
        value={text}
        placeholder={`Answer ${name}`}
        onChange={(e) => {
          setText(e.target.value);
          setSent(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send(e);
        }}
      />
      <div className="bt-answer-f">
        <span className="small muted" role="status">
          {sent ? `Sent to the chat. ${name} moves the task on.` : "It goes to the task's chat."}
        </span>
        <button className="btn primary sm" disabled={!text.trim() || busy}>
          <Icon n="send" size="sm" />
          Answer
        </button>
      </div>
    </form>
  );
}
