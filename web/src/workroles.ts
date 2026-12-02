// SPDX-License-Identifier: AGPL-3.0-only
// Work roles in the web app (the server: server/src/workroles.ts), shown as "Roles": what a person does
// on the team, separate from their access rank. The install's list, read after sign-in, and how a
// question for some roles reads. Pure, so the tests can run it; the controls, and the read of
// GET /api/work-roles, are ui/workroles.tsx.

let list: string[] | null = null;
/** Set from GET /api/work-roles's workRoles (null: the feature is off). */
export const setWorkRoles = (w: { roles?: unknown } | undefined | null) => {
  list = w && Array.isArray(w.roles) ? w.roles.filter((r): r is string => typeof r === "string") : null;
};
/** The install's work roles, or null when the feature is off. */
export const workRolesList = () => list;

/** "x", "x or y", "x, y or z" */
export const orList = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} or ${xs[xs.length - 1]}`);
const article = (name: string) => (/^[aeiou]/i.test(name) ? `an ${name}` : `a ${name}`);

/** A question's line for its roles: "For: Role A or Role B". "" when it has none. */
export const forLine = (roles: string[] | undefined) => (roles?.length ? `For: ${orList(roles)}` : "");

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

/**
 * The yellow box's heading: "<agent> needs you"; for a question for roles this person doesn't hold,
 * "<agent> needs a Role A"; for a person with no role, "<agent> needs someone with a role".
 */
export const needsLine = (name: string, q: { workRoles?: string[] }, mine: string[] | null) =>
  mayAnswer(q, mine) ? `${name} needs you` : q.workRoles?.length ? `${name} needs ${orList(q.workRoles.map(article))}` : `${name} needs someone with a role`;

/** A person's roles as one line: "Role A, Role B", or "No roles". */
export const rolesText = (roles: string[] | undefined) => (roles?.length ? roles.join(", ") : "No roles");
