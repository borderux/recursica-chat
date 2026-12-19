// SPDX-License-Identifier: AGPL-3.0-only
// A mention of someone who isn't in the chat (server/src/notinchat.ts, web/src/notinchat.ts). The message
// keeps who it named that isn't in the chat, so its sender sees it at once with a button to add them.
// Once added, an agent is handed the earlier message and a person is told of it, once, as if just sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, agentReply, waitFor, Client, type Harness } from "./helpers.ts";
import { eventVisible } from "../server/src/eventfilter.ts";
import { ADD_LABEL, ADDED_LATE_TOAST, ADDED_TOAST, addedToast, AGENT_WAIT_MS as WEB_WAIT_MS, mayAddMembers, notInChatFor, notInChatText } from "../web/src/notinchat.ts";
import { AGENT_WAIT_MS } from "../server/src/notinchat.ts";

const PASSWORD = "correct horse battery";

/** A second person, signed in. Their username is the part of the email before the @. */
async function person(h: Harness, owner: Client, email: string): Promise<{ c: Client; id: string }> {
  const made = await owner.post("/api/users", { email, name: email.split("@")[0], password: PASSWORD });
  assert.equal(made.status, 200, JSON.stringify(made.json));
  const c = new Client(h.url);
  assert.equal((await c.post("/api/login", { email, password: PASSWORD })).status, 200);
  return { c, id: (await c.get("/api/me")).json.user.id };
}

const deliveriesTo = (h: Harness, agentId: string) => h.app.db.prepare("SELECT * FROM deliveries WHERE agent_id = ?").all(agentId) as any[];
const stored = (h: Harness, mid: string) => h.app.svc.message(mid)!;
/** Waits until every agent has answered what it was handed, so none is still at work when the app closes. */
const settled = (h: Harness) =>
  waitFor(() => !h.app.db.prepare("SELECT 1 FROM deliveries WHERE state NOT IN ('answered', 'failed', 'cancelled')").get(), "agents to finish");

test("the sender's line: only for their own message, with the button only where they may add members", () => {
  const m = { authorType: "user", authorId: "u_me", meta: { notInChat: [{ type: "agent", id: "a_1", handle: "designer" }] } };
  assert.deepEqual(notInChatFor(m, "u_me"), [{ type: "agent", id: "a_1", handle: "designer" }]);
  assert.deepEqual(notInChatFor(m, "u_other"), []);
  assert.deepEqual(notInChatFor({ ...m, authorType: "agent" }, "u_me"), []);
  assert.deepEqual(notInChatFor({ ...m, meta: {} }, "u_me"), []);
  assert.deepEqual(notInChatFor({ ...m, meta: { notInChat: [{ type: "bot", id: "x", handle: "x" }, null] } }, "u_me"), []);
  const agent = { type: "agent" as const, id: "a_1", handle: "designer" };
  const T = Date.UTC(2026, 11, 19, 9);
  assert.equal(notInChatText(agent, T, T + 60_000), "@designer isn't in this chat, so they didn't get this message. Added within a day of it, they get it.");
  assert.equal(notInChatText({ type: "user", id: "u_a", handle: "person-a" }, T, T + 60_000), "@person-a isn't in this chat, so they didn't get this message.");
  assert.equal(ADD_LABEL, "Add to chat");
  assert.equal(mayAddMembers({ kind: "group" }), true);
  assert.equal(mayAddMembers({ kind: "group", archivedAt: 1 }), false);
  assert.equal(mayAddMembers({ kind: "dm" }), false);
  assert.equal(mayAddMembers({ kind: "agents" }), false);
  assert.equal(mayAddMembers(undefined), false);
});

test("the day an agent's mention waits: the line says so, and once it's over, that adding won't send it", () => {
  assert.equal(WEB_WAIT_MS, AGENT_WAIT_MS, "the screen and the server hold the same day");
  const agent = { type: "agent" as const, id: "a_1", handle: "designer" };
  const person = { type: "user" as const, id: "u_a", handle: "person-a" };
  const T = Date.UTC(2026, 11, 19, 9);
  assert.equal(notInChatText(agent, T, T + AGENT_WAIT_MS), "@designer isn't in this chat, so they didn't get this message. Added within a day of it, they get it.");
  assert.equal(notInChatText(agent, T, T + AGENT_WAIT_MS + 1), "@designer isn't in this chat, so they didn't get this message. It's more than a day old, so adding them now won't send it.");
  assert.equal(notInChatText(person, T, T + 7 * AGENT_WAIT_MS), "@person-a isn't in this chat, so they didn't get this message.");
  assert.equal(addedToast(agent, T, T + 60_000), ADDED_TOAST);
  assert.equal(addedToast(agent, T, T + AGENT_WAIT_MS + 1), ADDED_LATE_TOAST);
  assert.equal(addedToast(person, T, T + 7 * AGENT_WAIT_MS), ADDED_TOAST);
});

