// SPDX-License-Identifier: AGPL-3.0-only
// Putting one task away, and the list of the ones put away (server/src/archive.ts): "Archive" in a task's
// window (screens/BoardTask.tsx), and "Archived tasks" at the top of the Board, each with "Restore".
import { useCallback, useEffect, useState } from "react";
import { api, type Task } from "../api.ts";
import { friendlyTime } from "../localtime.ts";
import { planWord } from "../planword.ts";
import { chatTitle } from "../screens/Chats.tsx";
import { useBus, useStore } from "../store.tsx";
import { Empty, Icon, Modal } from "./ui.tsx";

export function ArchiveTask({ t, onDone }: { t: Task; onDone: () => void }) {
  const { fail, toast } = useStore();
  const [busy, setBusy] = useState(false);
  const put = () => {
    setBusy(true);
    api
      .post(`/api/tasks/${t.id}/archive`, {})
      .then(() => {
        toast("Archived. It's under Archived tasks at the top of the board.");
        onDone();
      })
      .catch(fail)
      .finally(() => setBusy(false));
  };
  return (
    <button type="button" className="btn ghost" data-archive-task disabled={busy} onClick={put}>
      <Icon n="box" size="sm" />
      Archive
    </button>
  );
}

export function ArchivedTasksButton({ chatId }: { chatId: string }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button type="button" className="btn icon ghost sm board-archived" aria-label="Archived tasks" title="Archived tasks" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Icon n="box" size="sm" />
      </button>
      {open && <ArchivedTasks chatId={chatId} onClose={close} />}
    </>
  );
}

/** The archived tasks a person may see, the last one put away first; `chatId`: of that chat only. */
function ArchivedTasks({ chatId, onClose }: { chatId: string; onClose: () => void }) {
  const { chat, agent, fail } = useStore();
  const [list, setList] = useState<Task[] | null>(null);
  const load = useCallback(() => api.get<{ tasks: Task[] }>("/api/archived").then((r) => setList(r.tasks)).catch(fail), [fail]);
  useEffect(() => void load(), [load]);
  useBus((e) => {
    if (e.type === "hello" || e.type === "task") void load();
  });
  const shown = (list ?? []).filter((t) => !chatId || t.chatId === chatId).sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));
  const ofPlan = (id: string) => shown.filter((t) => t.planId === id);
  const restore = (path: string) => api.post(`${path}/restore`, {}).then(load).catch(fail);
  return (
    <Modal title="Archived tasks" onClose={onClose} width={640}>
      {!list ? (
        <div className="small muted">Loading</div>
      ) : !shown.length ? (
        <Empty icon="box">No archived tasks.</Empty>
      ) : (
        <ul className="arch">
          {shown.map((t, i) => {
            const c = chat(t.chatId);
            // a whole plan put away comes back at once, from its first task here
            const whole = !!t.planId && ofPlan(t.planId).length > 1 && shown.findIndex((x) => x.planId === t.planId) === i;
            return (
              <li key={t.id} data-archived={t.id}>
                <div className="grow">
                  <b>{t.title}</b>
                  <div className="small muted">
                    {c ? chatTitle(c, agent) : "A chat"}, archived {friendlyTime(t.archivedAt ?? 0, "date").text}
                  </div>
                </div>
                <span className="arch-f">
                  {whole && (
                    <button type="button" className="btn sm ghost" onClick={() => restore(`/api/plans/${t.planId}`)}>
                      Restore the {planWord}
                    </button>
                  )}
                  <button type="button" className="btn sm" onClick={() => restore(`/api/tasks/${t.id}`)}>
                    <Icon n="refresh" size="sm" />
                    Restore
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
}
