// SPDX-License-Identifier: AGPL-3.0-only
// A link to a card in a chat opens it over the chat (web/src/cardinchat.ts, web/src/ui/cardinchat.tsx; in
// a browser: e2e/card-in-chat.e2e.ts). Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { boardOfCard, cardOf, chatWithCard } from "../web/src/cardinchat.ts";

test("which links are a card's: this server's Board with a task, and nothing else", () => {
  const here = "https://chat.example.com";
  assert.equal(cardOf("/board?task=t_1", here), "t_1");
  assert.equal(cardOf(`${here}/board/?chat=c_1&task=t_1`, here), "t_1");
  for (const other of ["/board", "/board?column=needs_you", "/chats/c_1?task=t_1", "https://example.com/board?task=t_1", "mailto:person-a@example.com", "http://["]) assert.equal(cardOf(other, here), "", other);
});

test("the chat's address keeps what else it says", () => {
  assert.equal(chatWithCard("c_1", "", "t_1"), "/chats/c_1?task=t_1");
  assert.equal(chatWithCard("c_1", "?info=1&task=t_1", "t_2"), "/chats/c_1?info=1&task=t_2");
  assert.equal(chatWithCard("c_1", "?info=1&task=t_1", ""), "/chats/c_1?info=1");
  assert.equal(chatWithCard("c_1", "?task=t_1", ""), "/chats/c_1");
});

test("the Board from a card shows the card's goal alone, or its chat when it's in none", () => {
  const groups = [{ id: "pg_1", name: "Landing page", createdAt: 1, plans: ["plan_1"] }];
  assert.equal(boardOfCard({ chatId: "c_1", planId: "plan_1", planGroupId: "" }, groups), "/board?group=pg_1");
  assert.equal(boardOfCard({ chatId: "c_1", planId: "", planGroupId: "pg_1" }, groups), "/board?group=pg_1");
  assert.equal(boardOfCard({ chatId: "c_1", planId: "plan_2", planGroupId: "" }, groups), "/board?chat=c_1");
});
