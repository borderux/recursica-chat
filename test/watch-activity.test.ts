// SPDX-License-Identifier: AGPL-3.0-only
// Watch for every agent in any chat: GET /api/agents/:id/activity gives each person an agent's recent
// entries from the chats they can see, and only those, whatever their role, while the agent runs as
// after a restart. Each entry names its chat, so Watch opened from a chat can show that chat's turns.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, agentReply, Client } from "./helpers.ts";

const PASSWORD = "example-password-1";

test("an agent's activity, as each person may see it: only the chats they're in, each entry with its chat, for two agents in one group", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    for (const [email, role] of [
      ["person-a@example.com", "member"],
      ["person-b@example.com", "member"],
      ["person-c@example.com", "builder"],
    ])
      assert.equal((await owner.post("/api/users", { email, name: email.split("@")[0], password: PASSWORD, role })).status, 200);
    const signIn = async (email: string) => {
      const c = new Client(h.url);
      assert.equal((await c.post("/api/login", { email, password: PASSWORD })).status, 200);
      return c;
    };
    const a = await signIn("person-a@example.com");
    const b = await signIn("person-b@example.com");
    const builder = await signIn("person-c@example.com");
    const designer = await mockAgent(owner, "designer");
    const writer = await mockAgent(owner, "writer");
    const users = (await owner.get("/api/users")).json.users as any[];
    const idOf = (email: string) => users.find((u) => u.email === email).id;
    // a group of two agents, with person-a and the builder; another chat with the designer and person-b
    const group = (await a.post("/api/chats", { name: "Group", users: [idOf("person-c@example.com")], agents: [designer.id, writer.id] })).json.chat;
    const other = (await b.post("/api/chats", { name: "Elsewhere", agents: [designer.id] })).json.chat;
    const ask = async (c: Client, chatId: string, body: string, agentId: string) => {
      const sent = await c.post(`/api/chats/${chatId}/messages`, { body });
      assert.equal(sent.status, 200);
      await agentReply(c, chatId, agentId, sent.json.message.ts - 1);
    };
    await ask(a, group.id, "@designer hello from the group", designer.id);
    await ask(a, group.id, "@writer hello too", writer.id);
    await ask(b, other.id, "hello from elsewhere", designer.id);

    const chatsOf = async (c: Client, agentId: string) => {
      const r = await c.get(`/api/agents/${agentId}/activity?limit=400`);
      assert.equal(r.status, 200);
      return new Set((r.json.activity as any[]).map((e) => e.chatId));
    };
    // a member of the group: the designer's turns there, and none from the chat they aren't in
    assert.deepEqual([...(await chatsOf(a, designer.id))], [group.id], "person-a: the group only");
    assert.deepEqual([...(await chatsOf(a, writer.id))], [group.id], "the second agent in the group too");
    // a builder in the group: the same, never another chat's entries
    assert.ok(!(await chatsOf(builder, designer.id)).has(other.id), "the builder: not the chat they aren't in");
    assert.ok((await chatsOf(builder, designer.id)).has(group.id));
    // the other chat's member: only theirs
    assert.deepEqual([...(await chatsOf(b, designer.id))], [other.id], "person-b: the other chat only");
  } finally {
    await h.close();
  }
});
