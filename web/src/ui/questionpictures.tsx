// SPDX-License-Identifier: AGPL-3.0-only
// Several pictures on a question's card, such as each page of a plan (server/src/questionpictures.ts): each with
// its name, big with a click, and, where the card has a field for a change, a button that starts one about it.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { TaskComment } from "../api.ts";
import { Lightbox } from "./Lightbox.tsx";
import "../questiongroups.css";

const srcOf = (file: string) => `/api/files/${encodeURIComponent(file)}/image`;

/** `quiet`: one that is gone isn't there. */
export function QuestionPictures({ pictures, onAsk, quiet }: { quiet?: boolean; pictures: NonNullable<TaskComment["pictures"]>; onAsk?: (label: string) => void }) {
  const list = useRef<HTMLUListElement>(null);
  const [big, setBig] = useState<number | null>(null);
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const at = useRef(0);
  const close = () => {
    setBig(null);
    list.current?.querySelectorAll<HTMLElement>("[data-picture]")[at.current]?.focus();
  };
  // Escape closes the big picture alone, not the window its card is in
  useEffect(() => {
    if (big === null) return;
    at.current = big;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      close();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [big]);
  return (
    <>
      <ul className="q-pics" ref={list} data-question-pictures={pictures.length}>
        {pictures.map((p, i) => (
          <li key={p.file} hidden={quiet && gone.has(p.file)}>
            <button type="button" className="q-pics-open" aria-label={gone.has(p.file) ? `${p.label}: the picture can't be shown` : `Open the picture: ${p.label}`} disabled={gone.has(p.file)} onClick={() => setBig(i)} data-picture={p.file}>
              {gone.has(p.file) ? <span className="small muted">The picture can't be shown.</span> : <img src={srcOf(p.file)} alt="" loading="lazy" onError={() => setGone((g) => new Set([...g, p.file]))} />}
            </button>
            <div className="q-pics-f">
              <b>{p.label}</b>
              {onAsk && (
                <button type="button" className="linkbtn small" aria-label={`Ask for a change: ${p.label}`} onClick={() => onAsk(p.label)}>
                  Ask for a change
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {big !== null &&
        createPortal(
          <div onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}>
            <Lightbox images={pictures.map((p) => ({ src: srcOf(p.file), name: p.label }))} index={big} onClose={close} onChange={setBig} />
          </div>,
          document.body,
        )}
    </>
  );
}
