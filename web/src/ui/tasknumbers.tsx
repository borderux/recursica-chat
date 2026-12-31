// SPDX-License-Identifier: AGPL-3.0-only
// The numbers an agent works by, in a task's window: its plan group's, or its own (server/src/tasknumbers.ts).
// "Save" stands beside a number only once it's another one. Enter saves; Escape brings the old one back.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api } from "../api.ts";
import { numberIn, numberNeed, type NumberLimits } from "../numberfield.ts";
import { useBus, useStore } from "../store.tsx";
import { NumberField } from "./numberfield.tsx";

interface TaskNumber extends NumberLimits {
  key: string;
  label: string;
  value: number;
  by?: string;
}

function OneNumber({ taskId, n, onSaved }: { taskId: string; n: TaskNumber; onSaved: (n: TaskNumber) => void }) {
  const { fail } = useStore();
  const [text, setText] = useState(String(n.value));
  const [busy, setBusy] = useState(false);
  useEffect(() => setText(String(n.value)), [n.value]);
  const next = numberIn(n, text);
  const other = text !== String(n.value);
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (next === undefined || !other || busy) return;
    setBusy(true);
    api
      .put<{ number: TaskNumber }>(`/api/tasks/${taskId}/numbers/${n.key}`, { value: next })
      .then((r) => onSaved(r.number))
      .catch(fail)
      .finally(() => setBusy(false));
  };
  return (
    <form
      className="tn"
      data-task-number={n.key}
      onSubmit={save}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !other) return;
        e.stopPropagation(); // the task's window stays open
        setText(String(n.value));
      }}
    >
      <span className="tn-name">{n.label}</span>
      <span className="tn-row">
        <NumberField limits={n} text={text} label={n.label} disabled={busy} invalid={next === undefined} onText={setText} />
        {other && next !== undefined && (
          <button type="submit" className="btn sm primary" disabled={busy} data-save-number>
            Save
          </button>
        )}
      </span>
      {next === undefined && (
        <p className="small wr-refused" role="alert">
          {numberNeed(n)}
        </p>
      )}
    </form>
  );
}

export function TaskNumbers({ taskId, chatId }: { taskId: string; chatId: string }) {
  const [got, setGot] = useState<{ taskId: string; numbers: TaskNumber[] }>();
  const load = useCallback(() => {
    api.get<{ numbers: TaskNumber[] }>(`/api/tasks/${taskId}/numbers`).then((r) => setGot({ taskId, numbers: r.numbers })).catch(() => {});
  }, [taskId]);
  useEffect(load, [load]);
  useBus((e) => {
    if (e.type === "hello" || (e.type === "plan_group" && e.chatId === chatId) || (e.type === "task" && e.task.id === taskId)) load();
  });
  if (got?.taskId !== taskId) return null;
  return <>{got.numbers.map((n) => <OneNumber key={n.key} taskId={taskId} n={n} onSaved={(x) => setGot((g) => g && { ...g, numbers: g.numbers.map((o) => (o.key === x.key ? x : o)) })} />)}</>;
}
