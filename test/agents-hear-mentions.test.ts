// SPDX-License-Identifier: AGPL-3.0-only
// Which agents a message wakes (server/src/addressed.ts): an agent hears a message that mentions it,
// or, with no one mentioned, a person's message in a direct chat of one person and that agent. A
// message that mentions only people wakes no agent, in any chat, also one that holds one agent. Each
// case four ways: a person-only mention, an agent mention, both, and none. Invented names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { addressed, type Room } from "../server/src/addressed.ts";
import { startApp, setupOwner, mockAgent, agentReply } from "./helpers.ts";
import { personHandle } from "../server/src/profile.ts";

const DESIGNER = { id: "a-1", handle: "designer" };
const WRITER = { id: "a-2", handle: "writer" };
const PERSON = { type: "user" as const, id: "u-1" };
const wakes = (room: Room, named: string[], from: { type: "user" | "agent"; id: string } = PERSON) => addressed(room, from, named).sort();

test("a chat of two people and one agent: only a mention of the agent wakes it", () => {
  const room = { kind: "group", people: 2, agents: [DESIGNER] };
  assert.deepEqual(wakes(room, ["person-b"]), [], "a person-only mention: no agent answers");
  assert.deepEqual(wakes(room, ["designer"]), ["a-1"]);
  assert.deepEqual(wakes(room, ["person-b", "designer"]), ["a-1"], "both: the agent mentioned answers");
  assert.deepEqual(wakes(room, []), [], "none: no agent answers, though the chat holds one");
});

test("a direct chat, one person and one agent, as a direct message or a channel: no mention wakes it, a person-only mention doesn't", () => {
  for (const kind of ["dm", "group"]) {
    const room = { kind, people: 1, agents: [DESIGNER] };
    assert.deepEqual(wakes(room, ["person-b"]), [], `${kind}: a person-only mention`);
    assert.deepEqual(wakes(room, ["designer"]), ["a-1"], `${kind}: the agent mentioned`);
    assert.deepEqual(wakes(room, ["person-b", "designer"]), ["a-1"], `${kind}: both`);
    assert.deepEqual(wakes(room, []), ["a-1"], `${kind}: none, so it's for the agent`);
  }
});

test("a chat of one person and two agents: each agent mentioned, @all for both, and no one with no mention, not the last to speak", () => {
  const room = { kind: "group", people: 1, agents: [DESIGNER, WRITER] };
  assert.deepEqual(wakes(room, ["person-b"]), []);
  assert.deepEqual(wakes(room, ["writer"]), ["a-2"]);
  assert.deepEqual(wakes(room, ["person-b", "writer"]), ["a-2"]);
  assert.deepEqual(wakes(room, []), []);
  assert.deepEqual(wakes(room, ["all"]), ["a-1", "a-2"]);
  assert.deepEqual(wakes(room, ["here", "person-b"]), ["a-1", "a-2"]);
});

test("an agent's message wakes only the agents it mentions, never itself, and never by @all or by a direct chat", () => {
  const room = { kind: "group", people: 1, agents: [DESIGNER, WRITER] };
  const designer = { type: "agent" as const, id: "a-1" };
  assert.deepEqual(wakes(room, ["writer"], designer), ["a-2"], "a hand-off");
  assert.deepEqual(wakes(room, ["designer"], designer), []);
  assert.deepEqual(wakes(room, ["all"], designer), []);
  assert.deepEqual(wakes({ kind: "dm", people: 1, agents: [DESIGNER] }, [], designer), []);
});

test("on the server: a person-only mention, an agent mention, both and none, in a chat of two people and one agent and in a direct chat", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const designer = await mockAgent(owner, "designer");
    const add = await owner.post("/api/users", { email: "person-b@example.com", name: "Person B", password: "example-password-1", role: "member" });
    assert.equal(add.status, 200);
    const b = personHandle(h.app.db as never, add.json.user.id);
    assert.ok(b, "the person has a handle");
    const deliveries = (chatId: string) => (h.app.db.prepare("SELECT text FROM deliveries WHERE agent_id = ? AND chat_id = ? ORDER BY created_at").all(designer.id, chatId) as { text: string }[]).map((d) => d.text);
    const say = async (chatId: string, body: string) => {
      const r = await owner.post(`/api/chats/${chatId}/messages`, { body });
      assert.equal(r.status, 200, body);
      return r.json.message;
    };

    // the chat the bug was seen in: two people and the agent
    const group = (await owner.post("/api/chats", { name: "Study review", users: [add.json.user.id], agents: [designer.id] })).json.chat;
    await say(group.id, `@${b} nice job!`);
    await say(group.id, "no mention at all");
    const both = await say(group.id, `@${b} and @designer, take a look`);
    await agentReply(owner, group.id, designer.id, both.ts);
    const mentioned = await say(group.id, "@designer what's next?");
    await agentReply(owner, group.id, designer.id, mentioned.ts);
    assert.deepEqual(deliveries(group.id), [`@${b} and @designer, take a look`, "@designer what's next?"], "only the messages that mention the agent");

    // a direct chat: no mention is for the agent; a person-only mention still isn't
    const dm = (await owner.post("/api/chats", { dmAgent: designer.id })).json.chat;
    await say(dm.id, `@${b} nice job!`);
    const none = await say(dm.id, "no mention at all");
    await agentReply(owner, dm.id, designer.id, none.ts);
    const noon = await say(dm.id, "lunch at @noon?");
    await agentReply(owner, dm.id, designer.id, noon.ts);
    assert.deepEqual(deliveries(dm.id), ["no mention at all", "lunch at @noon?"], "a handle no one has isn't a mention");
  } finally {
    await h.close();
  }
});
