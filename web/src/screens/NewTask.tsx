// SPDX-License-Identifier: AGPL-3.0-only
// Adding a task from the Board: the "+" in the To do column's header (screens/Board.tsx) opens this form,
// in upstream's Modal, with the task window's look (BoardTask.tsx). It asks for a title (required), a
// description, the chat the task belongs to, who it's for (a person or an agent in that chat) and,
// optionally, the plan group or plan to link it to, from that chat's plan groups and plans (people see
// a plan group under the word in plangroupword.ts).
//
// The server decides everything (server/src/newtask.ts): this form only offers what the server lists
// for the chat (GET /api/board/new-task), and shows the server's refusal as it is. A task for an agent
// asks the agent in the chat, as the person's own message would, and the form says so before it's sent.
// The new task lands in To do.
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { api, type Chat } from "../api.ts";
import { useStore } from "../store.tsx";
import { Modal } from "../ui/ui.tsx";
import { chatTitle } from "./Chats.tsx";
import { PLAN_GROUP_WORD, PLAN_GROUP_WORDS } from "../plangroupword.ts";
import { PLAN_WORDS, planWord } from "../planword.ts";
import { addableChats, linkValue, readLink, type NewTaskChoices } from "../newtask.ts";

export const ADD_TASK = "Add a task";
const MAX_TITLE = 500;
const MAX_DESCRIPTION = 10_000;
const FOCUSABLE = 'a[href], button:not([disabled]), select:not([disabled]), input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const isTop = (overlay: Element | null | undefined) => {
  const all = document.querySelectorAll(".overlay");
  return !!overlay && all[all.length - 1] === overlay;
};

