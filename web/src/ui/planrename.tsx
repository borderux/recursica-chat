// SPDX-License-Identifier: AGPL-3.0-only
// A name that can be renamed in place: the name with a small edit button, which turns it into a field
// with Save and Cancel. Enter saves, Escape cancels (and leaves the window around it open). The new name
// shows at once; the server's live event brings it everywhere else (server/src/planrenames.ts).
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useStore } from "../store.tsx";
import { Icon } from "./ui.tsx";
import { RENAME_TEXT, renameValue } from "../planrename.ts";

export function Renamable({ name, icon, text, save }: { name: string; icon?: ReactNode; text: { button: string; field: string }; save: (name: string) => Promise<unknown> }) {
  const { fail } = useStore();
  const [editing, setEditing] = useState(false);
  const [typed, setTyped] = useState(name);
  const [shown, setShown] = useState(name);
  const [busy, setBusy] = useState(false);
  useEffect(() => setShown(name), [name]);
  const next = renameValue(typed, shown);
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (!next || busy) return;
    setBusy(true);
    save(next)
      .then(() => {
        setShown(next);
        setEditing(false);
      })
      .catch(fail)
      .finally(() => setBusy(false));
  };
  if (!editing)
    return (
      <span className="board-plan pr-name">
        {icon}
        <span>{shown}</span>
        <button
          type="button"
          className="btn icon ghost sm pr-edit"
          aria-label={text.button}
          title={text.button}
          onClick={() => {
            setTyped(shown);
            setEditing(true);
          }}
        >
          <Icon n="edit" size="sm" />
        </button>
      </span>
    );
  return (
    <form className="pr-form" onSubmit={submit}>
      <input
        className="input sm"
        aria-label={text.field}
        value={typed}
        maxLength={200}
        autoFocus
        onFocus={(e) => e.target.select()}
        onChange={(e) => setTyped(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            setEditing(false);
          }
        }}
      />
      <button type="submit" className="btn sm primary" disabled={!next || busy}>
        {RENAME_TEXT.save}
      </button>
      <button type="button" className="btn sm ghost" onClick={() => setEditing(false)}>
        {RENAME_TEXT.cancel}
      </button>
    </form>
  );
}
