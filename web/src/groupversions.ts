// SPDX-License-Identifier: AGPL-3.0-only
// A plan group's versions and "Save version" (ui/groupversions.tsx; the server: server/src/groupversions.ts).
// Pure, so the tests can run it.

export interface SavedVersion {
  number: number;
  name?: string;
  by?: { id: string; name: string };
  at: number;
  approved?: true;
  url?: string;
}
export interface GroupVersions {
  groupId: string;
  name: string;
  open: { number: number; state?: string } | null;
  saved: SavedVersion[];
  asked?: { number: number; name?: string; by: { id: string; name: string } };
  notSaved?: { number: number; why: string };
  /** this person may save the open version */
  may: boolean;
}

export const MAX_VERSION_NAME = 60;

let on = false;
/** Set once at boot, from GET /api/state's groupVersions (absent: off). */
export const setGroupVersions = (is: boolean | undefined) => {
  on = is === true;
};
export const groupVersionsOn = () => on;

/** The plan group the chat's line is about: the one that changed last, of those with something to save or being saved. */
export const lineGroup = (groups: readonly GroupVersions[]): GroupVersions | undefined => groups.find((g) => g.asked || (g.open && g.may));

const quoted = (s: string) => `"${s}"`;

/** What the line says before its buttons. */
export function versionLine(g: GroupVersions): string {
  if (g.asked) return `Saving version ${g.asked.number} of ${quoted(g.name)}`;
  if (g.notSaved && g.notSaved.number === g.open?.number) return `Version ${g.notSaved.number} of ${quoted(g.name)} wasn't saved: ${g.notSaved.why}`;
  return g.open ? `${quoted(g.name)}, version ${g.open.number}` : "";
}

/** "Version 2, For Thursday's review" */
export const versionTitle = (v: Pick<SavedVersion, "number" | "name">): string => `Version ${v.number}${v.name ? `, ${v.name}` : ""}`;

/** Who saved it: "Saved by Person A". Someone whose account is gone has no name. */
export const savedBy = (v: SavedVersion): string => (v.by?.name ? `Saved by ${v.by.name}` : "Saved");
