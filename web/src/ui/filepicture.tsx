// SPDX-License-Identifier: AGPL-3.0-only
// A PNG or JPEG on a message or a task, shown as a picture above its download link (files.tsx).
// The picture comes from GET /api/files/:id/image (server/src/taskimages.ts), which serves only a
// PNG or a JPEG by its bytes, inline, with nosniff; anything else is 404 there, and the picture
// falls back to the plain download link. It fits its column, up to a set height; a click opens it
// full size over the page, and Escape or a click closes it. Every other type stays a download link.
import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { pictureSrc } from "../filepicture.ts";
import "../filepicture.css";

export function FilePicture({ file, children }: { file: { id: string; name: string }; children: ReactNode }) {
  const [broken, setBroken] = useState(false);
  const [open, setOpen] = useState(false);
  const src = pictureSrc(file.id);
  useEffect(() => {
    if (!open) return;
    // first, and alone: Escape closes the picture, not the window under it
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      e.preventDefault();
      setOpen(false);
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [open]);
  if (broken) return <>{children}</>;
  return (
    <figure className="file-picture">
      <button
        type="button"
        className="file-picture-open"
        title={`Open ${file.name} full size`}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
      >
        <img src={src} alt={file.name} loading="lazy" onError={() => setBroken(true)} />
      </button>
      <figcaption>{children}</figcaption>
      {open &&
        createPortal(
          <div
            className="file-picture-full"
            role="dialog"
            aria-modal="true"
            aria-label={file.name}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              setOpen(false);
            }}
          >
            <img src={src} alt={file.name} />
          </div>,
          document.body,
        )}
    </figure>
  );
}
