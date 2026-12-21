// SPDX-License-Identifier: AGPL-3.0-only
// Special chats (server/src/specialchats.ts): a chat marked when it's made, or later, keeps its tasks off
// the Board, by the mark and never by its name. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, Client } from "./helpers.ts";
import { addableChats } from "../web/src/newtask.ts";

test("a chat marked special when it's made: its tasks, plans and name stay off the Board, and stay in its own list", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const me = (await owner.get("/api/me")).json.user.id;
    const writer = await mockAgent(owner, "writer");
    const svc = h.app.svc;
    // the same name twice: only the mark tells them apart
    const make = async (special?: boolean) => (await owner.post("/api/chats", { name: "Example nightly report", agents: [writer.id], special })).json.chat;
    const nightly = await make(true);
    const plain = await make();
    assert.equal(nightly.special, true);
    assert.equal(plain.special, false);
    const plan = (chatId: string, planId: string) => {
      const t = svc.createTask({ chatId, title: "Gather", assigneeType: "agent", assigneeId: writer.id, planId, createdBy: writer.id });
      svc.updateTask(t.id, { status: "needs_you" });
      svc.insertMessage({ chatId, authorType: "agent", authorId: writer.id, kind: "plan", body: `Plan ${planId}`, meta: { planId, steps: [t] } });
      return t.id;
    };
    const off = plan(nightly.id, "plan_nightly");
    const on = plan(plain.id, "plan_plain");

    const board = async (q = "") => (await owner.get(`/api/board${q}`)).json;
    const b = await board();
    assert.deepEqual(b.tasks.map((t: any) => t.id), [on]);
    assert.deepEqual(b.options.chats, [plain.id], "not in the chat filter");
    assert.deepEqual(b.options.plans, ["plan_plain"]);
    assert.ok(!JSON.stringify(b).includes(nightly.id), "nothing of it anywhere on the board");
    assert.deepEqual((await board(`?chat=${nightly.id}`)).tasks, [], "not by a filter in the address either");

    assert.deepEqual((await owner.get(`/api/tasks?chat=${nightly.id}`)).json.tasks.map((t: any) => t.id), [off], "its own task list has it");
    const chats = (await owner.get("/api/chats")).json.chats;
    assert.ok(chats.some((c: any) => c.id === nightly.id && c.special === true), "it stays in the chat list");
    assert.deepEqual(addableChats(chats, me).map((c) => c.id), [plain.id], "the Board's add-a-task form leaves it out");
  } finally {
    await h.close();
  }
});

test("a chat made before can be marked, and unmarked, by a person in it: open pages hear of it; a rename keeps the mark", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const writer = await mockAgent(owner, "writer");
    assert.equal((await owner.post("/api/users", { email: "person-a@example.com", name: "Person A", password: "example-password-1", role: "member" })).status, 200);
    const outsider = new Client(h.url);
    assert.equal((await outsider.post("/api/login", { email: "person-a@example.com", password: "example-password-1" })).status, 200);
    const chat = (await owner.post("/api/chats", { name: "Example nightly report", agents: [writer.id] })).json.chat;
    h.app.svc.createTask({ chatId: chat.id, title: "Gather", createdBy: writer.id });
    const count = async () => (await owner.get("/api/board")).json.tasks.length;
    assert.equal(await count(), 1);

    assert.equal((await outsider.patch(`/api/chats/${chat.id}`, { special: true })).status, 403, "not by someone outside it");
    assert.equal(await count(), 1);

    const events: any[] = [];
    const stop = h.app.svc.bus.onEvent((e: any) => events.push(e));
    assert.equal((await owner.patch(`/api/chats/${chat.id}`, { special: true })).json.chat.special, true);
    stop();
    assert.equal(events.find((e) => e.type === "chat")?.chat.special, true);
    assert.equal(await count(), 0);
    const renamed = (await owner.patch(`/api/chats/${chat.id}`, { name: "Another name" })).json.chat;
    assert.deepEqual([renamed.name, renamed.special], ["Another name", true]);
    assert.equal(await count(), 0);
    assert.equal((await owner.patch(`/api/chats/${chat.id}`, { special: false })).json.chat.special, false);
    assert.equal(await count(), 1, "back on the board");

    const reviewer = await mockAgent(owner, "reviewer");
    const pair = h.app.svc.agentsChat(writer.id, reviewer.id);
    assert.equal((await owner.patch(`/api/chats/${pair}`, { special: true })).status, 400, "a group chat only");
  } finally {
    await h.close();
  }
});
