// SPDX-License-Identifier: AGPL-3.0-only
// A question with a time limit (../questiontakes.ts): the line that counts down on what will be taken, and, once
// taken, the agent's own bubble under its question, with "Change".
import { useEffect, useState } from "react";
import { api, ApiError, type TaskComment } from "../api.ts";
import { useStore } from "../store.tsx";
import { useMyRoles } from "./workroles.tsx";
import { mayAnswer } from "../workroles.ts";
import { canChange, counts, takingLine, tookText } from "../questiontakes.ts";
import { serverNow } from "../workclock.ts";
import { WithTimes } from "./localtime.tsx";
import "../questiontakes.css";

/** The line that counts down. A screen reader finds it, and isn't told each second. */
export function Taking({ q }: { q: TaskComment }) {
  const [, tick] = useState(0);
  const on = counts(q);
  useEffect(() => {
    if (!on) return;
    const t = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, [on]);
  if (!on) return null;
  return (
    <span className="q-taking" role="timer" aria-live="off" data-taking={q.id}>
      {takingLine(q, serverNow())}
    </span>
  );
}

/** The card's own first click or letter: from then on it waits, here at once and for everybody through the server. */
export function useBegin(q: TaskComment, live: boolean, onChanged: (q: TaskComment) => void): () => void {
  return () => {
    if (!live || !counts(q)) return;
    onChanged({ ...q, takes: { begun: { at: serverNow() } } });
    api
      .post(`/api/tasks/${q.taskId}/comments/${q.id}/begin`, {})
      // the question's own event follows over the socket, in its order with an answer's; the answer itself tells what's wrong, where they give it
      .catch(() => {});
  };
}

/** "Change": the question opens again, in its place. */
export function ChangeTaken({ q, onChanged, reload }: { q: TaskComment; onChanged: (q: TaskComment) => void; reload: () => void }) {
  const { fail } = useStore();
  const mine = useMyRoles();
  const [busy, setBusy] = useState(false);
  if (!canChange(q) || !mayAnswer(q, mine)) return null;
  const change = () => {
    setBusy(true);
    api
      .post<{ comment: TaskComment }>(`/api/tasks/${q.taskId}/comments/${q.id}/change`, {})
      .then((r) => onChanged(r.comment))
      .catch((e) => {
        fail(e);
        if (e instanceof ApiError) reload();
      })
      .finally(() => setBusy(false));
  };
  return (
    <button type="button" className="btn sm" disabled={busy} onClick={change} data-change-taken={q.id}>
      Change
    </button>
  );
}

/** What the agent took, as its own message under its question. */
export function TookBubble({ q, onChanged, reload }: { q: TaskComment; onChanged: (q: TaskComment) => void; reload: () => void }) {
  return (
    <div className="took" data-took={q.id}>
      <div className="bub agent">
        <WithTimes text={tookText(q)} />
      </div>
      <ChangeTaken q={q} onChanged={onChanged} reload={reload} />
    </div>
  );
}
