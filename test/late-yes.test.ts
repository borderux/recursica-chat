// SPDX-License-Identifier: AGPL-3.0-only
// An approval card ends with the work that asked (server/src/off.ts, LATE_YES): the agent waits for the
// answer, a stop or a turn that ran out of time closes the card, and a yes after that runs nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { startApp, setupOwner, mockAgent, agentReply, waitFor, type Client, type Harness } from "./helpers.ts";
import { REPO_ROOT } from "../server/src/agents/engines.ts";

/** A chat with an agent whose one tool from an MCP server asks first, and the card of its first call. */
async function asked(h: Harness, c: Client) {
  const pip = await mockAgent(c, "pip");
  const chat = (await c.post("/api/chats", { dmAgent: pip.id })).json.chat;
  const r = await c.post("/api/mcp", { name: "notes", transport: "stdio", command: process.execPath, args: [join(REPO_ROOT, "tools", "test-mcp-server.ts")], secrets: { PREVIEW_TOOLS: "1" } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  await c.put(`/api/mcp/${r.json.server.id}/grants`, { grants: [{ type: "chat", id: chat.id }] });
  await c.put(`/api/mcp/${r.json.server.id}/policies`, { policies: { notes__write_note: "ask" } });
  const m = (await c.post(`/api/chats/${chat.id}/messages`, { body: '!tool notes__write_note {"title":"Weekly plan","lines":["Shop"]}' })).json.message;
  const ap = await waitFor(async () => (await c.get("/api/approvals?state=pending")).json.approvals[0], "the card");
  return { pip, chat, m, ap };
}
const ran = (h: Harness) => (h.app.db.prepare("SELECT COUNT(*) AS n FROM tool_calls WHERE tool = 'notes__write_note' AND status = 'ok'").get() as any).n;
const stateOf = (h: Harness, id: string) => h.app.svc.approval(id).state;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("the agent waits for the answer and does not go on; a yes runs the call that the card showed, once", async () => {
  const h = await startApp({ approvalPatienceMs: 50 }); // upstream's wait before it goes on: no use here
  try {
    const c = await setupOwner(h);
    const { pip, chat, m, ap } = await asked(h, c);
    await pause(400);
    const said = (await c.get(`/api/chats/${chat.id}/messages`)).json.messages.filter((x: any) => x.authorId === pip.id && x.kind === "text" && x.ts > m.ts);
    assert.deepEqual(said, [], "it said nothing while the card waits");
    assert.equal(ran(h), 0);
    await c.post(`/api/approvals/${ap.id}/decide`, { decision: "allow_once" });
    assert.match((await agentReply(c, chat.id, pip.id, m.ts)).body, /wrote Weekly plan/);
    assert.equal(ran(h), 1);
    assert.equal((await c.post(`/api/approvals/${ap.id}/decide`, { decision: "allow_once" })).status, 409);
    assert.equal(ran(h), 1);
  } finally {
    await h.close();
  }
});

for (const how of ["cancel", "pause"])
test(`${how}: the card closes, also long after it was asked, and a yes after it runs nothing`, async () => {
  const h = await startApp({ approvalPatienceMs: 50 });
  try {
    const c = await setupOwner(h);
    const { pip, ap } = await asked(h, c);
    await pause(400);
    assert.equal((await c.post(`/api/agents/${pip.id}/${how}`)).status, 200);
    assert.equal(stateOf(h, ap.id), "cancelled");
    assert.equal((await c.post(`/api/approvals/${ap.id}/decide`, { decision: "allow_once" })).status, 409);
    await pause(200);
    assert.equal(ran(h), 0);
  } finally {
    await h.close();
  }
});

test("a turn that ran out of time closes its card too", async () => {
  const h = await startApp({ turnTimeoutMs: 1500 });
  try {
    const c = await setupOwner(h);
    const { ap } = await asked(h, c);
    await waitFor(() => stateOf(h, ap.id) === "cancelled", "the card to close");
    assert.equal((await c.post(`/api/approvals/${ap.id}/decide`, { decision: "allow_once" })).status, 409);
    assert.equal(ran(h), 0);
  } finally {
    await h.close();
  }
});
