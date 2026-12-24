// SPDX-License-Identifier: AGPL-3.0-only
// Work roles in the web app (the server: server/src/workroles.ts), shown as "Roles": what a person does
// on the team, separate from their access rank. The install's list, read after sign-in, and how a
// question for some roles reads. Pure, so the tests can run it; the controls, and the read of
// GET /api/work-roles, are ui/workroles.tsx.

let list: string[] | null = null;
let unlisted: string[] = [];
/** Set from GET /api/work-roles's workRoles (null: the feature is off), with its unlisted roles. */
export const setWorkRoles = (w: { roles?: unknown; unlisted?: unknown } | undefined | null) => {
  list = w && Array.isArray(w.roles) ? w.roles.filter((r): r is string => typeof r === "string") : null;
  unlisted = w && Array.isArray(w.unlisted) ? w.unlisted.filter((r): r is string => typeof r === "string") : [];
};

/** A question's roles as people see them: the unlisted ones left out, unless they're all it has. */
export function shownRoles(roles: string[] | undefined): string[] {
  const hidden = new Set(unlisted.map((r) => r.toLowerCase()));
  const shown = (roles ?? []).filter((r) => !hidden.has(r.toLowerCase()));
  return shown.length ? shown : (roles ?? []);
}

/** Who may answer, in words: "a Product Owner", "a Designer or an Engineer"; "" for anyone. */
export const whoMayAnswer = (roles: string[] | undefined) => orList(shownRoles(roles).map(article));

/**
 * Why a person can't answer a question for some roles, as the server says it (server/src/workroles.ts
 * refusalText): which role can, then the people in the chat who hold one, or that nobody there does.
 * `members`: the chat's people; undefined when the chat isn't loaded, and nothing is said of who is in it.
 */
export function onlyText(roles: string[] | undefined, members?: { name: string; workRoles?: string[]; deactivated?: boolean }[]): string {
  const who = whoMayAnswer(roles);
  if (!who) return "Only someone with a role can answer this.";
  if (!members) return `Only ${who} can confirm this.`;
  const want = new Set((roles ?? []).map((r) => r.toLowerCase()));
  const can = members.filter((p) => !p.deactivated && p.workRoles?.some((r) => want.has(r.toLowerCase()))).map((p) => p.name).sort();
  return `Only ${who} can confirm this. ${can.length ? `${orList(can)} can confirm it.` : `Nobody in this chat is ${who}. Someone in this chat can add one.`}`;
}
/** The install's work roles, or null when the feature is off. */
export const workRolesList = () => list;

/** "x", "x or y", "x, y or z" */
export const orList = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} or ${xs[xs.length - 1]}`);
const article = (name: string) => (/^[aeiou]/i.test(name) ? `an ${name}` : `a ${name}`);

/**
 * Whether this person may answer a question. `mine` is null when the feature is off, or not known yet:
 * the server decides. With it on, a person with no role answers nothing; a question with no roles takes
 * anyone with a role; one with roles, a person who holds one of them. Only what the app shows: the
 * server checks, and its answer counts.
 */
export function mayAnswer(q: { workRoles?: string[] }, mine: string[] | null): boolean {
  if (mine === null) return true;
  if (!mine.length) return false;
  if (!q.workRoles?.length) return true;
  const held = new Set(mine.map((r) => r.toLowerCase()));
  return q.workRoles.some((r) => held.has(r.toLowerCase()));
}

/** A person's roles as one line: "Role A, Role B", or "No roles". */
export const rolesText = (roles: string[] | undefined) => (roles?.length ? roles.join(", ") : "No roles");