export function NewTaskModal({ chatId, onClose, onAdded }: { chatId?: string; onClose: () => void; onAdded: (taskId: string) => void }) {
  const { me, chats, agent, toast } = useStore();
  const labelId = useId();
  const box = useRef<HTMLFormElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const list: Chat[] = addableChats(chats, me.id);
  const [chat, setChat] = useState(() => (chatId && list.some((c) => c.id === chatId) ? chatId : (list[0]?.id ?? "")));
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [assignee, setAssignee] = useState("");
  const [link, setLink] = useState("");
  const [choices, setChoices] = useState<NewTaskChoices | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  /** A field's change: what the form said about the last try goes, as the person fixes it. */
  const edit = (set: (v: string) => void) => (v: string) => {
    setError("");
    set(v);
  };

  // the chat's people, agents, plan groups and plans, as the server lists them; a new chat clears the picks
  useEffect(() => {
    setChoices(null);
    setAssignee("");
    setLink("");
    if (!chat) return;
    let live = true;
    api
      .get<NewTaskChoices>(`/api/board/new-task?chat=${encodeURIComponent(chat)}`)
      .then((r) => live && setChoices(r))
      .catch((e) => live && setError((e as Error).message));
    return () => {
      live = false;
    };
  }, [chat]);

  // upstream's Modal, made a labelled dialog that holds the focus, with the title field first
  useEffect(() => {
    const dlg = box.current?.closest<HTMLElement>("[role=dialog]");
    const overlay = dlg?.parentElement;
    if (!dlg || !overlay) return;
    dlg.setAttribute("aria-labelledby", labelId);
    titleRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !isTop(overlay)) return;
      const els = [...dlg.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);
      if (!els.length) return;
      const first = els[0];
      const last = els[els.length - 1];
      if (e.shiftKey && (document.activeElement === first || !dlg.contains(document.activeElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !dlg.contains(document.activeElement))) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [labelId]);

  const who = assignee ? { type: assignee.startsWith("agent:") ? "agent" : "user", id: assignee.slice(assignee.indexOf(":") + 1) } : null;
  const forAgent = who?.type === "agent" ? choices?.agents.find((a) => a.id === who.id) : undefined;

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!title.trim()) {
      setError("A task needs a title.");
      titleRef.current?.focus();
      return;
    }
    setBusy(true);
    setError("");
    try {
      const r = await api.post<{ task: { id: string } }>("/api/board/tasks", { chatId: chat, title: title.trim(), description: description.trim(), assignee: who, ...readLink(link) });
      toast(forAgent ? `Task added, and @${forAgent.handle} asked` : "Task added");
      onAdded(r.task.id);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  const titleId = `${labelId}-title`;
  return (
    <Modal
      title={<span id={labelId}>{ADD_TASK}</span>}
      onClose={onClose}
      width={640}
      footer={
        <>
          <span className="grow" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form={`${labelId}-form`} className="btn primary" disabled={busy || !chat}>
            {busy ? "Adding..." : "Add task"}
          </button>
        </>
      }
    >
      <form id={`${labelId}-form`} className="bt nt" ref={box} onSubmit={send} noValidate>
        {!list.length ? (
          <p className="small muted">You're in no chat you can add a task to.</p>
        ) : (
          <>
            <label className="nt-field" htmlFor={titleId}>
              <span className="bt-h">
                Title <span className="nt-req">(required)</span>
              </span>
              <input id={titleId} ref={titleRef} className="input" value={title} maxLength={MAX_TITLE} required aria-required="true" onChange={(e) => edit(setTitle)(e.target.value)} />
            </label>
            <label className="nt-field">
              <span className="bt-h">Description</span>
              <textarea className="input" rows={4} value={description} maxLength={MAX_DESCRIPTION} onChange={(e) => edit(setDescription)(e.target.value)} />
            </label>
            <dl className="bt-facts nt-facts">
              <dt>
                <label htmlFor={`${labelId}-chat`}>Chat</label>
              </dt>
              <dd>
                <select id={`${labelId}-chat`} className="input sm bt-select nt-select" value={chat} onChange={(e) => edit(setChat)(e.target.value)}>
                  {list.map((c) => (
                    <option key={c.id} value={c.id}>
                      {chatTitle(c, agent)}
                    </option>
                  ))}
                </select>
              </dd>
              <dt>
                <label htmlFor={`${labelId}-who`}>Assignee</label>
              </dt>
              <dd>
                <select id={`${labelId}-who`} className="input sm bt-select nt-select" value={assignee} disabled={!choices} onChange={(e) => edit(setAssignee)(e.target.value)}>
                  <option value="">No one yet</option>
                  {!!choices?.people.length && (
                    <optgroup label="People">
                      {choices.people.map((p) => (
                        <option key={p.id} value={`user:${p.id}`}>
                          {p.id === me.id ? `${p.name} (you)` : p.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {!!choices?.agents.length && (
                    <optgroup label="Agents">
                      {choices.agents.map((a) => (
                        <option key={a.id} value={`agent:${a.id}`}>
                          {a.name} (@{a.handle})
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </dd>
              <dt>
                <label htmlFor={`${labelId}-link`}>
                  {PLAN_GROUP_WORD} or {planWord}
                </label>
              </dt>
              <dd>
                <select id={`${labelId}-link`} className="input sm bt-select nt-select" value={link} disabled={!choices} onChange={(e) => edit(setLink)(e.target.value)}>
                  <option value="">None</option>
                  {!!choices?.planGroups.length && (
                    <optgroup label={PLAN_GROUP_WORDS}>
                      {choices.planGroups.map((g) => (
                        <option key={g.id} value={linkValue("group", g.id)}>
                          {g.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {!!choices?.plans.length && (
                    <optgroup label={PLAN_WORDS}>
                      {choices.plans.map((p) => (
                        <option key={p.id} value={linkValue("plan", p.id)}>
                          {p.title || `A ${planWord}`}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </dd>
            </dl>
            {forAgent && (
              <p className="small muted nt-note">
                This asks {forAgent.name} in the chat, as a message from you: "@{forAgent.handle} {title.trim() || "…"}". {forAgent.name} handles it as it would that message.
              </p>
            )}
          </>
        )}
        {error && (
          <p className="bt-refused small" role="alert">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}
