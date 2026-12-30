// SPDX-License-Identifier: AGPL-3.0-only
// A question shows once in the chat (web/src/questionsaid.ts). Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_LEAD, questionLead } from "../server/src/questionsinchat.ts";
import { askedLater, onlyAsks, textUnderTitle } from "../web/src/questionsaid.ts";

test("a message that only asks what its card asks is left out; one that says more stays", () => {
  const q = { title: "Which theme should the page use?", body: "The page can be **light** or dark." };
  for (const same of [q.title, "**Which theme** should  the page use?", questionLead(q.title, q.body), q.body, `${q.title}\n\n${q.body}`]) assert.equal(onlyAsks(same, q), true, same);
  for (const more of ["The page is drawn. Which theme should the page use?", "I have a question.", "Which theme?"]) assert.equal(onlyAsks(more, q), false, more);
  const long = { title: "", body: "word ".repeat(MAX_LEAD) };
  assert.equal(onlyAsks(questionLead(long.title, long.body), long), true, "the server's lead, cut short");
  assert.equal(onlyAsks("A question for you: another one", q), false, "a lead for another question");
});

test("the card's text doesn't say its title again", () => {
  assert.equal(textUnderTitle("Which theme?", "Which theme?"), "");
  assert.equal(textUnderTitle("Which theme?", "**Which theme?**\n\nLight reads better.\n\nDark is new."), "Light reads better.\n\nDark is new.");
  assert.equal(textUnderTitle("Which theme?", "Light reads better."), "Light reads better.");
  assert.equal(textUnderTitle(null, "Which theme?"), "Which theme?");
});

test("two messages with one question: its card is under the later one", () => {
  const m = (id: string, commentId?: string) => ({ id, meta: commentId ? { question: { taskId: "t_1", commentId, title: "" } } : {} });
  assert.deepEqual([...askedLater([m("m1", "q1"), m("m2"), m("m3", "q2"), m("m4", "q1"), m("m5", "q1")])], ["m1", "m4"]);
});
