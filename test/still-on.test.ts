// SPDX-License-Identifier: AGPL-3.0-only
// Parts of tests that are otherwise in test/off, for what is on: chains between agents end, a message's files reach
// the agent, a tool call counts for the chat of the running turn, and the Stop button. Who gets a chat's file is in
// agent-files.test.ts ("not in the chat: no such file").
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentReply, mockAgent, setupOwner, startApp, waitFor } from "./helpers.ts";
import { agentDirs } from "../server/src/agents/engines.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";

test("hand-off chains stop at the hop limit, also for an agent that a service drives", async () => {
  const h = await startApp();
  try {
    const c = await setupOwner(h);
    const designer = await mockAgent(c, "designer");
    const reviewer = await mockAgent(c, "reviewer");
    serviceCommand(h.app.db, "service-create", ["example-service"]);
    serviceCommand(h.app.db, "service-drive", ["example-service", "reviewer"]);
    const chat = (await c.post("/api/chats", { name: "Group", agents: [designer.id, reviewer.id] })).json.chat;
    const requests = () => (h.app.db.prepare("SELECT COUNT(*) AS n FROM service_requests WHERE agent_id = ?").get(reviewer.id) as { n: number }).n;
    const notes = async () => (await c.get(`/api/chats/${chat.id}/messages`)).json.messages.filter((x: any) => x.meta?.reason === "hop_limit").length;
    const from = (agentId: string, hop: number) => h.app.svc.deliver({ agentId, chatId: chat.id, fromType: "agent", fromId: designer.id, text: "go on", hop, goalId: "g1" });

    from(reviewer.id, 5);
    assert.equal(requests(), 1, "the service hears of the fifth");
    assert.equal(await notes(), 0);
    assert.equal(from(reviewer.id, 6), null);
    assert.equal(requests(), 1, "and not of the sixth");
    assert.equal(await notes(), 1, "the chat says that it stopped");
    assert.equal(h.app.svc.deliver({ agentId: designer.id, chatId: chat.id, fromType: "agent", fromId: reviewer.id, text: "go on", hop: 6, goalId: "g2" }), null);
    assert.equal(await notes(), 2, "the same for an agent of this server");
  } finally {
    await h.close();
  }
});

test("a message's file is copied into the agent's inbox, never through a link the agent made", async () => {
  const h = await startApp();
  const outside = mkdtempSync(join(tmpdir(), "cc-outside-"));
  try {
    const c = await setupOwner(h);
    const pip = await mockAgent(c, "pip");
    const chat = (await c.post("/api/chats", { dmAgent: pip.id })).json.chat;
    const { home } = agentDirs(h.dir, pip.id);
    writeFileSync(join(outside, "secret.txt"), "secret");
    symlinkSync(outside, join(home, "inbox"));

    const form = new FormData();
    form.append("body", "Check this report");
    form.append("file", new Blob(["# Report\n"]), "report.md");
    const r = await fetch(`${h.url}/api/chats/${chat.id}/files`, { method: "POST", headers: { origin: h.url, cookie: c.cookie }, body: form });
    assert.equal(r.status, 200);
    const { message, files } = (await r.json()) as any;
    assert.match((await agentReply(c, chat.id, pip.id, message.ts)).body, /pip got: Check this report/);

    const copy = join(home, "inbox", chat.id, `${files[0].id}-report.md`);
    assert.ok(existsSync(copy), "the copy is in the agent's home");
    assert.equal(readFileSync(copy, "utf8"), "# Report\n");
    assert.deepEqual(readdirSync(outside), ["secret.txt"], "nothing went through the link");
  } finally {
    rmSync(outside, { recursive: true, force: true });
    await h.close();
  }
});

test("a tool call counts for the chat of the running turn, whatever chat its address was made for", async () => {
  const h = await startApp();
  try {
    const c = await setupOwner(h);
    const pip = await mockAgent(c, "pip");
    const a = (await c.post("/api/chats", { name: "Chat A", agents: [pip.id] })).json.chat;
    const b = (await c.post("/api/chats", { name: "Chat B", agents: [pip.id] })).json.chat;
    const tokenB = h.app.gateway.issueToken(pip.id, b.id, { type: "user", id: (await c.get("/api/me")).json.user.id });
    const remember = async (text: string) => {
      const res = await fetch(`${h.url}/mcp/${tokenB}`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "remember", arguments: { text, scope: "chat" } } }),
      });
      assert.equal(res.status, 200);
      await res.text();
    };
    const has = (chatId: string, text: string) => h.app.svc.memoriesFor(pip.id, chatId).some((m: any) => m.text === text);

    await remember("nothing runs");
    assert.deepEqual([has(a.id, "nothing runs"), has(b.id, "nothing runs")], [false, true]);

    const slow = (await c.post(`/api/chats/${a.id}/messages`, { body: "!slow 1500" })).json.message;
    await waitFor(() => h.app.gateway.resolveContext(pip.id)?.chatId === a.id, "a turn in chat A");
    await remember("a turn runs in A");
    await agentReply(c, a.id, pip.id, slow.ts);
    assert.deepEqual([has(a.id, "a turn runs in A"), has(b.id, "a turn runs in A")], [true, false]);
  } finally {
    await h.close();
  }
});

test("the Stop button ends the work at once, and the chat says so", async () => {
  const h = await startApp();
  try {
    const c = await setupOwner(h);
    const pip = await mockAgent(c, "pip");
    const chat = (await c.post("/api/chats", { dmAgent: pip.id })).json.chat;
    const all = async () => (await c.get(`/api/chats/${chat.id}/messages`)).json.messages as any[];
    const stopped = async () => (await all()).filter((m) => m.kind === "system" && m.meta?.reason === "stopped");
    await c.post(`/api/chats/${chat.id}/messages`, { body: "!slow 20000\n!say finished" });
    await waitFor(() => h.app.runtime.statusOf(pip.id).state === "working" && (h.app.runtime.worker(pip.id) as any).activeSession, "the agent to work");
    assert.equal((await c.post(`/api/agents/${pip.id}/cancel`)).status, 200);
    await waitFor(async () => (await stopped()).length === 1, "the line about the stop");
    assert.match((await stopped())[0].body, /Pip was stopped and did not finish\./i);
    assert.ok(!(await all()).some((m) => m.body === "finished"));
  } finally {
    await h.close();
  }
});
