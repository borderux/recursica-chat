// SPDX-License-Identifier: AGPL-3.0-only
// "Save version" above a chat's message box, and a plan group's versions in a task's window (the server:
// server/src/groupversions.ts). One press saves; a name is for whoever wants one. Nothing shows while the
// server has them off.
import { useCallback, useEffect, useState } from "react";
import { api } from "../api.ts";
import { useBus, useStore } from "../store.tsx";
import { groupVersionsOn, lineGroup, MAX_VERSION_NAME, savedBy, versionLine, versionTitle, type GroupVersions } from "../groupversions.ts";
import { ago, fullTime } from "./ui.tsx";
import "../groupversions.css";

/** The chat's plan groups with versions, kept up with the live events. */
function useGroupVersions(chatId: string | undefined): GroupVersions[] {
  const [got, setGot] = useState<{ chatId: string; groups: GroupVersions[] }>();
  const load = useCallback(() => {
    if (!chatId || !groupVersionsOn()) return;
    api.get(`/api/chats/${chatId}/group-versions`).then((r) => setGot({ chatId, groups: r.groups as GroupVersions[] })).catch(() => {});
  }, [chatId]);
  useEffect(load, [load]);
  useBus((e) => {
    if (e.type === "hello" || (e.type === "plan_group" && e.chatId === chatId)) load();
  });
  return got && got.chatId === chatId ? got.groups : [];
}

function SaveVersion({ g }: { g: GroupVersions }) {
  const { fail } = useStore();
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState<string | null>(null);
  if (!g.open || g.asked || !g.may) return null;
  const save = async () => {
    setBusy(true);
    try {
      await api.post(`/api/plan-groups/${g.groupId}/save-version`, { number: g.open!.number, ...(g.open!.state ? { state: g.open!.state } : {}), ...(name?.trim() ? { name } : {}) });
      setName(null);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  if (name === null)
    return (
      <span className="gv-do">
        <button className="btn sm" data-save-version disabled={busy} onClick={save}>
          Save version
        </button>
        <button className="btn sm soft" data-name-version disabled={busy} onClick={() => setName("")}>
          Save with a name
        </button>
      </span>
    );
  return (
    <form
      className="gv-do gv-named"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation(); // the task's window stays open
        setName(null);
      }}
    >
      <input className="input sm" autoFocus aria-label="The version's name" placeholder="For Thursday's review" maxLength={MAX_VERSION_NAME} value={name} onChange={(e) => setName(e.target.value)} />
      <button className="btn sm" data-save-version disabled={busy || !name.trim()}>
        Save version
      </button>
      <button type="button" className="btn sm soft" disabled={busy} onClick={() => setName(null)}>
        Cancel
      </button>
    </form>
  );
}

/** Above the message box: the open version of the plan group that changed last. */
export function VersionLine({ chatId }: { chatId: string }) {
  const g = lineGroup(useGroupVersions(chatId));
  if (!g) return null;
  return (
    <div className="gv-line" data-version-line role="status">
      <span className="gv-says">{versionLine(g)}</span>
      <SaveVersion key={`${g.groupId} ${g.open?.number}`} g={g} />
    </div>
  );
}

/** In a task's window: its plan group's versions, the open one first. */
export function VersionList({ chatId, groupId }: { chatId: string; groupId: string | undefined }) {
  const g = useGroupVersions(groupId ? chatId : undefined).find((x) => x.groupId === groupId);
  const now = g?.asked ?? g?.open;
  if (!g || (!now && !g.saved.length)) return null;
  return (
    <section className="gv-list" aria-label="Versions" data-version-list>
      <div className="bt-h">Versions</div>
      <ul>
        {now && (
          <li>
            <span className="gv-says">{g.asked || g.notSaved ? versionLine(g) : `Version ${now.number}, not saved yet`}</span>
            <SaveVersion key={now.number} g={g} />
          </li>
        )}
        {g.saved.map((v) => (
          <li key={v.number} data-version={v.number}>
            <span className="gv-says">
              {v.url ? (
                <a href={v.url} target="_blank" rel="noopener noreferrer">
                  {versionTitle(v)}
                </a>
              ) : (
                versionTitle(v)
              )}
              {v.approved && <b className="gv-approved">Approved</b>}
            </span>
            <span className="small muted" title={fullTime(v.at)}>
              {savedBy(v)}, {Date.now() - v.at < 60_000 ? "just now" : ago(v.at)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
