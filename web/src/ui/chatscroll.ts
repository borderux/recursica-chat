// SPDX-License-Identifier: AGPL-3.0-only
// The chat's message list on the page, kept where chatscroll.ts says: at the newest message, or at
// the spot the reader scrolled up to. It settles again whenever the list or any row in it changes
// size, so a picture or card that renders after the messages arrive doesn't leave the reader above
// the bottom.
import { useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { ChatScroll, type ScrollBox } from "../chatscroll.ts";

// message rows: data-msg-id on a chat bubble, data-mid on an agent's status line (agentvoice.tsx)
const ROW = "[data-msg-id],[data-mid]";

function boxOf(el: HTMLElement): ScrollBox {
  const topOf = (row: Element) => row.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
  return {
    get scrollTop() {
      return el.scrollTop;
    },
    set scrollTop(v: number) {
      el.scrollTop = v;
    },
    get scrollHeight() {
      return el.scrollHeight;
    },
    get clientHeight() {
      return el.clientHeight;
    },
    rowTop(id) {
      const q = CSS.escape(id);
      const row = el.querySelector(`[data-msg-id="${q}"],[data-mid="${q}"]`);
      return row ? topOf(row) : null;
    },
    asks() {
      const rows = el.querySelectorAll<HTMLElement>(ROW);
      const row = rows[rows.length - 1];
      const card = row?.querySelector<HTMLElement>("[data-open-question]");
      return card && !row.querySelector("[data-changing]") ? { id: card.dataset.openQuestion ?? "", top: topOf(row) } : null;
    },
    firstShown() {
      const edge = el.getBoundingClientRect().top;
      const rows = el.querySelectorAll<HTMLElement>(ROW);
      // rows run top to bottom: find the first whose bottom is below the list's top edge
      let lo = 0;
      let hi = rows.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (rows[mid].getBoundingClientRect().bottom > edge) hi = mid;
        else lo = mid + 1;
      }
      const row = rows[lo];
      if (!row) return null;
      return { id: row.dataset.msgId ?? row.dataset.mid ?? "", top: row.getBoundingClientRect().top - edge + el.scrollTop };
    },
  };
}

/**
 * For the chat's message list: `stick` (false while the reader is scrolled up), `settle` to call after
 * the messages change, and `onScroll` for the list.
 */
export function useChatScroll(chatId: string, threadRef: RefObject<HTMLDivElement | null>) {
  const scroll = useMemo(() => new ChatScroll(chatId), [chatId]);
  const watched = useRef<{ el: HTMLElement; stop: () => void } | null>(null);
  // the list shows up only once the chat has loaded, so look for it after every render
  useLayoutEffect(() => {
    const el = threadRef.current;
    if (watched.current?.el === el) return;
    watched.current?.stop();
    watched.current = null;
    scroll.attach(el ? boxOf(el) : null);
    if (!el) return;
    scroll.settle();
    if (typeof ResizeObserver === "undefined") return;
    const sizes = new ResizeObserver(() => scroll.settle());
    sizes.observe(el);
    for (const c of el.children) sizes.observe(c);
    const rows = new MutationObserver((changes) => {
      for (const ch of changes) {
        for (const n of ch.addedNodes) if (n instanceof Element) sizes.observe(n);
        for (const n of ch.removedNodes) if (n instanceof Element) sizes.unobserve(n);
      }
    });
    rows.observe(el, { childList: true });
    watched.current = {
      el,
      stop: () => {
        sizes.disconnect();
        rows.disconnect();
      },
    };
  });
  useLayoutEffect(
    () => () => {
      watched.current?.stop();
      watched.current = null;
      scroll.attach(null);
    },
    [scroll],
  );
  return { stick: scroll.stick, settle: () => scroll.settle(), onScroll: () => scroll.scrolled() };
}
