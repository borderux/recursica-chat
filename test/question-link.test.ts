// SPDX-License-Identifier: AGPL-3.0-only
// Whatever says that it waits for a person leads to the question: which one, its words and its address.
import { test } from "node:test";
import assert from "node:assert/strict";
import { askedIn, askPath, asks, firstQuestion, needsWords } from "../web/src/questionlink.ts";

const t = (id: string, at: number, over: object = {}) => ({ id, chatId: "c1", status: "needs_you", archivedAt: null, stopped: null, openQuestion: { id: "q-" + id, title: "Is this layout right?", roles: [] as string[], at }, ...over }) as any;

test("the oldest question comes first, and one this person may answer before the others", () => {
  assert.equal(firstQuestion([t("b", 2), t("a", 1), t("c", 3)], null)?.id, "a");
  const theirs = t("a", 1, { openQuestion: { id: "q", title: "x", roles: ["Designer"], at: 1 } });
  assert.equal(firstQuestion([theirs, t("b", 2)], ["Engineer"])?.id, "b");
  assert.equal(firstQuestion([theirs], ["Engineer"])?.id, "a");
  assert.equal(firstQuestion([], null), undefined);
});

test("only an open question that waits counts", () => {
  assert.equal(asks(t("a", 1)), true);
  for (const over of [{ status: "done" }, { archivedAt: 5 }, { openQuestion: null }, { stopped: { by: "x" } }]) assert.equal(asks(t("a", 1, over)), false, JSON.stringify(over));
});

test("its words and its address", () => {
  assert.equal(needsWords(t("a", 1), null), "Needs your answer");
  assert.equal(needsWords(t("a", 1, { openQuestion: { id: "q", title: "x", roles: ["Designer"] } }), ["Engineer"]), "Waiting for an answer");
  assert.equal(askedIn(askPath(t("a b", 1))), "a b");
  assert.equal(askedIn("/chats/c1"), "");
});
