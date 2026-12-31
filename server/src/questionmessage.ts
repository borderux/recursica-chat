// SPDX-License-Identifier: AGPL-3.0-only
// A question that shows as an ordinary message of its agent (taskcomments.ts asks and answers; web/src/ui/messagecard.tsx):
// nothing waits for an answer, and a person may still ask for a change.
//
// - `asMessage: true`, a service's to give with a question that is `optional` (questionstays.ts): the web app shows
//   its whole text in the agent's bubble, with its link and its pictures, and its 1 to MAX_MESSAGE_CHOICES choices as
//   small buttons under it. One with `note: true`, such as "Change", opens the field for the person's words; any other
//   answers at once, such as "Undo". After an answer or a closing the text stays, and only the buttons go.
// - It takes no groups, no pick, no `takes`, no approval, and no `stays`.
// - Storage: with what a question keeps (questioncards.ts Kept). GET /api/service/features: messageCards.
import { CommentRefusal, type Choice } from "./taskcomments.ts";

export const MAX_MESSAGE_CHOICES = 3;

const given = (v: unknown) => v !== undefined && v !== null && v !== false;

/** Whether a request asks for it, checked against the rest of the question. Throws a 400. */
export function parseAsMessage(card: Record<string, unknown>): { asMessage?: true } {
  const { asMessage } = card;
  if (asMessage === undefined || asMessage === null || asMessage === false) return {};
  const refuse = (why: string): never => {
    throw new CommentRefusal(400, why);
  };
  if (asMessage !== true) refuse("asMessage must be true or false");
  if (card.optional !== true) refuse("asMessage is for a question with optional: true");
  const other = ["groups", "pick", "takes", "stays", "series", "ownAnswer", "training"].find((k) => given(card[k]));
  if (other) refuse(`a question with asMessage takes no ${other}`);
  return { asMessage: true };
}

/** Its choices fit small buttons under a message. Throws a 400. */
export function checkMessageChoices(choices: readonly Choice[]): void {
  if (choices.length > MAX_MESSAGE_CHOICES) throw new CommentRefusal(400, `a question with asMessage has 1 to ${MAX_MESSAGE_CHOICES} choices, not ${choices.length}`);
  if (choices.some((c) => c.value === "approve")) throw new CommentRefusal(400, "an approval waits for a person: it can't be a message");
  if (choices.some((c) => c.file || c.list || c.field || c.menu)) throw new CommentRefusal(400, "a choice of a question with asMessage takes a note or nothing more");
}
