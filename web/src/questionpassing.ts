// SPDX-License-Identifier: AGPL-3.0-only
// A question passed on to somebody else (the server: server/src/questionpassing.ts; the button and its list:
// ui/questionpassing.tsx): who it can go to, and the words about it. Pure, so the tests can run it.
import type { TaskComment } from "./api.ts";

export interface PassPerson {
  id: string;
  name: string;
  handle: string;
  canAnswer: boolean;
}
export interface PassRole {
  value: string;
  label: string;
  expected?: true;
  /** The person asking has it too. */
  you?: true;
  here: PassPerson[];
  outside: PassPerson[];
}
/** GET /api/tasks/:id/comments/:cid/pass-on. */
export interface PassList {
  mayAdd: boolean;
  roles: PassRole[];
  people: { here: PassPerson[]; outside: PassPerson[] };
}

/** "x", "x and y", "x, y and z" */
const andList = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const nameOf = (p: { name: string; handle?: string }) => p.name || (p.handle ? `@${p.handle}` : "someone");
const names = (l: { name: string; handle?: string }[]) => andList(l.map(nameOf));

const nobody = (r: Pick<PassRole, "you">) => (r.you ? "Nobody else" : "Nobody");
/**
 * Beside a role in the list: who gets it, or that nobody here has it. That nobody at all has it only for a person who
 * may add members: anyone else isn't told who is outside the chat.
 */
export function roleLine(r: Pick<PassRole, "here" | "outside" | "you">, mayAdd: boolean): string {
  if (r.here.length) return names(r.here);
  return mayAdd && !r.outside.length ? `${nobody(r)} has this role yet` : `${nobody(r)} in this chat has this role`;
}
/** Over the choices for a role nobody here has. */
export const roleTitle = (r: Pick<PassRole, "label" | "you">): string => `${nobody(r)} in this chat has the role ${r.label}`;

/** What adding somebody means for them, said before the click. */
export const ADD_WORDS = "Someone you add gets this question, and can read this whole chat from its start.";
export const ADD_LABEL = "Add to this chat";
/** Beside a person who holds no role. */
export const NO_ROLE_WORDS = "Has no role yet, so can't answer. An admin can give one on the People page.";
/** The button that passes a question to a role nobody in the chat has. */
export const openLabel = (role: string) => `Leave it open for the role ${role}`;

type Passed = Pick<TaskComment, "passedOn" | "closed">;

/** Who a question was passed on to: "Passed on to Person B (Developer)", or that it's open for a role. */
export function passedTo(q: Passed): string {
  const p = q.passedOn;
  if (!p) return "";
  if (!p.people.length) return `Open for the role ${p.to?.label ?? ""}`;
  return `Passed on to ${names(p.people)}${p.to ? ` (${p.to.label})` : ""}`;
}

/** The line under a passed-on question's choices: who has it now, and what is used until they answer. */
export function passedWords(q: Passed): string {
  const c = q.closed;
  return `${passedTo(q)}.${!c?.choice ? "" : c.leftOpen ? " Until there's an answer, it stays open." : ' Until there\'s an answer, the choice marked "For now" is used.'}`;
}
