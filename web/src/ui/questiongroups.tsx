// SPDX-License-Identifier: AGPL-3.0-only
// Several questions on one card (server/src/questiongroups.ts): each group under its name, checkboxes where
// several can be true and round buttons where one can, what the agent suggests ticked already, and one button that
// sends all of it. Pressed too early, it says at the first group without an answer what it needs, and goes there. With `groupsButton`, the groups are in a
// window behind a button with a pencil: "Apply changes" sends them, "Cancel" changes nothing.
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, ApiError, type AnswerFile, type TaskComment } from "../api.ts";
import { canSend, choicesAlone, choose, firstMissing, GROUPS, groupsBody, needs, startOf, typed, type Group, type GroupNow, type GroupsNow } from "../questiongroups.ts";
import { DESIGN_ACCEPT } from "./files.tsx";
import { GroupsPreview } from "./groupspreview.tsx";
import { NumberField } from "./numberfield.tsx";
import { Icon, Modal } from "./ui.tsx";
import type { Picked } from "./questiontakes.tsx";
import "../questionpick.css";
import "../questiongroups.css";

export interface GroupsAnswer {
  choice: string;
  groups: ReturnType<typeof groupsBody>;
}
interface Props {
  q: TaskComment;
  busy: boolean;
  /** Sends the answer; true once the server took it. */
  onSend: (a: GroupsAnswer, files: AnswerFile[]) => Promise<boolean>;
  /** What is picked and not sent yet, when choices alone answer all of it (questiontakes.tsx). */
  onPicked?: (p: Picked) => void;
}

/** A field as tall as its words. */
const grows = (el: HTMLTextAreaElement | null) => {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
};

