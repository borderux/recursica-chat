// SPDX-License-Identifier: AGPL-3.0-only
// A button of a question for some work roles only (workroles.ts): one card where a Reviewer goes on and
// only an Approver gives the final yes.
//
// - A choice may carry `workRoles`, one or more names of the server's list, on a question with buttons
//   (POST /api/service/tasks/:id/comments): never in a dropdown or a menu (questionpick.ts,
//   questionmenus.ts). An empty list is a 400, so a mistake never opens a button to everyone. On a
//   question with workRoles of its own, a button's must be among them.
// - Two checks, each alone enough:
//   - a person who holds none of them never gets the button: it's left out of what the server sends
//     them, in the comments route and on the live socket (forPerson);
//   - and their press is refused, by the roles they hold at that moment (choiceRefusal). The question
//     stays open for the others.
//   Both come on top of the question's own roles. A role gone from the server's list, or work roles
//   turned off: nobody has the button (fail closed).
// - A choice without workRoles is as ever. So is an answer in the person's own words: it presses no
//   button, and the service sees who wrote it and their roles.
// - A role that may press everything is named on each button, as it is on each question.
// - Once answered or closed, everyone sees the choice that was taken; the others stay left out.
// - A question with no button left for a person still shows, with the roles its buttons are for.
// - The agent can't take such a choice by itself when it closes a question (questionclosed.ts).
// - Storage: in the question's choices, no column of its own.
// - GET /api/service/features carries choiceRoles, always true. A server without it drops the roles in
//   silence, so a service asks first; the reply to the question carries them too.
import type { DB } from "./db.ts";
import type { Choice, TaskComment } from "./taskcomments.ts";
import { WorkRolesRefusal, answerRefusal, holdsRole, orList, parseQuestionRoles, questionRoles, shownRoles, workRolesOf } from "./workroles.ts";

/** The choices with the roles their request gives them (`raw`, as posted). `asked`: the question's own, as stored. Throws a WorkRolesRefusal. */
export function withChoiceRoles(db: DB, raw: unknown, choices: Choice[], asked: string | null, buttons: boolean): Choice[] {
  const own = asked ? new Set(JSON.parse(asked) as string[]) : null;
  return choices.map((c, i) => {
    const given = (raw as any[])[i]?.workRoles;
    if (given === undefined || given === null) return c;
    if (!buttons || c.menu) throw new WorkRolesRefusal(400, `choice ${i + 1} is in a dropdown or a menu: workRoles go on a button`);
    const stored = parseQuestionRoles(db, given, true);
    if (!stored) throw new WorkRolesRefusal(400, `choice ${i + 1}'s workRoles is empty: name the roles, or leave it out`);
    const roles = JSON.parse(stored) as string[];
    const out = own ? roles.filter((r) => !own.has(r)) : [];
    if (out.length) throw new WorkRolesRefusal(400, `choice ${i + 1} is for ${orList(out)}, who may not answer this question: add them to its workRoles`);
    return { ...c, workRoles: roles };
  });
}

/** Whether this person may have the button. */
const may = (db: DB, c: Choice, userId: string): boolean => !c.workRoles || holdsRole(db, c.workRoles, userId);

/** Why this person may not press the button, or "" when they may. The question's own roles are checked before. */
export function choiceRefusal(db: DB, c: Choice, userId: string): string {
  if (may(db, c, userId)) return "";
  return answerRefusal(db, JSON.stringify(c.workRoles), userId).replace(/^This question is/, () => `"${c.label}" is`) || "This button isn't for you.";
}

/** The values a person may choose, for the words of a refusal. */
export const valuesFor = (db: DB, choices: readonly Choice[], userId: string): string[] => choices.filter((c) => may(db, c, userId)).map((c) => c.value);

/** The roles of a question whose every button is for some and that takes no own words; else undefined: its own roles say it all. */
function buttonsRoles(choices: readonly Choice[], ownAnswer: boolean): string[] | undefined {
  if (ownAnswer || !choices.length || choices.some((c) => !c.workRoles)) return undefined;
  return [...new Set(choices.flatMap((c) => c.workRoles!))];
}

/** Who may answer a question, for its task: the roles of its buttons when each has some, else its own (`stored`). */
export function rolesToAnswer(db: DB, stored: unknown, choices: readonly Choice[], ownAnswer: boolean): string[] {
  const all = buttonsRoles(choices, ownAnswer);
  return all ? all : questionRoles(db, stored);
}

/** A comment as this person gets it: a question without the buttons that aren't for them. A copy. */
export function forPerson<C extends Pick<TaskComment, "choices" | "answer" | "closed" | "ownAnswer" | "workRoles">>(db: DB, comment: C, userId: string): C {
  if (!comment?.choices?.some((c) => c.workRoles)) return comment;
  const taken = comment.answer?.choice ?? comment.closed?.choice;
  const choices = comment.choices.filter((c) => c.value === taken || may(db, c, userId)).map(({ workRoles: _, ...c }) => c);
  // no button left: the card says who has them
  const roles = choices.length ? undefined : buttonsRoles(comment.choices, !!comment.ownAnswer);
  return { ...comment, choices, ...(roles ? { workRoles: shownRoles(workRolesOf(db), roles) } : {}) };
}
