// SPDX-License-Identifier: AGPL-3.0-only
// A question another one took the place of (questionstays.ts `replaces`). An agent can't end an approval: closing one is
// refused (questionclosed.ts). It can only ask it anew, and the old card closes as the new one comes, so one card is open
// for it at any time.
//
// - `replaces` on a question whose approval a person gave (answered "approve"): 409 { answered: true }. The yes stands,
//   and no new card asks for it again. An answer that asks for a change lets the new card come, as ever.
// - `replaces` on an approval nobody answered: the new question has the choice "approve" too, is not `optional`, and
//   nobody may press its "approve" who couldn't press the old one: else 409, without `answered`, and the old card
//   stays open. A service that then asks without `replaces` has two cards open, and neither is lost.
// - The old question carries closed: { at, by: "<the new question>" } and no choice, and its `answer` stays null: neither
//   a yes nor a no. The web app says that a newer version took its place, with a link to it.
// - A person's later answer to it is refused, 409, with the reason. So is a closing that takes a choice: 409
//   { replaced: true }. "Change" and the countdown don't bring it back.
// - Each one is a line in the server's log: the two ids and the agent's, no text of the card.
// - GET /api/service/features carries approvalReplaces, always true.
import type { DB } from "./db.ts";
import { CommentRefusal, storedChoices, type Choice } from "./taskcomments.ts";

const APPROVE = "approve";
const list = (raw: unknown): string[] | undefined => (typeof raw === "string" && raw ? (JSON.parse(raw) as string[]) : undefined);

/** Who may press "approve": undefined for everybody who may answer at all, null for a question without it. */
const approvers = (choices: readonly Choice[], roles: unknown): string[] | undefined | null => {
  const c = choices.find((x) => x.value === APPROVE);
  return c ? (c.workRoles ?? list(roles)) : null;
};

/** Whether the new question may take the old one's place. Throws a 409. `roles`: the new one's, as stored. */
function mayReplace(db: DB, old: string, next: { choices: readonly Choice[]; roles: unknown; optional: boolean }): void {
  if (db.prepare("SELECT 1 FROM task_comments WHERE answer_to = ? AND choice = ?").get(old, APPROVE)) throw new CommentRefusal(409, "A person approved this question, so no other takes its place", { answered: true });
  const q = db.prepare("SELECT choices, work_roles, closed, (SELECT 1 FROM task_comments a WHERE a.answer_to = q.id) AS answered FROM task_comments q WHERE q.id = ?").get(old) as { choices: unknown; work_roles: unknown; closed: string | null; answered: 1 | null };
  const before = approvers(storedChoices(q.choices) ?? [], q.work_roles);
  if (before === null || q.answered || q.closed) return;
  const after = approvers(next.choices, next.roles);
  if (after === null || next.optional) throw new CommentRefusal(409, "An approval waits for a person: only a question with the choice approve, and not optional, takes its place");
  if (before && (!after || after.some((r) => !before.includes(r)))) throw new CommentRefusal(409, "The new question's approve is for more people than the old one's");
}

/** What a person is told who answers the old one after all. */
export const REPLACED_TEXT = "A newer version took this question's place, so your answer wasn't taken. The newest one is in the chat.";
/** What an agent reads of it. */
export const replacedWords = (by: string): string => `(over: a newer question, ${by}, took its place. Nobody answered this one, and nothing was approved)`;

/**
 * Writes the new question (`insert`) and closes the old one, as one: a server that stops in between has done neither, so
 * two cards are never open for one approval. An old one that has an answer, or was closed, stays as it is.
 */
export function inItsPlace(db: DB, old: string, next: { id: string; agentId: string; choices: readonly Choice[]; roles: unknown; optional: boolean }, at: number, insert: () => void): void {
  db.exec("SAVEPOINT in_its_place");
  let closed = 0;
  try {
    mayReplace(db, old, next);
    insert();
    closed = Number(db.prepare("UPDATE task_comments SET closed = ? WHERE id = ? AND closed IS NULL AND NOT EXISTS (SELECT 1 FROM task_comments a WHERE a.answer_to = ?)").run(JSON.stringify({ at, by: next.id }), old, old).changes);
    db.exec("RELEASE in_its_place");
  } catch (e) {
    db.exec("ROLLBACK TO in_its_place; RELEASE in_its_place");
    throw e;
  }
  if (closed) console.log(`Question ${old} was replaced by ${next.id}, asked by agent ${next.agentId}.`);
}
