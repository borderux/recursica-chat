// SPDX-License-Identifier: AGPL-3.0-only
// The rail's Needs you icon: a count of the Board's cards in Needs you (needsyoucount.ts), live, and a
// link to the board at that column (NEEDS_YOU_BOARD). Questions live on the cards, so the old Needs you
// screen is gone; its addresses lead on from here (NeedsRedirect).
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Approval, type Task } from "../api.ts";
import { useBus, useStore } from "../store.tsx";
import { NEEDS_YOU_BOARD } from "../board.ts";
import { afterTask, needsYouIds } from "../needsyoucount.ts";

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

/**
 * The old Needs you screen's addresses. /needs opens the board at Needs you. /needs/<id> was an
 * approval (a notification links to it): its chat, where the approval card has
 * the buttons, or the board when it has none or isn't found.
 */
export function NeedsRedirect({ id }: { id?: string }) {
  const { go, pending } = useStore();
  useEffect(() => {
    if (!id) return go(NEEDS_YOU_BOARD, true);
    let on = true;
    const to = (ap?: Approval) => on && go(ap?.chatId ? `/chats/${ap.chatId}` : NEEDS_YOU_BOARD, true);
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
