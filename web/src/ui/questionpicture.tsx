// SPDX-License-Identifier: AGPL-3.0-only
// The picture a question is about, with its spot marked, if it has one (server/src/questionseries.ts). A tall picture
// scrolls inside its frame, and opens with the spot in view. A click opens the whole picture.
import { useRef } from "react";
import { spotBox } from "../questionseries.ts";
import type { TaskComment } from "../api.ts";

export function QuestionPicture({ picture }: { picture: NonNullable<TaskComment["picture"]> }) {
  const frame = useRef<HTMLDivElement>(null);
  const src = `/api/files/${encodeURIComponent(picture.file)}/image`;
  // the spot in the middle of the frame, once the picture's height is known
  const show = () => {
    const f = frame.current;
    if (f && picture.spot) f.scrollTop = Math.max(0, (picture.spot.y + picture.spot.h / 2) * f.scrollHeight - f.clientHeight / 2);
  };
  return (
    <div className="q-pic" ref={frame} data-question-picture={picture.file}>
      <a href={src} target="_blank" rel="noopener" aria-label={`Open the picture: ${picture.alt}`}>
        <img src={src} alt={picture.alt} onLoad={show} />
        {picture.spot && <span className="q-spot" style={spotBox(picture.spot)} aria-hidden="true" />}
      </a>
    </div>
  );
}
