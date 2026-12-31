// SPDX-License-Identifier: AGPL-3.0-only
// The picture a question is about, with its spot marked, if it has one (server/src/questionseries.ts). A picture with
// a spot scrolls inside its frame, and opens with the spot in view; one without shows whole. A click opens it big.
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { spotBox } from "../questionseries.ts";
import type { TaskComment } from "../api.ts";
import { Lightbox } from "./Lightbox.tsx";

export const pictureSrc = (file: string) => `/api/files/${encodeURIComponent(file)}/image`;

/** A picture over the whole page. Escape closes it alone, not the window its card is in. */
export function BigPicture({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      close.current();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);
  return createPortal(
    <div onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}>
      <Lightbox images={[{ src, name: alt }]} index={0} onClose={onClose} onChange={() => {}} />
    </div>,
    document.body,
  );
}

/** `quiet`: one that is gone shows nothing. */
export function QuestionPicture({ picture, quiet }: { quiet?: boolean; picture: NonNullable<TaskComment["picture"]> }) {
  const frame = useRef<HTMLDivElement>(null);
  const link = useRef<HTMLAnchorElement>(null);
  const [big, setBig] = useState(false);
  const src = pictureSrc(picture.file);
  // by its address: an effect that clears it can come after the picture's own error
  const [failed, setFailed] = useState("");
  const gone = failed === src;
  // the spot in the middle of the frame, once the picture's height is known
  const show = () => {
    const f = frame.current;
    if (f && picture.spot) f.scrollTop = Math.max(0, (picture.spot.y + picture.spot.h / 2) * f.scrollHeight - f.clientHeight / 2);
  };
  const close = () => {
    setBig(false);
    link.current?.focus();
  };
  const open = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; // a new tab opens it the browser's way
    e.preventDefault();
    e.stopPropagation();
    setBig(true);
  };
  if (gone && quiet) return null;
  if (gone)
    return (
      <p className="small muted" role="status" data-picture-gone>
        The picture can't be shown: {picture.alt}
      </p>
    );
  return (
    <div className={"q-pic" + (picture.spot ? "" : " q-pic-whole")} ref={frame} data-question-picture={picture.file}>
      <a ref={link} href={src} target="_blank" rel="noopener" aria-label={`Open the picture: ${picture.alt}`} onClick={open}>
        <img src={src} alt={picture.alt} onLoad={show} onError={() => setFailed(src)} />
        {picture.spot && <span className="q-spot" style={spotBox(picture.spot)} aria-hidden="true" />}
      </a>
      {big && <BigPicture src={src} alt={picture.alt} onClose={close} />}
    </div>
  );
}
