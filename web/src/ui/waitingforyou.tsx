// SPDX-License-Identifier: AGPL-3.0-only
// The agents of a chat that wait on a card in Needs you (waitingforyou.ts), kept live from the chat's tasks.
import { useEffect, useMemo, useRef, useState } from "react";
import { api, type Task } from "../api.ts";
import { useBus, useStore } from "../store.tsx";
import { agentsWaiting, type Waits } from "../waitingforyou.ts";

/** The chat's tasks, live, and the agents that wait on one of them. */
export function useAgentsWaiting(chatId: string): { waiting: Map<string, Waits>; tasks: Task[] } {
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
    // at once, so a clock and the place of a question never lag behind; the whole list follows
    if (e.type === "task" && e.chatId === chatId) setTasks((l) => (l.chatId === chatId ? { chatId, list: [...l.list.filter((t) => t.id !== e.task.id), e.task] } : l));
    if (e.type !== "hello" && !(e.type === "task" && e.chatId === chatId)) return;
    clearTimeout(later.current);
    later.current = window.setTimeout(load, 300);
  });
  return useMemo(() => {
    const list = tasks.chatId === chatId ? tasks.list : [];
    return { waiting: agentsWaiting(list, me.workRoles ?? null), tasks: list };
  }, [tasks, chatId, me.workRoles]);
}
