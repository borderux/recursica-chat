// SPDX-License-Identifier: AGPL-3.0-only
// The naming question (server/src/plangroupnaming.ts): when a plan group starts from a person's message,
// that person, and only they, is asked what to call it, in a small window pre-filled with the name it
// has (the agent's suggestion until they answer). It shows when the app opens and, live, when they're
// asked while it's open. "Not now" puts it off until the app opens again; nothing waits on them. Its
// choices and text: web/src/plangroupnaming.ts.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, type PlanGroupNaming as Naming } from "../api.ts";
import { useBus, useStore } from "../store.tsx";
import { Modal } from "./ui.tsx";
import { NAMING_TEXT, applyNaming, namingAnswer, nextNaming } from "../plangroupnaming.ts";
import "../plangroupnaming.css";

export function PlanGroupNaming() {
  const { fail } = useStore();
  const [list, setList] = useState<Naming[]>([]);
  const [later, setLater] = useState<Set<string>>(() => new Set());
  const load = useCallback(() => api.get<{ namings: Naming[] }>("/api/plan-groups/namings").then((r) => setList(r.namings)), []);
  useEffect(() => {
    load().catch(() => {});
  }, [load]);
  useBus((e) => {
    if (e.type === "hello") load().catch(() => {});
    if (e.type === "plan_group_naming") setList((l) => applyNaming(l, e.naming));
  });
  const n = nextNaming(list, later);
  if (!n) return null;
  return <Ask key={n.groupId} n={n} onLater={() => setLater((s) => new Set(s).add(n.groupId))} onDone={(x) => setList((l) => applyNaming(l, x))} fail={fail} />;
}

function Ask({ n, onLater, onDone, fail }: { n: Naming; onLater: () => void; onDone: (n: Naming) => void; fail: (e: unknown) => void }) {
  const [name, setName] = useState(n.name);
  const [busy, setBusy] = useState(false);
  const answer = namingAnswer(name, n);
  const save = (e?: FormEvent) => {
    e?.preventDefault();
    if (!answer || busy) return;
    setBusy(true);
    api
      .post<{ naming: Naming }>(`/api/plan-groups/${n.groupId}/naming`, answer)
      .then((r) => onDone(r.naming))
      .catch((x) => {
        setBusy(false);
        fail(x);
      });
  };
  return (
    <Modal
      title={NAMING_TEXT.title}
      onClose={onLater}
      width={440}
      footer={
        <>
          <span className="grow" />
          <button className="btn ghost" onClick={onLater}>
            {NAMING_TEXT.later}
          </button>
          <button className="btn primary" disabled={!answer || busy} onClick={() => save()}>
            {NAMING_TEXT.save}
          </button>
        </>
      }
    >
      <form className="pgn" onSubmit={save}>
        {n.excerpt && (
          <div className="pgn-from">
            <span className="small muted">{NAMING_TEXT.from}</span>
            <blockquote>{n.excerpt}</blockquote>
          </div>
        )}
        <label className="pgn-field">
          <span>{NAMING_TEXT.label}</span>
          <input className="input" value={name} maxLength={200} autoFocus onChange={(e) => setName(e.target.value)} onFocus={(e) => e.target.select()} />
        </label>
        <p className="small muted">{NAMING_TEXT.until(n.name)}</p>
      </form>
    </Modal>
  );
}
