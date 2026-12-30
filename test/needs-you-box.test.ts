// SPDX-License-Identifier: AGPL-3.0-only
// The yellow "needs you" box of a task's window (web/src/needsyou.ts): a question with buttons that
// waits shows there, never a free-text Answer box beside it; an answer that waits for a note opens the
// note box; once answered, nothing more is asked; the Answer box only when the agent asked an open
// question. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { needsYouBox, openQuestion, waitingNote } from "../web/src/needsyou.ts";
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
  assert.deepEqual(needsYouBox([note, q]), { question: q });
  // the oldest waiting question first; an answered or removed one doesn't wait
  const answered = question({ answer: { by: personA, choice: "leave-out", at: 1 } });
  const gone = question({ deleted: true });
  const later = question();
  assert.equal(openQuestion([answered, gone, q, later]), q);
  assert.equal(openQuestion([note]), undefined, "a plain comment is no question");
  const others = comment({ choices: [] });
  assert.equal(openQuestion([others]), others, "every button is for others (server/src/choiceroles.ts): a question still");
});

test("while the comments load: nothing, never the Answer box; with no question at all: the Answer box", () => {
  assert.equal(needsYouBox(null), null);
  assert.deepEqual(needsYouBox([comment()]), { answerBox: true });
  assert.deepEqual(needsYouBox([]), { answerBox: true });
});

const answerOf = (q: TaskComment, choice: string, by = personA): TaskComment[] => [
  { ...q, answer: { by, choice, at: q.createdAt + 1 } },
  comment({ author: by, body: CHOICES.find((c) => c.value === choice)?.label ?? choice, answerTo: q.id, choice }),
];

test("once answered, the box shows the question answered and no free-text box: the agent asked nothing open", () => {
  const q = question();
  const [answered, reply] = answerOf(q, "leave-out");
  assert.deepEqual(needsYouBox([answered, reply]), { question: answered });
  // reopened later, still the answered question, never an empty Answer box
  assert.deepEqual(needsYouBox([comment(), answered, reply]), { question: answered });
  // the agent wrote a comment since: it asked something in words, so the Answer box
  assert.deepEqual(needsYouBox([answered, reply, comment({ body: "Which colour should the header be?" })]), { answerBox: true });
  // a new question since: that question
  const next = question();
  assert.deepEqual(needsYouBox([answered, reply, next]), { question: next });
  // a question removed: as if it was never asked
  assert.deepEqual(needsYouBox([{ ...answered, deleted: true }, reply]), { answerBox: true });
});

test("a choice that waits for a note opens the note box until the person's next comment", () => {
  const q = question({ choices: [{ value: "approve", label: "Approve" }, { value: "change", label: "Ask for a change", note: true }] });
  const [answered, reply] = answerOf(q, "change");
  assert.equal(waitingNote([answered, reply]), answered);
  assert.deepEqual(needsYouBox([answered, reply]), { note: answered });
  // an agent's comment doesn't count as the note
  assert.deepEqual(needsYouBox([answered, reply, comment()]), { note: answered });
  // the person's comment is the note: nothing waits
  const theNote = comment({ author: personA, body: "Make the header shorter." });
  assert.equal(waitingNote([answered, reply, theNote]), undefined);
  assert.deepEqual(needsYouBox([answered, reply, theNote]), { question: answered });
  // an ordinary choice waits for nothing
  const [plain, plainReply] = answerOf(q, "approve");
  assert.equal(waitingNote([plain, plainReply]), undefined);
  assert.equal(waitingNote(null), undefined);
});