test("an agent added more than a day after the mention isn't handed it; one from the last day is; a person gets an old one", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const designer = await mockAgent(owner, "designer");
    const a = await person(h, owner, "person-a@example.com");
    const chat = (await owner.post("/api/chats", { name: "acme launch" })).json.chat;
    const old = (await owner.post(`/api/chats/${chat.id}/messages`, { body: "@designer @person-a the plan, please" })).json.message;
    const recent = (await owner.post(`/api/chats/${chat.id}/messages`, { body: "@designer and the colours" })).json.message;
    // the first was sent a day and a minute ago
    h.app.db.prepare("UPDATE messages SET ts = ? WHERE id = ?").run(Date.now() - AGENT_WAIT_MS - 60_000, old.id);
    await owner.post(`/api/chats/${chat.id}/members`, { type: "agent", id: designer.id });
    assert.deepEqual(deliveriesTo(h, designer.id).map((d) => d.text), ["@designer and the colours"]);
    // dropped all the same, so it never reaches it later
    assert.deepEqual(stored(h, old.id).meta.notInChat, [{ type: "user", id: a.id, handle: "person-a" }]);
    assert.equal(stored(h, recent.id).meta.notInChat, undefined);
    const events: any[] = [];
    const off = h.app.bus.onEvent((e) => e.type === "mention" && events.push(e));
    try {
      await owner.post(`/api/chats/${chat.id}/members`, { type: "user", id: a.id });
    } finally {
      off();
    }
    assert.deepEqual(events.map((e) => e.message.id), [old.id], "a person is told of a mention of any age");
    await settled(h);
  } finally {
    await h.close();
  }
});

test("a mention event goes only to the person it's for", () => {
  const e = { type: "mention" as const, chatId: "c_1", userId: "u_a", message: {} };
  assert.equal(eventVisible(e, { userId: "u_a", isAdmin: false, seesChat: () => true }), true);
  assert.equal(eventVisible(e, { userId: "u_b", isAdmin: true, seesChat: () => true }), false);
  assert.equal(eventVisible(e, { userId: "u_a", isAdmin: false, seesChat: () => false }), false);
});

test("an agent that isn't in the chat: the sender is told, and once it's added it gets the message, once", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const designer = await mockAgent(owner, "designer");
    const chat = (await owner.post("/api/chats", { name: "acme launch" })).json.chat;
    const sent = await owner.post(`/api/chats/${chat.id}/messages`, { body: "@designer can you draft the sign-up screen?" });
    assert.equal(sent.status, 200);
    assert.deepEqual(sent.json.message.meta.notInChat, [{ type: "agent", id: designer.id, handle: "designer" }]);
    assert.equal(deliveriesTo(h, designer.id).length, 0, "not in the chat: nothing reaches it yet");

    const added = await owner.post(`/api/chats/${chat.id}/members`, { type: "agent", id: designer.id });
    assert.equal(added.status, 200);
    const got = deliveriesTo(h, designer.id);
    assert.equal(got.length, 1);
    assert.equal(got[0].text, "@designer can you draft the sign-up screen?");
    assert.equal(got[0].goal_id, sent.json.message.id);
    assert.equal(got[0].from_type, "user");
    await agentReply(owner, chat.id, designer.id, sent.json.message.ts);
    assert.equal(stored(h, sent.json.message.id).meta.notInChat, undefined, "the sender's line goes once it's delivered");

    // added again, or removed and added back: the message isn't handed over a second time
    await owner.post(`/api/chats/${chat.id}/members`, { type: "agent", id: designer.id });
    await owner.post(`/api/chats/${chat.id}/members`, { type: "agent", id: designer.id, remove: true });
    await owner.post(`/api/chats/${chat.id}/members`, { type: "agent", id: designer.id });
    assert.equal(deliveriesTo(h, designer.id).length, 1);
    await settled(h);
  } finally {
    await h.close();
  }
});

