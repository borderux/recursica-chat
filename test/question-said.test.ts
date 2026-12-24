// SPDX-License-Identifier: AGPL-3.0-only
// A question shows once in the chat (web/src/questionsaid.ts), and a person who gave a plan group's name
// isn't asked for it again (server/src/plangroupnamed.ts). Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { gaveName, givesName } from "../server/src/plangroupnamed.ts";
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

test("which words give a name", () => {
  for (const yes of ["Week page", "“Week page”.", "week  page", 'Please make "Week page" for me', "Let's call it week page, please", "Name it: Week page"]) assert.equal(givesName(yes, "Week page"), true, yes);
  for (const no of ["Design the week page with a calendar", "call it week pages", "", "Week"]) assert.equal(givesName(no, "Week page"), false, no);
});

test("a person who gave the name isn't asked for it again; a suggestion is still asked about", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const designer = await mockAgent(owner, "designer");
    const { db, svc } = h.app;
    serviceCommand(db, "service-create", ["example-design"]);
    serviceCommand(db, "service-drive", ["example-design", "designer"]);
    const token = serviceCommand(db, "service-token", ["example-design"]).stdout ?? "";
    const chat = (await owner.post("/api/chats", { name: "acme page", agents: [designer.id] })).json.chat;
    const me = (await owner.get("/api/me")).json.user.id;
    const say = (body: string) => svc.insertMessage({ chatId: chat.id, authorType: "user", authorId: me, kind: "text", body, meta: {} });
    const plan = async (key: string, name: string, messageId: string) => {
      const r = await fetch(`${h.url}/api/service/chats/${chat.id}/plans`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ agent: "designer", title: "Draft", steps: ["Draft"], planGroup: { key, name, messageId } }) });
      assert.equal(r.status, 201);
      return ((await r.json()) as any).planGroup;
    };
    const pending = async () => (await owner.get("/api/plan-groups/namings")).json.namings.map((n: any) => n.name);
    const start = say("Please design the week page.");
    assert.equal(gaveName(h.app, { messageId: start.id, chatId: chat.id, userId: me }, "Week page"), false);
    say("Spring launch");
    assert.equal((await plan("design:launch", "Spring launch", start.id)).name, "Spring launch");
    assert.deepEqual(await pending(), [], "they wrote the name, so no window");
    // given as the answer to a question on a card
    const task = svc.createTask({ chatId: chat.id, title: "Name it", assigneeType: "agent", assigneeId: designer.id, createdBy: designer.id });
    db.prepare("INSERT INTO task_comments(id, task_id, author_type, author_id, body, created_at) VALUES('tcm_1', ?, 'user', ?, 'Autumn launch', ?)").run(task.id, me, Date.now());
    await plan("design:autumn", "Autumn launch", start.id);
    assert.deepEqual(await pending(), []);
    await plan("design:week", "Week page", start.id);
    assert.deepEqual(await pending(), ["Week page"], "the agent's own suggestion");
  } finally {
    await h.close();
  }
});
