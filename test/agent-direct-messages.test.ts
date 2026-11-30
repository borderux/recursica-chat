// SPDX-License-Identifier: AGPL-3.0-only
// CIRCLECHAT_AGENT_DIRECT_MESSAGES (server/src/agentdms.ts): off, people talk to an agent in a channel.
// A new direct message is refused, an existing one stays readable and is closed to people's new
// messages and files, the agent's own posts are still taken, it may be archived, and a seed that asks
// for direct messages gets channels. Unset or on, nothing changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp, setupOwner, mockAgent, agentReply, Client, type Harness } from "./helpers.ts";
import { agentDirectMessages, DM_CLOSED, NEW_DM_OFF, personMayWrite } from "../server/src/agentdms.ts";
import { applySeedFile } from "../server/src/hosting.ts";
import { hashPassword } from "../server/src/crypto.ts";

/** Runs with direct messages to agents off, and puts the setting back after. */
async function withOff<T>(f: () => Promise<T>): Promise<T> {
  const before = process.env.CIRCLECHAT_AGENT_DIRECT_MESSAGES;
  process.env.CIRCLECHAT_AGENT_DIRECT_MESSAGES = "off";
  try {
    return await f();
  } finally {
    if (before === undefined) delete process.env.CIRCLECHAT_AGENT_DIRECT_MESSAGES;
    else process.env.CIRCLECHAT_AGENT_DIRECT_MESSAGES = before;
  }
}

const upload = async (h: Harness, c: Client, chatId: string, body: string) => {
  const form = new FormData();
  form.append("body", body);
  form.append("file", new Blob([new Uint8Array(Buffer.from("a note"))]), "note.txt");
  const r = await fetch(`${h.url}/api/chats/${chatId}/files`, { method: "POST", headers: { origin: h.url, cookie: c.cookie }, body: form });
  return { status: r.status, json: await r.json().catch(() => ({})) };
};

test("the setting: unset or on keeps direct messages, off turns them off, anything else fails closed", () => {
  assert.equal(agentDirectMessages({}), true);
  assert.equal(agentDirectMessages({ CIRCLECHAT_AGENT_DIRECT_MESSAGES: "on" }), true);
  assert.equal(agentDirectMessages({ CIRCLECHAT_AGENT_DIRECT_MESSAGES: " OFF " }), false);
  for (const v of ["no", "false", "0", "of"]) assert.throws(() => agentDirectMessages({ CIRCLECHAT_AGENT_DIRECT_MESSAGES: v }), /isn't supported/, v);
  assert.equal(personMayWrite({ kind: "dm" }, {}), true);
  assert.equal(personMayWrite({ kind: "dm" }, { CIRCLECHAT_AGENT_DIRECT_MESSAGES: "off" }), false);
  assert.equal(personMayWrite({ kind: "group" }, { CIRCLECHAT_AGENT_DIRECT_MESSAGES: "off" }), true);
});

test("unset: direct messages to agents work as before, and one can't be archived", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const designer = await mockAgent(owner, "designer");
    assert.equal((await owner.get("/api/state")).json.agentDirectMessages, true);
    const dm = (await owner.post("/api/chats", { dmAgent: designer.id })).json.chat;
    assert.equal(dm.kind, "dm");
    const sent = await owner.post(`/api/chats/${dm.id}/messages`, { body: "hello" });
    assert.equal(sent.status, 200);
    await agentReply(owner, dm.id, designer.id, sent.json.message.ts - 1);
    assert.equal((await owner.post(`/api/chats/${dm.id}/archive`, {})).status, 409);
  } finally {
    await h.close();
  }
});

test("off: a new direct message is refused; an existing one stays readable, closed to people's messages and files, open to the agent's posts, and may be archived", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const designer = await mockAgent(owner, "designer");
    // made while direct messages were on
    const dm = (await owner.post("/api/chats", { dmAgent: designer.id })).json.chat;
    const earlier = await owner.post(`/api/chats/${dm.id}/messages`, { body: "an earlier message" });
    assert.equal(earlier.status, 200);
    await agentReply(owner, dm.id, designer.id, earlier.json.message.ts - 1);
    await withOff(async () => {
      assert.equal((await owner.get("/api/state")).json.agentDirectMessages, false);
      const refused = await owner.post("/api/chats", { dmAgent: designer.id });
      assert.equal(refused.status, 403);
      assert.equal(refused.json.error, NEW_DM_OFF);
      // readable, as history
      const read = await owner.get(`/api/chats/${dm.id}/messages`);
      assert.equal(read.status, 200);
      assert.ok((read.json.messages as any[]).some((m) => m.body === "an earlier message"));
      // closed to a person's message and file
      const msg = await owner.post(`/api/chats/${dm.id}/messages`, { body: "one more" });
      assert.deepEqual([msg.status, msg.json.error], [403, DM_CLOSED]);
      const file = await upload(h, owner, dm.id, "with a file");
      assert.deepEqual([file.status, file.json.error], [403, DM_CLOSED]);
      // the agent's own post is still taken: work that started there finishes there
      h.app.svc.post({ chatId: dm.id, authorType: "agent", authorId: designer.id, body: "the rest of an answer" });
      assert.ok(((await owner.get(`/api/chats/${dm.id}/messages`)).json.messages as any[]).some((m) => m.body === "the rest of an answer"));
      // and it may be archived now, since it no longer opens again by itself
      assert.equal((await owner.post(`/api/chats/${dm.id}/archive`, {})).status, 200);
    });
  } finally {
    await h.close();
  }
});

test("off: a channel with one agent is the way to talk to it: the agent answers a person with no @, and people and agents can join later", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const designer = await mockAgent(owner, "designer");
    const writer = await mockAgent(owner, "writer");
    await withOff(async () => {
      const channel = (await owner.post("/api/chats", { name: "Designer", agents: [designer.id] })).json.chat;
      assert.equal(channel.kind, "group");
      assert.deepEqual(
        (channel.members as any[]).map((m) => m.type).sort(),
        ["agent", "user"],
        "the person who started it and the agent",
      );
      const sent = await owner.post(`/api/chats/${channel.id}/messages`, { body: "hello there" });
      assert.equal(sent.status, 200);
      await agentReply(owner, channel.id, designer.id, sent.json.message.ts - 1);
      // another agent joins later, as in any channel
      assert.equal((await owner.post(`/api/chats/${channel.id}/members`, { type: "agent", id: writer.id })).status, 200);
      assert.ok((((await owner.get(`/api/chats/${channel.id}`)).json.agents as any[]).map((a) => a.id)).includes(writer.id));
    });
  } finally {
    await h.close();
  }
});

test("off: a seed that asks for direct messages gets a channel with each agent instead", async () => {
  const h = await startApp();
  const dir = mkdtempSync(join(tmpdir(), "cc-seed-"));
  try {
    const seedPath = join(dir, "seed.json");
    writeFileSync(
      seedPath,
      JSON.stringify({
        workspace: "Acme",
        owner: { email: "owner@example.com", name: "Ola", passwordHash: hashPassword("a long secret pw") },
        agents: [{ name: "Designer", engine: "mock" }, { name: "Writer", engine: "mock" }],
        chat: "dm",
      }),
    );
    await withOff(async () => assert.equal(applySeedFile(h.app, seedPath), "applied"));
    const chats = h.app.db.prepare("SELECT kind, name FROM chats ORDER BY name").all() as any[];
    assert.deepEqual(
      chats.map((c) => [c.kind, c.name]),
      [
        ["group", "Designer"],
        ["group", "Writer"],
      ],
    );
  } finally {
    await h.close();
  }
});
