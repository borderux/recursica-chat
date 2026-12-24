// SPDX-License-Identifier: AGPL-3.0-only
// The button that adds the agent a stopped task needs (web/src/missingagent.ts), or who can add it, for a
// person who can't. In the task's window (ui/stoppedbox.tsx), and in the chat itself, under the latest
// message of the agent that stopped, so no one goes to the Board for it. The chat then says in one small
// line who added whom (server/src/askagent.ts), and the button is gone everywhere.
import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type Message, type Task } from "../api.ts";
import { useBus, useStore } from "../store.tsx";
import { addLabel, addsInChat, cantAdd, type AddInChat, type MissingAgent } from "../missingagent.ts";
import "../stopped.css";

export function AddAgent({ taskId, missing }: { taskId: string; missing: MissingAgent }) {
  const { fail, me } = useStore();
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState("");
  const cant = cantAdd(missing, me.id);
  const add = () => {
    setBusy(true);
    setRefused("");
    api
      .post(`/api/tasks/${taskId}/add-agent`, {})
      .catch((e) => (e instanceof ApiError ? setRefused(e.message) : fail(e)))
      .finally(() => setBusy(false));
  };
  return cant ? (
    <p className="small bt-stopped-state" data-who-can-add>
      {cant}
    </p>
  ) : (
    <div>
      <button type="button" className="btn primary sm" data-add-agent={missing.id} disabled={busy} onClick={add}>
        {addLabel(missing)}
      </button>
      {refused && (
        <p className="small bt-refused" role="alert">
          {refused}
        </p>
      )}
    </div>
  );
}

/** For the chat's thread: the button under each message it belongs to, live. */
export function useAddsInChat(chatId: string, msgs: Message[]): (messageId: string) => AddInChat[] {
  const [tasks, setTasks] = useState<Task[]>([]);
  const load = useCallback(() => {
    api
      .get<{ tasks: Task[] }>(`/api/tasks?chat=${encodeURIComponent(chatId)}`)
      .then((r) => setTasks(r.tasks.filter((t) => t.stopped?.missing)))
      .catch(() => {});
  }, [chatId]);
  useEffect(load, [load]);
  useBus((e) => {
    if (e.type === "hello") load();
    if (e.type === "task" && e.task.chatId === chatId)
      setTasks((l) => (e.task.stopped?.missing && !e.task.archivedAt ? [...l.filter((t) => t.id !== e.task.id), e.task] : l.some((t) => t.id === e.task.id) ? l.filter((t) => t.id !== e.task.id) : l));
  });
  const adds = addsInChat(tasks, msgs);
  return (messageId) => adds.filter((a) => a.messageId === messageId);
}
