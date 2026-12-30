// SPDX-License-Identifier: AGPL-3.0-only
// The line at the top of a chat: an agent with a card in Needs you waits for an answer, and isn't "ready".
import { test } from "node:test";
import assert from "node:assert/strict";
import { agentsWaiting } from "../web/src/waitingforyou.ts";

const card = (id: string, over: Record<string, unknown> = {}) => ({ id, status: "needs_you" as const, assigneeType: "agent", assigneeId: "designer", openQuestion: { id: `q-${id}`, title: "Approve the brief?", roles: [] as string[] }, ...over }) as never;

test("an agent with a card in Needs you waits for you; done, archived and people's cards say nothing", () => {
  assert.deepEqual([...agentsWaiting([card("t1")], null)], [["designer", { taskId: "t1", says: "Needs your answer" }]]);
  for (const over of [{ status: "done" }, { status: "working" }, { archivedAt: 5 }, { assigneeType: "user", assigneeId: "person-a" }]) assert.equal(agentsWaiting([card("t1", over)], null).size, 0, JSON.stringify(over));
});

test("a card with no question, such as a stopped one, waits for you too", () => {
  assert.equal(agentsWaiting([card("t1", { openQuestion: null })], null).get("designer")?.says, "Needs your answer");
});

test("a question for a work role this person doesn't hold waits for an answer; one they may answer comes first", () => {
  const theirs = card("t1", { openQuestion: { id: "q", roles: ["Designer"] } });
  assert.deepEqual(agentsWaiting([theirs], ["Engineer"]).get("designer"), { taskId: "t1", says: "Waiting for an answer" });
  assert.deepEqual(agentsWaiting([theirs], ["Designer"]).get("designer"), { taskId: "t1", says: "Needs your answer" });
  assert.deepEqual(agentsWaiting([theirs, card("t2")], ["Engineer"]).get("designer"), { taskId: "t2", says: "Needs your answer" });
});
