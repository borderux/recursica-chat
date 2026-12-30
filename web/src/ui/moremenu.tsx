// SPDX-License-Identifier: AGPL-3.0-only
// The menu with the three dots on a task list or a piece of work in the chat, with one entry (plancard.css).
import { useEffect, useRef, useState } from "react";
import { Icon } from "./ui.tsx";
import "../plancard.css";

export function MoreMenu({ label, icon, onPick }: { label: string; icon: string; onPick: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => !box.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      btn.current?.focus();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    // it belongs to its row: it goes when the row moves away
    const gone = () => setOpen(false);
    document.addEventListener("scroll", gone, true);
    box.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
      document.removeEventListener("scroll", gone, true);
    };
  }, [open]);
  return (
    <span className="plan-more" ref={box}>
      <button ref={btn} type="button" className="btn icon ghost sm" aria-label="More" title="More" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Icon n="more" size="sm" />
      </button>
      {open && (
        <span className="plan-menu" role="menu">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onPick();
            }}
          >
            <Icon n={icon} size="sm" />
            {label}
          </button>
        </span>
      )}
    </span>
  );
}
