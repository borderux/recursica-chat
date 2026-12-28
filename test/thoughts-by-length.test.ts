// SPDX-License-Identifier: AGPL-3.0-only
// An agent's thinking is kept by its length alone (server/src/agents/thoughts.ts): its text reaches
// neither the session log, nor GET /api/agents/:id/activity, nor the websocket. The rest stays as it was.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { thoughtLine, withoutThought } from "../server/src/agents/thoughts.ts";
import { startApp, setupOwner, mockAgent, agentReply } from "./helpers.ts";

test("a thought's line says how long it was, and an old entry loses its text", () => {
  assert.equal(thoughtLine(1), "Thinking, 1 character");
  assert.equal(thoughtLine(12_345), "Thinking, 12,345 characters");
  const old = { ts: 5, kind: "thought" as const, text: "the example person may be tired", chatId: "c_1" };
  assert.deepEqual(withoutThought(old), { ...old, text: "Thinking, 31 characters" });
  assert.deepEqual(withoutThought(withoutThought(old)), withoutThought(old), "a length stays a length");
  const said = { ts: 5, kind: "message" as const, text: "hello" };
  assert.equal(withoutThought(said), said);
});

test("a thought in pieces is one line with its length, in memory, on disk and live, and its text is nowhere", async () => {
  const h = await startApp();
  try {
    const c = await setupOwner(h);
    const agent = await mockAgent(c, "designer");
    const chat = (await c.post("/api/chats", { dmAgent: agent.id })).json.chat;
    const sent = await c.post(`/api/chats/${chat.id}/messages`, { body: "hello" });
    await agentReply(c, chat.id, agent.id, sent.json.message.ts);

    const worker = h.app.runtime.worker(agent.id) as any;
    const live: any[] = [];
    const off = h.app.bus.onEvent((e: any) => e.type === "agent_activity" && live.push(e));
    const update = (sessionUpdate: string, text: string) => worker.onUpdate("s_1", { sessionUpdate, content: { type: "text", text } });
    worker.sessionChats.set("s_1", chat.id);
    const before = live.length;
    update("agent_thought_chunk", "PRIVATE one ");
    update("agent_thought_chunk", "x".repeat(5000));
    update("agent_message_chunk", "the answer");
    update("agent_thought_chunk", "PRIVATE two");
    worker.note("a line that ends it", chat.id);
    off();

    const wanted = [
      ["thought", "Thinking, 5,012 characters"],
      ["message", "the answer"],
      ["thought", "Thinking, 11 characters"],
      ["lifecycle", "a line that ends it"],
    ];
    const lines = (es: any[]) => es.map((e) => [e.kind, e.text]);
    assert.deepEqual(lines(live.slice(before).map((e) => e.entry)), wanted, "live");
    assert.ok(live.slice(before).every((e) => e.chatId === chat.id), "each goes to its chat's people alone");
    assert.deepEqual(lines((await c.get(`/api/agents/${agent.id}/activity`)).json.activity.slice(-4)), wanted, "the page");
    const disk = readFileSync(worker.logPath, "utf8");
    assert.deepEqual(lines(disk.trim().split("\n").slice(-4).map((l) => JSON.parse(l))), wanted, "the session log");
    assert.ok(!disk.includes("PRIVATE"));

    // a session log from before: its text stays on disk until someone deletes it, and leaves the server no more
    writeFileSync(worker.logPath, `${JSON.stringify({ ts: 1, kind: "thought", text: "PRIVATE old", chatId: chat.id })}\n`);
    worker.activity.length = 0;
    assert.deepEqual(lines((await c.get(`/api/agents/${agent.id}/activity`)).json.activity), [["thought", "Thinking, 11 characters"]]);
  } finally {
    await h.close();
  }
});
