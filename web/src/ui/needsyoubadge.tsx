// SPDX-License-Identifier: AGPL-3.0-only
// The number on the rail's Board icon: the Board's cards in Needs input (needsyoucount.ts), live.
// Questions live on the cards, so the old Needs you screen is gone, and the Tasks screen (screens/Tasks.tsx,
// upstream's, kept as it is) is not shown. Their addresses lead on from here (NeedsRedirect, TasksRedirect).
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Approval, type Task } from "../api.ts";
import { useBus, useStore } from "../store.tsx";
import { boardForTasks, boardOf } from "../board.ts";
import { afterTask, needsYouIds } from "../needsyoucount.ts";
import { firstQuestion } from "../questionlink.ts";
import { useToQuestion } from "./questionlink.tsx";

/** How many of the board's cards are in Needs you, kept live from the same events the Board uses. */
export function useNeedsYouCount(): number {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  const idsRef = useRef(ids);
  idsRef.current = ids;
  // only the latest load lands, as on the Board
  const seq = useRef(0);
  const load = useCallback(() => {
    const n = ++seq.current;
    api
      .get<{ tasks: Task[] }>("/api/board")
      .then((d) => n === seq.current && setIds(needsYouIds(d.tasks)))
      .catch(() => {});
  }, []);
  useEffect(load, [load]);
  const later = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(later.current), []);
  const soon = () => {
    clearTimeout(later.current);
    later.current = window.setTimeout(load, 300);
  };
  useBus((e) => {
    // reconnected: catch up; a chat made, joined, left or archived: its tasks come onto the board or leave it
    if (e.type === "hello" || e.type === "chat") soon();
    if (e.type !== "task") return;
    const r = afterTask(idsRef.current, e.task);
    if (r.ids !== idsRef.current) setIds((idsRef.current = r.ids));
    if (r.reload) soon();
  });
  return ids.size;
}

/** The number on the board's icon, a button of its own: it leads to the oldest question. */
export function NeedsYouNumber({ n }: { n: number }) {
  const { go, me, fail } = useStore();
  const to = useToQuestion();
  if (!n) return null;
  const open = () => {
    api
      .get<{ tasks: Task[] }>("/api/board")
      .then((d) => {
        const t = firstQuestion(d.tasks, me.workRoles ?? null);
        if (t) to(t);
        else go(boardOf());
      })
      .catch(fail);
  };
  const says = `Go to the oldest question: ${n} waiting`;
  return (
    <button type="button" className="rail-number" title={says} aria-label={says} onClick={open}>
      <span className="badge">{n > 99 ? "99+" : n}</span>
    </button>
  );
}

/**
 * The old Needs you screen's addresses. /needs opens the board. /needs/<id> was an
 * approval (a notification links to it): its chat, where the approval card has
 * the buttons, or the board when it has none or isn't found.
 */
export function NeedsRedirect({ id }: { id?: string }) {
  const { go, pending } = useStore();
  useEffect(() => {
    if (!id) return go(boardOf(), true);
    let on = true;
    const to = (ap?: Approval) => on && go(ap?.chatId ? `/chats/${ap.chatId}` : boardOf(), true);
    const known = pending.find((a) => a.id === id);
    if (known) to(known);
    else
      api
        .get<{ approvals: Approval[] }>("/api/approvals")
        .then((r) => to(r.approvals.find((a) => a.id === id)))
        .catch(() => to());
    return () => {
      on = false;
    };
    // once per address: the store's list changing mustn't send the person on twice
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  return null;
}

/** The Tasks screen's addresses: the board, one chat's part of it, or the task's card (board.ts boardForTasks). */
export function TasksRedirect({ id, task }: { id?: string; task?: string }) {
  const { go } = useStore();
  useEffect(() => go(boardForTasks(id, task), true), [id, task, go]);
  return null;
}
