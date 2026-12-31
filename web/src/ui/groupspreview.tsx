// SPDX-License-Identifier: AGPL-3.0-only
// The picture in a question's window, drawn anew by its agent after each click (server/src/groupspreview.ts). Only the
// last click counts: one that comes while the agent still draws takes the place of the one before.
import { useEffect, useRef, useState } from "react";
import type { TaskComment } from "../api.ts";
import { complete, groupsBody, startOf, type GroupsNow } from "../questiongroups.ts";

/** A few clicks at once, or letters in a row, are one picture. */
const REST_MS = 90;

export function GroupsPreview({ q, now }: { q: TaskComment; now: GroupsNow }) {
  const groups = q.groups!;
  const first = q.picture ? `/api/files/${encodeURIComponent(q.picture.file)}/image` : "";
  const start = useRef(JSON.stringify(groupsBody(groups, startOf(groups), {})));
  const [src, setSrc] = useState(first);
  const [state, setState] = useState<"" | "draws" | "failed">("");
  const drawn = useRef("");
  const show = (url: string) => {
    if (drawn.current) URL.revokeObjectURL(drawn.current);
    drawn.current = url.startsWith("blob:") ? url : "";
    setSrc(url);
  };
  const ready = groups.every((g) => complete(g, now[g.id]));
  const asked = JSON.stringify(groupsBody(groups, now, {}));
  useEffect(() => {
    if (!ready) return;
    if (asked === start.current && first) {
      show(first);
      return setState("");
    }
    const stop = new AbortController();
    setState("draws");
    const t = window.setTimeout(async () => {
      try {
        const r = await fetch(`/api/tasks/${q.taskId}/comments/${q.id}/preview`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: `{"groups":${asked}}`, signal: stop.signal });
        if (r.status === 204) return; // a later click, in another tab
        if (!r.ok) throw new Error(String(r.status));
        const picture = await r.blob();
        if (stop.signal.aborted) return;
        show(URL.createObjectURL(picture));
        setState("");
      } catch {
        if (!stop.signal.aborted) setState("failed");
      }
    }, REST_MS);
    return () => {
      window.clearTimeout(t);
      stop.abort();
    };
  }, [asked, ready]);
  useEffect(() => () => void (drawn.current && URL.revokeObjectURL(drawn.current)), []);
  return (
    <div className="q-preview" data-preview={state || "shown"} aria-busy={state === "draws"}>
      {src && <img src={src} alt={q.picture?.alt ?? "What it looks like with these choices"} />}
      <p className="small muted" role="status">{state === "failed" ? "The picture doesn't show your last change. You can still apply it." : ""}</p>
    </div>
  );
}
