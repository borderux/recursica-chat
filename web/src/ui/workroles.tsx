// SPDX-License-Identifier: AGPL-3.0-only
// Work roles' controls (web/src/workroles.ts; the server: server/src/workroles.ts), shown as "Roles".
// The install's list comes from GET /api/work-roles, read once after sign-in (never the public
// /api/state). On the People page, each person's roles under their email, and for admins a Roles button that opens
// a list of the install's roles to tick (PUT /api/users/:id/work-roles). On a question for some roles,
// its "For: ..." line. Nothing here shows while the feature is off.
import { useEffect, useState } from "react";
import { api, type User } from "../api.ts";
import { useStore } from "../store.tsx";
import { Modal } from "./ui.tsx";
import { mayAnswer, rolesText, setWorkRoles, workRolesList } from "../workroles.ts";
import "../workroles.css";

let reading: Promise<string[] | null> | null = null;
/** Reads the list once per page; a failed read is tried again next time. */
function readWorkRoles(): Promise<string[] | null> {
  reading ??= api
    .get<{ workRoles: { roles: string[] } | null }>("/api/work-roles")
    .then((r) => {
      setWorkRoles(r.workRoles);
      return workRolesList();
    })
    .catch(() => {
      reading = null;
      return null;
    });
  return reading;
}

/** The install's work roles: null while the feature is off, or until the list is read. */
export function useWorkRoles(): string[] | null {
  const [list, setList] = useState(workRolesList());
  useEffect(() => {
    let live = true;
    void readWorkRoles().then((l) => live && setList(l));
    return () => {
      live = false;
    };
  }, []);
  return list;
}

/** The signed-in person's roles: null while the feature is off, or before the list and the people load. */
export function useMyRoles(): string[] | null {
  const { me, users } = useStore();
  if (!useWorkRoles()) return null;
  return users.find((u) => u.id === me.id)?.workRoles ?? null;
}

/** Whether the signed-in person may answer a question, by its roles and the one person it's for. */
export function useMayAnswer(): (q: Parameters<typeof mayAnswer>[0]) => boolean {
  const { me } = useStore();
  const mine = useMyRoles();
  return (q) => mayAnswer(q, mine, me.id);
}

/** A person's roles, under their email on the People page. */
export function PersonRoles({ u }: { u: User }) {
  if (!useWorkRoles()) return null;
  return <div className="small muted wr-line">Roles: {rolesText(u.workRoles)}</div>;
}

/** For admins: the Roles button on a person's row, and its dialog. */
export function PersonRolesButton({ u, label }: { u: User; label: string }) {
  const { isAdmin } = useStore();
  const [open, setOpen] = useState(false);
  const roles = useWorkRoles();
  if (!isAdmin || !roles) return null;
  return (
    <>
      <button className="btn sm soft" onClick={() => setOpen(true)} aria-label={`Roles for ${label}`}>
        Roles
      </button>
      {open && <RolesModal u={u} label={label} roles={roles} onClose={() => setOpen(false)} />}
    </>
  );
}

function RolesModal({ u, label, roles, onClose }: { u: User; label: string; roles: string[]; onClose: () => void }) {
  const { fail, reloadUsers, toast } = useStore();
  const [picked, setPicked] = useState<Set<string>>(new Set(u.workRoles ?? []));
  const [busy, setBusy] = useState(false);
  const flip = (r: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(r)) n.delete(r);
      else n.add(r);
      return n;
    });
  const save = async () => {
    setBusy(true);
    try {
      await api.put(`/api/users/${u.id}/work-roles`, { workRoles: roles.filter((r) => picked.has(r)) });
      await reloadUsers();
      toast("Roles saved");
      onClose();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Roles for ${label}`}
      sub="Questions for a role go to the people who hold it. A person with no role can't answer questions."
      onClose={onClose}
      width={420}
      footer={
        <>
          <button className="btn ghost" style={{ marginLeft: "auto" }} onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy} onClick={save}>
            Save
          </button>
        </>
      }
    >
      <div className="group wr-pick" role="group" aria-label="Roles">
        {roles.map((r) => (
          <label key={r} className="it wr-opt">
            <input type="checkbox" checked={picked.has(r)} onChange={() => flip(r)} />
            {r}
          </label>
        ))}
      </div>
    </Modal>
  );
}
