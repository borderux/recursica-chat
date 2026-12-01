// SPDX-License-Identifier: AGPL-3.0-only
// The yellow "needs you" box of a task's window (web/src/needsyou.ts): a question with buttons that
// waits shows there, never a free-text Answer box beside it; once answered it stays until the agent moves
// the task on; the Answer box only when there's no question. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { needsYouBox, openQuestion } from "../web/src/needsyou.ts";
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

test("while a waiting question's comments load: nothing, never the Answer box; with no question waiting: the Answer box", () => {
  assert.equal(needsYouBox(null, "", true), null);
  assert.deepEqual(needsYouBox(null, "", false), { answerBox: true });
  assert.deepEqual(needsYouBox([comment()], "", false), { answerBox: true });
  assert.deepEqual(needsYouBox([], "", false), { answerBox: true });
});

test("once answered, the box keeps the question, under Answered by, until the agent moves the task on", () => {
  const q = question();
  assert.deepEqual(needsYouBox([q], "", true), { question: q });
  const now = { ...q, answer: { by: personA, choice: "leave-out", at: 2 } };
  // the task's count drops to 0 at once; the box still shows the question it showed, now answered
  assert.deepEqual(needsYouBox([now], q.id, false), { question: now });
  // an answered question it never showed (from before) doesn't come back: the Answer box
  assert.deepEqual(needsYouBox([now], "", false), { answerBox: true });
  // a question removed after it was shown: the Answer box
  assert.deepEqual(needsYouBox([{ ...now, deleted: true }], q.id, false), { answerBox: true });
});
