// SPDX-License-Identifier: AGPL-3.0-only
// A question with a time limit (../questiontakes.ts): the line that counts down on what will be taken, and, once
// taken, the agent's own bubble under its question, with "Change".
import { useEffect, useRef, useState } from "react";
import { api, ApiError, type TaskComment } from "../api.ts";
import { useStore } from "../store.tsx";
import { useMyRoles } from "./workroles.tsx";
import { mayAnswer } from "../workroles.ts";
import { againLine, canChange, counts, takingLine, tookText, watched } from "../questiontakes.ts";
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

/** Why the time runs again. A screen reader hears it once. */
export const TakingAgain = ({ q }: { q: TaskComment }) => (q.takes ? <p className={againLine(q) ? "small q-again" : "q-again-off"} role="status">{againLine(q)}</p> : null);

/** What is picked on the card and not sent, once it would be a whole answer. */
export type Picked = { choices: string[] } | { groups: object } | undefined;
/** How long the card waits before it tells of the next click, and of something picked. */
const TELL_MS = 20_000;
const PICKED_MS = 500;

/** The card's own first click or letter: from then on it waits, here at once and for everybody through the server. */
export function useBegin(q: TaskComment, live: boolean, onChanged: (q: TaskComment) => void): { begins: () => void; picks: (p: Picked) => void } {
  const picked = useRef<Picked>(undefined);
  const told = useRef({ at: 0, picked: "" });
  const timer = useRef(0);
  const on = live && watched(q);
  useEffect(() => () => window.clearTimeout(timer.current), [q.id, on]);
  const tell = () => {
    told.current = { at: Date.now(), picked: JSON.stringify(picked.current) ?? "" };
    api
      .post(`/api/tasks/${q.taskId}/comments/${q.id}/begin`, picked.current ? { picked: picked.current } : {})
      // the question's own event follows over the socket, in its order with an answer's; the answer itself tells what's wrong, where they give it
      .catch(() => {});
  };
  const later = (ms: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(tell, ms);
  };
  return {
    begins: () => {
      if (!on) return;
      if (counts(q)) {
        onChanged({ ...q, takes: { ...q.takes, at: undefined, again: undefined, chosen: undefined, begun: { at: serverNow() } } });
        return tell();
      }
      later(Math.max(PICKED_MS, told.current.at + TELL_MS - Date.now()));
    },
    // told soon after the click that picked it, so it counts even when the page is closed
    picks: (p) => {
      picked.current = p;
      if (on && told.current.at && (JSON.stringify(p) ?? "") !== told.current.picked) later(PICKED_MS);
    },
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
