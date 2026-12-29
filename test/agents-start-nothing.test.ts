// SPDX-License-Identifier: AGPL-3.0-only
// An agent may start or stop another one, for work a person asked for. This server can't see that request behind
// an agent's message, so it wakes nobody by itself (off.ts, AGENTS_START_AGENTS). The service that drives an agent
// hears of the message and decides, for "stop" as well. And a message without an @ never goes to an agent only
// because it happens to be ready.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, agentReply } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";

const deliveriesTo = (h: any, agentId: string) => (h.app.db.prepare("SELECT from_type, text FROM deliveries WHERE agent_id = ? ORDER BY created_at").all(agentId) as any[]).map((d) => ({ ...d }));

test("an agent's @mention of another agent wakes nobody", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const designer = await mockAgent(owner, "designer");
    const reviewer = await mockAgent(owner, "reviewer");
    const chat = (await owner.post("/api/chats", { name: "Group", agents: [designer.id, reviewer.id] })).json.chat;
    for (const body of ["@reviewer please start on this", "@all stop", "@reviewer stop"]) h.app.svc.post({ chatId: chat.id, authorType: "agent", authorId: designer.id, body });
    assert.deepEqual(deliveriesTo(h, reviewer.id), []);
    // the message itself is there for people to read
    const msgs = (await owner.get(`/api/chats/${chat.id}/messages`)).json.messages;
    assert.ok(msgs.some((m: any) => m.body === "@reviewer please start on this"));
    assert.equal(h.app.svc.deliver({ agentId: reviewer.id, chatId: chat.id, fromType: "agent", fromId: designer.id, text: "go", hop: 1, goalId: "" } as any), null);
  } finally {
    await h.close();
  }
});

test("an agent that a service drives: the service hears of another agent's request and of its stop, and decides; the agent isn't woken", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const designer = await mockAgent(owner, "designer");
    const reviewer = await mockAgent(owner, "reviewer");
    serviceCommand(h.app.db, "service-create", ["example-service"]);
    serviceCommand(h.app.db, "service-drive", ["example-service", "reviewer"]);
    const chat = (await owner.post("/api/chats", { name: "Group", agents: [designer.id, reviewer.id] })).json.chat;
    for (const body of ["@reviewer please review", "@reviewer stop"]) {
      const m = h.app.svc.post({ chatId: chat.id, authorType: "agent", authorId: designer.id, body });
      assert.deepEqual(deliveriesTo(h, reviewer.id), []);
      const req = h.app.db.prepare("SELECT from_type, from_id, text FROM service_requests WHERE agent_id = ? AND text = ?").all(reviewer.id, body) as any[];
      assert.deepEqual(req.map((r) => ({ ...r })), [{ from_type: "agent", from_id: designer.id, text: body }], "the service is told that an agent wrote it");
      assert.ok(m, "the message is in the chat");
    }
  } finally {
    await h.close();
  }
});

test("a message without an @ goes to the agent that spoke last, or to nobody", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const designer = await mockAgent(owner, "designer");
    const reviewer = await mockAgent(owner, "reviewer");
    const chat = (await owner.post("/api/chats", { name: "Group", agents: [designer.id, reviewer.id] })).json.chat;
    await owner.post(`/api/chats/${chat.id}/messages`, { body: "Good morning" });
    assert.deepEqual(deliveriesTo(h, designer.id), []);
    assert.deepEqual(deliveriesTo(h, reviewer.id), []);

    const t = Date.now() - 1;
    await owner.post(`/api/chats/${chat.id}/messages`, { body: "@reviewer hello" });
    await agentReply(owner, chat.id, reviewer.id, t);
    await owner.post(`/api/chats/${chat.id}/messages`, { body: "And one more thing" });
    assert.deepEqual(deliveriesTo(h, designer.id), []);
    assert.equal(deliveriesTo(h, reviewer.id).length, 2);
  } finally {
    await h.close();
  }
});

test("an agent that can't start: no other agent answers instead", async () => {
  const h = await startApp({ engineLaunchOverride: (_id, ctx) => (ctx.handle === "designer" ? ({ command: "/nonexistent/agent", args: [], env: {}, cwd: ctx.work } as any) : undefined) });
  try {
    const owner = await setupOwner(h);
    const designer = await mockAgent(owner, "designer");
    const reviewer = await mockAgent(owner, "reviewer");
    const chat = (await owner.post("/api/chats", { name: "Group", agents: [designer.id, reviewer.id] })).json.chat;
    const t = Date.now() - 1;
    await owner.post(`/api/chats/${chat.id}/messages`, { body: "@designer hello" });
    await assert.rejects(agentReply(owner, chat.id, designer.id, t), /turn failed/);
    assert.deepEqual(deliveriesTo(h, reviewer.id), []);
  } finally {
    await h.close();
  }
});
