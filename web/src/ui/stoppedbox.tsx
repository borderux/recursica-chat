// SPDX-License-Identifier: AGPL-3.0-only
// A task its agent stopped on a failure (the server: server/src/taskstopped.ts): in its window, a red box
// that says "Stopped", in one plain sentence what went wrong, then "Why it stopped" and the full reason,
// with a "Try again" button that asks the agent to pick up in the chat, the first click only. On its
// Board card, the same red box without the button, its reason cut to a few lines (the window has it all).
// Once someone clicks Try again, the stop is gone at once: no "Stopped", no sentence, no reason. The
// window says who asked the agent to try again, by name, and "Waiting for <agent>" until the agent
// starts; the Board card says "Waiting for <agent>". When the agent starts, the task is In progress and
// the window keeps only the line saying who asked. If the agent can't start, it stops the task again, with its reason.
// When another agent the work needs isn't in the chat (web/src/missingagent.ts), the button adds it and
// the work goes on; a person who can't add it reads who can. Try again isn't there until it's in the chat.
import { useState } from "react";
import { api, ApiError, type Task } from "../api.ts";
import { useStore } from "../store.tsx";
import { LocalTime } from "./localtime.tsx";
import { usePersonName } from "./answersentence.tsx";
import { addLabel, cantAdd } from "../missingagent.ts";
import "../stopped.css";

export function StoppedBox({ t, name }: { t: Task; name: string }) {
  const { fail, me } = useStore();
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState("");
  const s = t.stopped;
  if (!s) return null;
  const cant = s.missing ? cantAdd(s.missing, me.id) : "";
  const ask = (route: "retry" | "add-agent") => {
    setBusy(true);
    setRefused("");
    api
      .post(`/api/tasks/${t.id}/${route}`, {})
      .catch((e) => (e instanceof ApiError ? setRefused(e.message) : fail(e)))
      .finally(() => setBusy(false));
  };
  return (
    <section className="bt-stopped" aria-label="Stopped" data-stopped={t.id}>
      <div className="bt-h">Stopped</div>
      <p className="bt-stopped-why">{s.summary}</p>
      {s.reason && <StopReason id={`bt-stop-reason-${t.id}`} reason={s.reason} />}
      {s.missing && !cant && (
        <div>
          <button type="button" className="btn primary sm" data-add-agent={s.missing.id} disabled={busy} onClick={() => ask("add-agent")}>
            {addLabel(s.missing)}
          </button>
        </div>
      )}
      {cant && (
        <p className="small bt-stopped-state" data-who-can-add>
          {cant}
        </p>
      )}
      {s.retry && !s.missing && (
        <div>
          <button type="button" className="btn primary sm" data-try-again disabled={busy} onClick={() => ask("retry")}>
            Try again
          </button>
        </div>
      )}
      {refused && (
        <p className="small bt-refused" role="alert">
          {refused}
        </p>
      )}
    </section>
  );
}

/**
 * After a Try again: who asked, and when; while the agent hasn't started yet, "Waiting for <agent>".
 * In the window, in place of the stopped box.
 */
export function RetryingBox({ t, name }: { t: Task; name: string }) {
  const nameOf = usePersonName();
  const r = t.retrying;
  if (!r) return null;
  return (
    <section className={r.waiting ? "bt-retrying bt-retrying-waiting" : "bt-retrying"} aria-label={r.waiting ? `Waiting for ${name}` : "Try again"} data-retrying={t.id}>
      {r.waiting && <div className="bt-h">Waiting for {name}</div>}
      <p className="small bt-stopped-state" aria-live="polite">
        {nameOf(r.by)} asked {name} to try again, <LocalTime ms={r.at} iso={new Date(r.at).toISOString()} kind="time" />.
      </p>
    </section>
  );
}

/** The mark on a Board card after a Try again, until the agent starts: "Waiting for <agent>". */
export function WaitingMark({ t, name }: { t: Task; name: string }) {
  if (t.stopped || !t.retrying?.waiting) return null;
  return <span className="status waiting">Waiting for {name}</span>;
}

/** "Why it stopped" and the full reason, under the sentence, in the red box; `short` cuts it to a few lines. */
function StopReason({ id, reason, short }: { id: string; reason: string; short?: boolean }) {
  return (
    <div className="bt-stopped-reason" role="group" aria-labelledby={id}>
      <div className="bt-stopped-label" id={id}>
        Why it stopped
      </div>
      <p className={short ? "bt-reason bt-reason-short" : "bt-reason"} title={short ? reason : undefined}>
        {reason}
      </p>
    </div>
  );
}

/** On a Board card while its agent's stop stands: the red box, with its sentence and its reason, cut short. */
export function StoppedMark({ t }: { t: Task }) {
  const s = t.stopped;
  if (!s) return null;
  return (
    <div className="bt-stopped board-stopped" data-stopped-card={t.id}>
      <div className="bt-h">Stopped</div>
      <p className="bt-stopped-why">{s.summary}</p>
      {s.reason && <StopReason id={`board-stop-reason-${t.id}`} reason={s.reason} short />}
    </div>
  );
}
