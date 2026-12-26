// SPDX-License-Identifier: AGPL-3.0-only
// The agents of a chat that wait on a card in Needs you (waitingforyou.ts), kept live from the chat's tasks.
import { useEffect, useMemo, useRef, useState } from "react";
import { api, type Task } from "../api.ts";
import { useBus, useStore } from "../store.tsx";
import { agentsWaiting, type Waits } from "../waitingforyou.ts";

export function useAgentsWaiting(chatId: string): Map<string, Waits> {
  const { me } = useStore();
  const [tasks, setTasks] = useState<{ chatId: string; list: Task[] }>({ chatId, list: [] });
  // only the latest load lands, and only for the chat that is open
  const seq = useRef(0);
  const later = useRef<number | undefined>(undefined);
  const load = () => {
    const n = ++seq.current;
    api
      .get<{ tasks: Task[] }>(`/api/tasks?chat=${encodeURIComponent(chatId)}`)
      .then((r) => n === seq.current && setTasks({ chatId, list: r.tasks }))
      .catch(() => {});
  };
  useEffect(() => {
    load();
    return () => {
      seq.current++;
      clearTimeout(later.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId]);
  useBus((e) => {
    if (e.type !== "hello" && !(e.type === "task" && e.chatId === chatId)) return;
    clearTimeout(later.current);
    later.current = window.setTimeout(load, 300);
  });
  return useMemo(() => agentsWaiting(tasks.chatId === chatId ? tasks.list : [], me.workRoles ?? null), [tasks, chatId, me.workRoles]);
}
