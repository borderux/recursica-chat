// SPDX-License-Identifier: AGPL-3.0-only
// The yellow "needs you" box of a task's window (web/src/needsyou.ts): a question with buttons that
// waits shows there, never a free-text Answer box beside it; once answered it stays while the agent works
// on its next question, also when the window opens again; the Answer box only when there's no question.
// Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { answeredLast, needsYouBox, openQuestion } from "../web/src/needsyou.ts";
import type { TaskComment } from "../web/src/api.ts";

const designer = { type: "agent" as const, id: "a_designer", name: "Designer" };
const personA = { type: "user" as const, id: "u_a", name: "Person A" };
const CHOICES = [
  { value: "write-again", label: "Write it again" },
  { value: "leave-out", label: "Leave it out" },
];
let n = 0;
const comment = (over: Partial<TaskComment> = {}): TaskComment => ({ id: `c${++n}`, taskId: "t1", author: designer, body: "A note.", createdAt: n * 1000, deleted: false, ...over });
const question = (over: Partial<TaskComment> = {}) => comment({ body: "What should I do with the pricing section?", choices: CHOICES, answer: null, ...over });

test("a waiting question with buttons fills the box, never the Answer box", () => {
  const note = comment();
  const q = question();
  assert.deepEqual(needsYouBox([note, q], "", true), { question: q });
  // the oldest waiting question first; an answered or removed one doesn't wait
  const answered = question({ answer: { by: personA, choice: "leave-out", at: 1 } });
  const gone = question({ deleted: true });
  const later = question();
  assert.equal(openQuestion([answered, gone, q, later]), q);
  assert.equal(openQuestion([note]), undefined, "a plain comment is no question");
  assert.equal(openQuestion([comment({ choices: [] })]), undefined, "no choices, no buttons: not this kind of question");
});

test("while the comments load: nothing, never the Answer box; with no question: the Answer box", () => {
  assert.equal(needsYouBox(null, "", true), null);
  // the count is 0 between two questions too, so loading shows nothing even then
  assert.equal(needsYouBox(null, "", false), null);
  // comments that couldn't load: the Answer box, unless the count says a question waits
  assert.deepEqual(needsYouBox(null, "", false, true), { answerBox: true });
  assert.equal(needsYouBox(null, "", true, true), null);
  assert.deepEqual(needsYouBox([comment()], "", false), { answerBox: true });
  assert.deepEqual(needsYouBox([], "", false), { answerBox: true });
});

test("once answered, the box keeps the question, under Answered by, until the agent moves the task on", () => {
  const q = question();
  assert.deepEqual(needsYouBox([q], "", true), { question: q });
  const now = { ...q, answer: { by: personA, choice: "leave-out", at: 2 } };
  // the task's count drops to 0 at once; the box still shows the question it showed, now answered
  assert.deepEqual(needsYouBox([now], q.id, false), { question: now });
  // a question removed after it was shown: the Answer box
  assert.deepEqual(needsYouBox([{ ...now, deleted: true }], q.id, false), { answerBox: true });
});

test("answered, closed and opened again before the next question: the answered question, never the Answer box", () => {
  const note = comment({ body: "Starting on the brief." });
  const q = question();
  const reply = comment({ author: personA, body: "Leave it out", answerTo: q.id, choice: "leave-out" });
  const now = { ...q, answer: { by: personA, choice: "leave-out", at: reply.createdAt } };
  // the window opened again: it showed nothing yet, and the task's count is 0
  assert.deepEqual(needsYouBox([note, now, reply], "", false), { question: now });
  assert.equal(answeredLast([note, now, reply]), now);
  // a person's comment after the answer doesn't change that
  assert.deepEqual(needsYouBox([note, now, reply, comment({ author: personA, body: "Thanks." })], "", false), { question: now });
  // the next question arrives: that one, with its buttons
  const next = question({ body: "Should the headline stay short?" });
  assert.deepEqual(needsYouBox([note, now, reply, next], "", true), { question: next });
});

test("an answered question the agent has spoken since doesn't come back: the Answer box", () => {
  const q = question();
  const reply = comment({ author: personA, body: "Leave it out", answerTo: q.id, choice: "leave-out" });
  const now = { ...q, answer: { by: personA, choice: "leave-out", at: reply.createdAt } };
  // the agent wrote since the answer, such as a need in its own words: the Answer box
  const later = comment({ body: "I need the brand colors to go on." });
  assert.deepEqual(needsYouBox([now, reply, later], "", false), { answerBox: true });
  assert.equal(answeredLast([now, reply, later]), undefined);
  // a removed question is no question: the answered one before it still counts
  assert.equal(answeredLast([now, reply, question({ deleted: true })]), now);
  // a deleted comment from the agent isn't speaking
  assert.equal(answeredLast([now, reply, { ...later, deleted: true }]), now);
  // no question at all, or one still waiting: nothing answered last
  assert.equal(answeredLast([comment()]), undefined);
  assert.equal(answeredLast([question()]), undefined);
  assert.equal(answeredLast(null), undefined);
});