function OneGroup({ g, now, files, disabled, missing, onChange, onFiles }: { /** what it still needs, said at it */ missing: string; g: Group; now: GroupNow; files: File[]; disabled: boolean; onChange: (n: GroupNow) => void; onFiles: (f: File[]) => void }) {
  const id = useId();
  const picker = useRef<HTMLInputElement>(null);
  const own = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => grows(own.current), [now.text]);
  return (
    <fieldset className="q-group" data-group={g.id} disabled={disabled} aria-describedby={missing ? `${id}-need` : undefined}>
      <legend className="q-group-name">{g.label}</legend>
      {missing && (
        <p id={`${id}-need`} className="small wr-refused q-group-need" role="alert" data-group-need={g.id}>
          {missing}
        </p>
      )}
      {g.number && <NumberField limits={g.number} text={now.text} label={g.label} invalid={!!missing} onText={(text) => onChange({ ...now, text })} />}
      {g.choices.length > 0 && (
        <div className="q-group-list">
          {g.choices.map((c) => {
            const on = now.values.includes(c.value);
            return (
              <div key={c.value} className="q-group-choice">
                <label className="q-pick-row" data-choice={c.value}>
                  <input type={g.many ? "checkbox" : "radio"} name={`${id}-g`} checked={on} aria-describedby={c.description ? `${id}-${c.value}` : undefined} onChange={() => onChange(choose(g, now, c.value))} />
                  <span>
                    <span className="q-pick-label">{c.label}</span>
                    {c.description && (
                      <span id={`${id}-${c.value}`} className="small q-pick-why">
                        {c.description}
                      </span>
                    )}
                  </span>
                </label>
                {on && c.note && <input className="input q-group-note" type="text" aria-label={c.label} value={now.text} maxLength={1000} autoFocus onChange={(e) => onChange(typed(g, now, e.target.value))} />}
                {on && c.file && (
                  <div className="q-group-file">
                    <button type="button" className="btn sm" onClick={() => picker.current?.click()}>
                      Choose files
                    </button>
                    <span className="small muted">{files.length ? files.map((f) => f.name).join(", ") : "One .zip, or up to 8 .json and .css files."}</span>
                    <input ref={picker} type="file" multiple hidden accept={DESIGN_ACCEPT} aria-label={c.label} onChange={(e) => e.target.files?.length && onFiles(Array.from(e.target.files))} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {g.own && <textarea ref={own} className={"input" + (g.choices.length ? " q-group-else" : "")} rows={g.choices.length ? 1 : 2} aria-label={g.choices.length ? `${g.label}: something else` : g.label} placeholder={g.choices.length ? "Something else" : undefined} value={now.text} maxLength={1000} onChange={(e) => onChange(typed(g, now, e.target.value))} />}
    </fieldset>
  );
}

/** The groups' state, and what sends them. */
function useGroups({ q, busy, onSend }: Props, choice: string, inWindow: boolean) {
  const groups = q.groups!;
  const [now, setNow] = useState<GroupsNow>(() => startOf(groups));
  const [files, setFiles] = useState<Record<string, File[]>>({});
  const [refused, setRefused] = useState("");
  // pressed before every group had its answer
  const [early, setEarly] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const [sending, setSending] = useState(false);
  const off = busy || sending;
  const send = async () => {
    if (off) return false;
    const missing = firstMissing(groups, now);
    if (missing) {
      setEarly(true);
      const at = box.current?.querySelector<HTMLElement>(`[data-group="${missing.id}"]`);
      at?.scrollIntoView({ block: "center" });
      at?.querySelector<HTMLElement>("input:checked, input:not([hidden]), textarea")?.focus({ preventScroll: true });
      return false;
    }
    if (!canSend(groups, now, inWindow)) return false;
    setRefused("");
    setSending(true);
    try {
      const ids: Record<string, string[]> = {};
      const up: AnswerFile[] = [];
      for (const g of groups) {
        if (!files[g.id]?.length || !g.choices.some((c) => c.file && now[g.id].values.includes(c.value))) continue;
        const r = await api.upload<{ files: { id: string; name: string; size: number }[] }>(`/api/tasks/${q.taskId}/files`, files[g.id]);
        ids[g.id] = r.files.map((f) => f.id);
        up.push(...r.files.map((f) => ({ ...f, sha256: "" })));
      }
      return await onSend({ choice, groups: groupsBody(groups, now, ids) }, up);
    } catch (e) {
      setRefused(e instanceof ApiError ? e.message : "That didn't go through. Try again.");
      return false;
    } finally {
      setSending(false);
    }
  };
  const form = (
    <div className="q-groups" ref={box}>
      {groups.map((g) => (
        <OneGroup
          key={g.id}
          g={g}
          now={now[g.id]}
          files={files[g.id] ?? []}
          disabled={off}
          missing={early ? needs(g, now[g.id]) : ""}
          onChange={(n) => setNow((all) => ({ ...all, [g.id]: n }))}
          onFiles={(f) => {
            setFiles((all) => ({ ...all, [g.id]: f }));
            setNow((all) => ({ ...all, [g.id]: { ...all[g.id], files: f.length } }));
          }}
        />
      ))}
      {refused && (
        <p className="small wr-refused" role="alert">
          {refused}
        </p>
      )}
    </div>
  );
  return { form, now, send, off, ready: canSend(groups, now, inWindow) };
}

/** The groups on the card, and their one button. */
export function QuestionGroups(p: Props) {
  const c = p.q.choices![0];
  const { form, now, send, off } = useGroups(p, c.value, false);
  useEffect(() => {
    p.onPicked?.(choicesAlone(p.q.groups!, now) ? { groups: groupsBody(p.q.groups!, now, {}) } : undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now]);
  return (
    <>
      {form}
      <button type="button" className="btn primary q-groups-send" data-choice={c.value} disabled={off} onClick={() => void send()}>
        {c.label}
      </button>
    </>
  );
}

function GroupsWindow({ onClose, ...p }: Props & { onClose: () => void }) {
  const { form, now, send, off, ready } = useGroups(p, GROUPS, true);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>("input:checked, input, textarea")?.focus();
    // Escape closes this window alone, not one its card is in
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);
  return createPortal(
    <div onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()} data-groups-window>
      <Modal
        title={p.q.groupsButton}
        onClose={onClose}
        width={p.q.groupsPreview ? 1040 : 560}
        footer={
          <>
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="btn primary" disabled={off || !ready} onClick={() => void send().then((done) => done && onClose())} data-apply>
              Apply changes
            </button>
          </>
        }
      >
        <div ref={box} className={p.q.groupsPreview ? "q-window-two" : undefined}>
          {p.q.groupsPreview && <GroupsPreview q={p.q} now={now} />}
          {form}
        </div>
      </Modal>
    </div>,
    document.body,
  );
}

/** The button that opens the groups in their window. */
export function GroupsButton(p: Props) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  return (
    <>
      <button ref={button} type="button" className="btn q-groups-open" aria-haspopup="dialog" disabled={p.busy} onClick={() => setOpen(true)} data-groups-button>
        <Icon n="edit" size="sm" />
        {p.q.groupsButton}
      </button>
      {open && <GroupsWindow {...p} onClose={close} />}
    </>
  );
}
