// SPDX-License-Identifier: AGPL-3.0-only
// The board on a phone (phone.css): one column over the full width. These tabs name every column with its
// count; a tap goes to it, and swiping the columns moves the tab. It opens at Needs input when a card
// waits there, otherwise at In progress.
import { useEffect, useRef, useState, type RefObject } from "react";
import type { ColumnKey } from "../board.ts";
import { usePhone } from "../phone.ts";

export interface BoardTab {
  key: ColumnKey;
  label: string;
  count: number;
}

export const firstTab = (tabs: BoardTab[]): ColumnKey | undefined =>
  (tabs.find((t) => t.key === "needs_you" && t.count > 0) ?? tabs.find((t) => t.key === "progress") ?? tabs[0])?.key;

export function BoardTabs({ tabs, cols, ready }: { tabs: BoardTab[]; cols: RefObject<HTMLDivElement | null>; ready: boolean }) {
  const phone = usePhone();
  const [on, setOn] = useState<ColumnKey | undefined>();
  const col = (k: ColumnKey) => cols.current?.querySelector<HTMLElement>(`[data-col="${k}"]`);
  const show = (k: ColumnKey, smooth = true) => {
    const el = col(k);
    if (el && cols.current) cols.current.scrollTo({ left: el.offsetLeft - cols.current.offsetLeft, behavior: smooth ? "smooth" : "instant" });
  };
  // once, with the first cards: later changes never move the board under a thumb
  const opened = useRef(false);
  useEffect(() => {
    if (!phone || !ready || opened.current) return;
    opened.current = true;
    const k = firstTab(tabs);
    if (!k) return;
    setOn(k);
    show(k, false);
  }, [phone, ready, tabs]);
  useEffect(() => {
    const box = cols.current;
    if (!box || !phone) return;
    const at = () => {
      const w = box.clientWidth;
      const near = tabs.find((t) => {
        const el = col(t.key);
        return el && Math.abs(el.offsetLeft - box.offsetLeft - box.scrollLeft) < w / 2;
      });
      if (near) setOn(near.key);
    };
    box.addEventListener("scroll", at, { passive: true });
    return () => box.removeEventListener("scroll", at);
  });
  if (!phone || tabs.length < 2) return null;
  return (
    <div className="board-tabs" role="group" aria-label="Columns">
      {tabs.map((t) => (
        <button key={t.key} type="button" aria-pressed={on === t.key} data-tab={t.key} onClick={() => show(t.key)}>
          <span className="board-tab-n num">{t.count}</span>
          <span>{t.label}</span>
        </button>
      ))}
    </div>
  );
}
