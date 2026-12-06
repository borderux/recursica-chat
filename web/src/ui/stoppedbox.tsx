// SPDX-License-Identifier: AGPL-3.0-only
// A task its agent stopped on a failure (the server: server/src/taskstopped.ts): in its window, a box
// that says "Stopped" and, in one plain sentence, what went wrong, with a "Try again" button that asks
// the agent to pick up in the chat, the first click only; on its Board card, a "Stopped" mark. The full
// reason sits in the window's details.
import { useState } from "react";
import { api, ApiError, type Task } from "../api.ts";
import { useStore } from "../store.tsx";
import { LocalTime } from "./localtime.tsx";
import "../stopped.css";

export function StoppedBox({ t, name }: { t: Task; name: string }) {
  const { fail, who } = useStore();
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState("");
  const s = t.stopped;
  if (!s) return null;
  const retry = () => {
    setBusy(true);
    setRefused("");
    api
      .post(`/api/tasks/${t.id}/retry`, {})
      .catch((e) => (e instanceof ApiError ? setRefused(e.message) : fail(e)))
      .finally(() => setBusy(false));
  };
  return (
    <section className="bt-stopped" aria-label="Stopped" data-stopped={t.id}>
      <div className="bt-h">Stopped</div>
      <p className="bt-stopped-why">{s.summary}</p>
      {s.retried ? (
        <p className="small bt-stopped-state" aria-live="polite">
          {who(s.retried.by.id)} asked {name} to try again, <LocalTime ms={s.retried.at} iso={new Date(s.retried.at).toISOString()} kind="time" />.
        </p>
      ) : (
        s.retry && (
          <div>
            <button type="button" className="btn primary sm" data-try-again disabled={busy} onClick={retry}>
              Try again
            </button>
          </div>
        )
      )}
      {refused && (
        <p className="small bt-refused" role="alert">
          {refused}
        </p>
      )}
    </section>
  );
}

/** The mark on a Board card while its agent's stop stands. */
export function StoppedMark({ t }: { t: Task }) {
  if (!t.stopped) return null;
  return (
    <span className="status stopped-mark" title={t.stopped.summary}>
      Stopped
    </span>
  );
}
