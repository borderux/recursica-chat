// SPDX-License-Identifier: AGPL-3.0-only
// A card opened over a chat (web/src/cardinchat.ts), with the Board's own window (screens/BoardTask.tsx).
// The chat stays where it is behind it: closing the card, Escape or Back leads back to the same spot.
import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { api, type Task } from "../api.ts";
import { useBus, useStore } from "../store.tsx";
import { TaskModal } from "../screens/BoardTask.tsx";
import { groupOfTask, type PlanGroupInfo, type Status } from "../board.ts";
import { boardOfCard, cardOf, chatWithCard } from "../cardinchat.ts";
import "../board.css";

/**
 * For the chat screen's root, before any link's own click: a plain click on a link to a card opens the card
 * here. A click for a new tab stays the browser's.
 */
export function useCardLinks(chatId: string | undefined): (e: MouseEvent) => void {
  const { go } = useStore();
  return (e) => {
    if (!chatId || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as Element).closest?.<HTMLAnchorElement>("a[href]");
    const id = a ? cardOf(a.href, location.origin) : "";
    if (!id) return;
    e.preventDefault();
    e.stopPropagation();
    // the step in the history is marked as the chat's own, so closing the card is Back
    const over = !!new URLSearchParams(location.search).get("task");
    const mark = over ? history.state : { cardInChat: true };
    go(chatWithCard(chatId, location.search, id), over);
    history.replaceState(mark, "", location.href);
  };
}

interface Around {
  tasks: Task[];
  plans: Record<string, string>;
  planGroups?: PlanGroupInfo[];
}

export function CardInChat({ chatId, id }: { chatId: string; id: string }) {
  const { go, fail } = useStore();
  const [around, setAround] = useState<Around | null>(null);
  const [moving, setMoving] = useState<Status | undefined>(undefined);
  const load = useCallback(() => api.get<Around>("/api/board?done=all").then(setAround).catch(() => {}), []);
  useEffect(() => void load(), [load, id]);
  useBus((e) => {
    if (e.type === "hello" || e.type === "plan_group") void load();
    if (e.type === "task" && e.task.id === id) setAround((d) => d && { ...d, tasks: d.tasks.map((t) => (t.id === id ? e.task : t)) });
  });
  // the link that opened it gets the focus back, without a scroll
  const from = useRef(document.activeElement as HTMLElement | null);
  useEffect(() => {
    const el = from.current;
    return () => {
      requestAnimationFrame(() => el?.isConnected && el.focus({ preventScroll: true }));
    };
  }, []);
  const closing = useRef(false);
  const close = () => {
    if (closing.current) return;
    closing.current = true;
    if (history.state?.cardInChat) history.back();
    else go(chatWithCard(chatId, location.search, ""), true); // opened from an address: the chat takes its place
  };
  const move = (t: Task, status: Status) => {
    if (status === t.status || t.archivedAt) return;
    setMoving(status);
    api
      .patch(`/api/tasks/${t.id}`, { status })
      .catch(fail)
      .finally(() => setMoving(undefined));
  };
  const t = around?.tasks.find((x) => x.id === id);
  const groups = around?.planGroups ?? [];
  return (
    <TaskModal
      key={id}
      id={id}
      task={t && moving ? { ...t, status: moving } : t}
      moving={moving}
      plans={around?.plans ?? {}}
      planGroup={t && groupOfTask(groups, t)}
      onMove={move}
      onClose={close}
      inChat={(x) => boardOfCard(x, groups)}
    />
  );
}
