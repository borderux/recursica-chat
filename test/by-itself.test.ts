// SPDX-License-Identifier: AGPL-3.0-only
// What the server doesn't do by itself (server/src/off.ts): start an old message again after a pause or a
// failed start (that one is in first-boot.test.ts), delete uploads, or let an agent keep silent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, agentReply, waitFor } from "./helpers.ts";
import { AGENT_PORT_BY_ITSELF, ANSWER_LATER, DELETE_OLD_UPLOADS, MAY_STAY_OUT } from "../server/src/off.ts";

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("they are off", () => {
  assert.deepEqual([AGENT_PORT_BY_ITSELF, ANSWER_LATER, DELETE_OLD_UPLOADS, MAY_STAY_OUT], [false, false, false, false]);
});

for (const how of ["pause", "restart"])
  test(`${how}: the message the agent worked on has ended, the chat says so, and it doesn't start again`, async () => {
    const h = await startApp();
    try {
      const c = await setupOwner(h);
      const pip = await mockAgent(c, "pip");
      const chat = (await c.post("/api/chats", { dmAgent: pip.id })).json.chat;
      const m = (await c.post(`/api/chats/${chat.id}/messages`, { body: "!slow" })).json.message;
      await waitFor(() => h.app.runtime.statusOf(pip.id).state === "working", "it works");
      assert.equal((await c.post(`/api/agents/${pip.id}/${how}`)).status, 200);
      const rows = () => h.app.db.prepare("SELECT state FROM deliveries WHERE agent_id = ?").all(pip.id).map((r: any) => r.state);
      assert.deepEqual(rows(), ["failed"]);
      await c.post(`/api/agents/${pip.id}/wake`);
      await pause(1_000);
      const later = (await c.get(`/api/chats/${chat.id}/messages`)).json.messages.filter((x: any) => x.ts > m.ts);
      assert.equal(later.filter((x: any) => x.meta?.reason === "stopped").length, 1, "one line says that it was stopped");
      assert.ok(!later.some((x: any) => x.authorId === pip.id), "no answer to the old message");
      assert.deepEqual(rows(), ["failed"]);
      const again = (await c.post(`/api/chats/${chat.id}/messages`, { body: "hello" })).json.message;
      assert.match((await agentReply(c, chat.id, pip.id, again.ts)).body, /hello/);
    } finally {
      await h.close();
    }
  });

test("no clock runs that deletes uploads, however old", async () => {
  const h = await startApp();
  try {
    const c = await setupOwner(h);
    const pip = await mockAgent(c, "pip");
    const chat = (await c.post("/api/chats", { dmAgent: pip.id })).json.chat;
    h.app.svc.insertFile({ id: "f_old", chatId: chat.id, uploaderType: "user", uploaderId: "u", name: "old.txt", mime: "text/plain", size: 1, sha256: "0", createdAt: 1 });
    await pause(100);
    assert.ok(h.app.svc.file("f_old"), "still there");
    assert.equal((h.app as any).orphanTimer, undefined);
  } finally {
    await h.close();
  }
});

test("a message in a group that names nobody gets its answer, whatever the agent says", async () => {
  const h = await startApp();
  try {
    const c = await setupOwner(h);
    const pip = await mockAgent(c, "pip");
    const chat = (await c.post("/api/chats", { name: "Plans", agents: [pip.id] })).json.chat;
    h.app.db.prepare("INSERT INTO users(id, email, name, pass_hash, role, created_at) VALUES('u_sam', 'person-s@example.com', 'Sam', 'x', 'member', 1)").run();
    h.app.svc.addMember(chat.id, "user", "u_sam");
    const first = (await c.post(`/api/chats/${chat.id}/messages`, { body: "@pip hello" })).json.message;
    await agentReply(c, chat.id, pip.id, first.ts);
    const m = (await c.post(`/api/chats/${chat.id}/messages`, { body: "say NOTHING_TO_REPORT" })).json.message;
    assert.match((await agentReply(c, chat.id, pip.id, m.ts)).body, /NOTHING_TO_REPORT/);
  } finally {
    await h.close();
  }
});
