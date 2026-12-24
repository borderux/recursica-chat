// SPDX-License-Identifier: AGPL-3.0-only
// The order of a Board column's cards (web/src/boardorder.ts): a goal's cards in the order of the work.
import { test } from "node:test";
import assert from "node:assert/strict";
import { workOrder } from "../web/src/boardorder.ts";

const card = (id: string, planId: string, createdAt: number, updatedAt: number, planGroupId = "") => ({ id, planId, createdAt, updatedAt, planGroupId });
const GROUPS = [{ id: "g1", name: "Order form", createdAt: 1, plans: ["p2", "p1"] }];
const PLANS = { p1: { agentId: "a", startedAt: 10 }, p2: { agentId: "a", startedAt: 20 }, p3: { agentId: "a", startedAt: 5 } };
const ids = (cards: ReturnType<typeof card>[]) => workOrder(cards, GROUPS, PLANS).map((c) => c.id);

test("a goal's cards stand in the order of the work, whichever changed last", () => {
  // the steps of a plan are made in the same moment, and the last one was touched last
  assert.deepEqual(ids([card("write brief", "p1", 10, 50), card("approve brief", "p1", 10, 90), card("write plan", "p2", 20, 60), card("approve plan", "p2", 20, 95)]), ["write brief", "approve brief", "write plan", "approve plan"]);
});

test("a step added to the first plan later stays with that plan; a task added to the goal stands where it was made", () => {
  assert.deepEqual(ids([card("a1", "p1", 10, 1), card("own", "", 15, 1, "g1"), card("b1", "p2", 20, 1), card("a2", "p1", 30, 1)]), ["a1", "a2", "own", "b1"]);
});

test("goals, plans and single tasks: the newest change first, as before", () => {
  assert.deepEqual(ids([card("other 1", "p3", 5, 70), card("other 2", "p3", 5, 7), card("goal 1", "p1", 10, 3), card("goal 2", "p1", 10, 80), card("alone", "", 40, 75)]), ["goal 1", "goal 2", "alone", "other 1", "other 2"]);
});

test("the cards given are left as they were", () => {
  const cards = [card("x", "", 1, 1), card("y", "", 2, 2)];
  workOrder(cards, [], {});
  assert.deepEqual(cards.map((c) => c.id), ["x", "y"]);
});
