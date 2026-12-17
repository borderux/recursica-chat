// SPDX-License-Identifier: AGPL-3.0-only
// A webhook's secret is write-only: once saved, no live event and no answer carries it, to a member of
// the webhook's chat or to the admin who made it. Anyone who holds it can send the webhook as if they
// were the service it belongs to.
import { test } from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { hmac } from "../server/src/crypto.ts";
import { startApp, setupOwner, mockAgent, agentReply, Client, waitFor } from "./helpers.ts";

const SECRETS = ["example-hook-secret-1", "example-hook-secret-2"];

test("a webhook's secret never reaches a person: not in live events while it's made, changed, used and removed, and not in any answer", async () => {
  const h = await startApp();
  const sockets: WebSocket[] = [];
  try {
    const owner = await setupOwner(h);
    const member = (await owner.post("/api/users", { email: "person-a@example.com", name: "person-a", password: "example-password-1", role: "member" })).json.user;
    const person = new Client(h.url);
    assert.equal((await person.post("/api/login", { email: "person-a@example.com", password: "example-password-1" })).status, 200);
    const agent = await mockAgent(owner, "designer");
    const chat = (await owner.post("/api/chats", { name: "Deploys", users: [member.id], agents: [agent.id] })).json.chat;
    assert.equal((await person.get(`/api/chats/${chat.id}/messages`)).status, 200, "the member is in the chat");

    const live = { admin: [] as string[], member: [] as string[] };
    for (const [who, c] of [["admin", owner], ["member", person]] as const) {
      const ws = new WebSocket(h.url.replace("http", "ws") + "/ws", { headers: { cookie: c.cookie, origin: h.url } });
      sockets.push(ws);
      ws.on("message", (d) => live[who].push(String(d)));
      await new Promise<void>((ok, no) => (ws.once("open", () => ok()), ws.once("error", no)));
    }

    const answers: unknown[] = [];
    const made = await owner.post("/api/triggers", { kind: "webhook", name: "deploys", chatId: chat.id, agentId: agent.id, prompt: "A deploy: {{text}}", secret: SECRETS[0] });
    assert.equal(made.status, 200);
    const id = made.json.trigger.id;
    assert.equal(made.json.trigger.hasSecret, true);
    answers.push(made.json, (await owner.patch(`/api/triggers/${id}`, { name: "deploys 2" })).json, (await owner.patch(`/api/triggers/${id}`, { secret: SECRETS[1] })).json);
    const body = JSON.stringify({ text: "released" });
    const before = Date.now() - 1;
    const sent = await fetch(`${h.url}/hooks/${id}`, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=" + hmac(SECRETS[1], body) }, body });
    assert.ok(sent.ok, "the new secret signs a call");
    await waitFor(() => [live.admin, live.member].every((e) => e.some((s) => s.includes("A deploy: released"))), "the webhook's message reaches both people live");
    await agentReply(owner, chat.id, agent.id, before);
    for (const c of [owner, person]) for (const p of ["/api/triggers", "/api/state", `/api/chats/${chat.id}/messages`]) answers.push((await c.get(p)).json);
    answers.push((await owner.get(`/api/triggers/${id}/runs`)).json, (await owner.del(`/api/triggers/${id}`)).json);
    await waitFor(() => h.app.runtime.statusOf(agent.id).state !== "working", "the agent is done");

    for (const s of SECRETS) {
      const carry = (events: string[]) => events.filter((x) => x.includes(s)).map((x) => JSON.parse(x).type);
      assert.ok(!JSON.stringify(answers).includes(s), "no answer carries the secret");
      assert.deepEqual({ admin: carry(live.admin), member: carry(live.member) }, { admin: [], member: [] }, "no live event carries the secret");
    }
  } finally {
    for (const ws of sockets) ws.terminate();
    await h.close();
  }
});
