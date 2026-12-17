// SPDX-License-Identifier: AGPL-3.0-only
// After an engine crash, the agent's worker waits a moment, then restarts the engine if work is
// waiting (runtime.ts onClosed). Stopping the worker clears that wait: a server shut down right after
// a crash never reads its closed database a second later.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, waitFor } from "./helpers.ts";

test("a server shut down right after an engine crash: the restart's wait is cleared, and nothing reads the closed database", async () => {
  const late: Error[] = [];
  const caught = (e: Error) => late.push(e);
  process.on("uncaughtException", caught);
  try {
    const h = await startApp();
    const c = await setupOwner(h);
    const agent = await mockAgent(c, "designer");
    const chat = (await c.post("/api/chats", { dmAgent: agent.id })).json.chat;
    const sent = (await c.post(`/api/chats/${chat.id}/messages`, { body: "!crash" })).json.message;
    await waitFor(async () => (await c.get(`/api/chats/${chat.id}/messages`)).json.messages.some((x: any) => x.kind === "error" && x.ts > sent.ts && /Nothing was retried/.test(x.body)), "the crash notice");
    // the engine's own close may come a moment after the notice
    await waitFor(async () => (await c.get(`/api/agents/${agent.id}`)).json.agent.status.state === "crashed", "the crashed state");
    await h.close();
    // longer than the first restart's wait of one second
    await new Promise((r) => setTimeout(r, 1500));
    assert.deepEqual(late.map((e) => e.message), [], "nothing ran against the closed database");
  } finally {
    process.off("uncaughtException", caught);
  }
});