test("a person who isn't in the chat: once added, they alone are told of the earlier message", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const a = await person(h, owner, "person-a@example.com");
    const b = await person(h, owner, "person-b@example.com");
    const chat = (await owner.post("/api/chats", { name: "acme launch", users: [b.id] })).json.chat;
    const sent = await owner.post(`/api/chats/${chat.id}/messages`, { body: "@person-a and @person-b, a look at the plan?" });
    assert.deepEqual(sent.json.message.meta.notInChat, [{ type: "user", id: a.id, handle: "person-a" }], "person-b is in the chat");

    const events: any[] = [];
    const off = h.app.bus.onEvent((e) => e.type === "mention" && events.push(e));
    try {
      // person-b, who is in the chat, may add them too
      assert.equal((await b.c.post(`/api/chats/${chat.id}/members`, { type: "user", id: a.id })).status, 200);
    } finally {
      off();
    }
    assert.equal(events.length, 1);
    assert.equal(events[0].userId, a.id);
    assert.equal(events[0].chatId, chat.id);
    assert.equal(events[0].message.id, sent.json.message.id);
    assert.equal(stored(h, sent.json.message.id).meta.notInChat, undefined);
    // and they can read it now
    const read = await a.c.get(`/api/chats/${chat.id}/messages`);
    assert.ok(read.json.messages.some((m: any) => m.id === sent.json.message.id));
  } finally {
    await h.close();
  }
});

test("two waiting: adding one drops only that one, and each earlier message reaches it oldest first", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const designer = await mockAgent(owner, "designer");
    const writer = await mockAgent(owner, "writer");
    const chat = (await owner.post("/api/chats", { name: "acme launch" })).json.chat;
    const first = (await owner.post(`/api/chats/${chat.id}/messages`, { body: "@designer @writer the plan, please" })).json.message;
    const second = (await owner.post(`/api/chats/${chat.id}/messages`, { body: "@designer and the colours" })).json.message;
    await owner.post(`/api/chats/${chat.id}/members`, { type: "agent", id: designer.id });
    assert.deepEqual(
      deliveriesTo(h, designer.id).map((d) => d.text),
      ["@designer @writer the plan, please", "@designer and the colours"],
    );
    assert.deepEqual(stored(h, first.id).meta.notInChat, [{ type: "agent", id: writer.id, handle: "writer" }]);
    assert.equal(stored(h, second.id).meta.notInChat, undefined);
    assert.equal(deliveriesTo(h, writer.id).length, 0);
    await settled(h);
  } finally {
    await h.close();
  }
});

test("no line: a member, @all, a handle no one has, a deactivated person, and a direct message", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const designer = await mockAgent(owner, "designer");
    const writer = await mockAgent(owner, "writer");
    const c = await person(h, owner, "person-c@example.com");
    assert.equal((await owner.post(`/api/users/${c.id}/deactivate`, {})).status, 200);
    const chat = (await owner.post("/api/chats", { name: "acme launch", agents: [designer.id, writer.id] })).json.chat;
    for (const body of ["@designer hello", "@all hello", "@nobody-here hello", "@person-c hello"]) {
      const m = (await owner.post(`/api/chats/${chat.id}/messages`, { body })).json.message;
      assert.equal(m.meta.notInChat, undefined, body);
    }
    const dm = (await owner.post("/api/chats", { dmAgent: designer.id })).json.chat;
    const m = (await owner.post(`/api/chats/${dm.id}/messages`, { body: "ask @writer too" })).json.message;
    assert.equal(m.meta.notInChat, undefined);
    await settled(h);
  } finally {
    await h.close();
  }
});

test("a message sent with a file names who isn't in the chat too", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const designer = await mockAgent(owner, "designer");
    const chat = (await owner.post("/api/chats", { name: "acme launch" })).json.chat;
    const form = new FormData();
    form.append("body", "@designer the brief is attached");
    form.append("file", new Blob([new Uint8Array(Buffer.from("a brief"))]), "brief.txt");
    const r = await fetch(`${h.url}/api/chats/${chat.id}/files`, { method: "POST", headers: { origin: h.url, cookie: owner.cookie }, body: form });
    assert.equal(r.status, 200);
    const m = (await r.json()).message;
    assert.deepEqual(m.meta.notInChat, [{ type: "agent", id: designer.id, handle: "designer" }]);
  } finally {
    await h.close();
  }
});
