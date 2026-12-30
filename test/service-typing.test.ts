// SPDX-License-Identifier: AGPL-3.0-only
// The "…" for an agent a service drives (server/src/servicetyping.ts): the service turns its agent's
// typing bubble on and off in a chat, with the bus's `typing` event that the runtime sends around its
// own turns, and the server turns it off by itself when the service stops renewing it. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { startApp, setupOwner, mockAgent, Client, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { registerServiceTyping } from "../server/src/servicetyping.ts";
import { eventFor } from "../server/src/eventfilter.ts";

const svcCall = (h: Harness, t: string) => async (method: string, path: string, body?: unknown) => {
  const r = await fetch(h.url + path, {
    method,
    headers: { authorization: `Bearer ${t}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await r.text();
  let json: any = text;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: r.status, json };
};

/** A person in a chat with an agent a service drives and one it doesn't; a driven agent outside it; a chat the service can't see. */
async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const r = await owner.post("/api/users", { email: "person-a@example.com", name: "Person A", password: "example-password-1", role: "member" });
  assert.equal(r.status, 200);
  const a = new Client(h.url);
  assert.equal((await a.post("/api/login", { email: "person-a@example.com", password: "example-password-1" })).status, 200);
  const designer = await mockAgent(owner, "designer");
  const writer = await mockAgent(owner, "writer");
  await mockAgent(owner, "away");
  const db = h.app.db;
  serviceCommand(db, "service-create", ["example-service"]);
  serviceCommand(db, "service-drive", ["example-service", "designer"]);
  serviceCommand(db, "service-drive", ["example-service", "away"]);
  const service = svcCall(h, serviceCommand(db, "service-token", ["example-service"]).stdout ?? "");
  const chat = (await a.post("/api/chats", { name: "acme launch", agents: [designer.id, writer.id] })).json.chat;
  const elsewhere = (await owner.post("/api/chats", { name: "Elsewhere", agents: [writer.id] })).json.chat;
  return { service, chat, elsewhere, designer };
}

test("a service turns its agent's … on and off in a chat: one typing event each way, as a turn sends", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const events: any[] = [];
    const listen = (e: any) => e.type === "typing" && events.push(e);
    h.app.bus.on("event", listen);
    const path = `/api/service/chats/${s.chat.id}/typing`;
    assert.deepEqual(await s.service("POST", path, { agent: "designer", on: false }), { status: 200, json: { on: false } });
    assert.deepEqual(events, [], "off while it isn't on sends nothing");
    assert.deepEqual(await s.service("POST", path, { agent: "@designer", on: true }), { status: 200, json: { on: true } });
    assert.deepEqual(await s.service("POST", path, { agent: "designer", on: true }), { status: 200, json: { on: true } });
    assert.deepEqual(events, [{ type: "typing", chatId: s.chat.id, agentId: s.designer.id, on: true }], "a renewal sends nothing new");
    assert.deepEqual(await s.service("POST", path, { agent: "designer", on: false }), { status: 200, json: { on: false } });
    assert.deepEqual(events.at(-1), { type: "typing", chatId: s.chat.id, agentId: s.designer.id, on: false });
    assert.equal(events.length, 2);
    // a question ends it: a person goes next. One nobody has to answer doesn't
    const plan = await s.service("POST", `/api/service/chats/${s.chat.id}/plans`, { agent: "designer", title: "The plan", steps: ["Layout"] });
    const choices = [{ value: "approve", label: "Go ahead" }, { value: "change", label: "Ask for a change", note: true }];
    const ask = (more: object) => s.service("POST", `/api/service/tasks/${plan.json.tasks[0].id}/comments`, { body: "Is it right?", choices, ...more });
    await s.service("POST", path, { agent: "designer", on: true });
    await ask({ optional: true });
    assert.equal((events as any[]).at(-1).on, true);
    await ask({});
    assert.equal((events as any[]).at(-1).on, false);
    h.app.bus.off("event", listen);
    // a person who sees the chat gets it; one who doesn't, nothing (eventfilter.ts, as for a turn's)
    assert.ok(eventFor(events[0], { userId: "u", isAdmin: false, seesChat: (id) => id === s.chat.id }));
    assert.equal(eventFor(events[0], { userId: "u", isAdmin: true, seesChat: () => false }), null);
    assert.equal((await s.service("GET", "/api/service/features")).json.typing, true);
  } finally {
    await h.close();
  }
});

test("the route is refused, with nothing sent, for a chat the service can't see, an agent it doesn't drive or one not in the chat, and a bad body", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const events: any[] = [];
    const listen = (e: any) => e.type === "typing" && events.push(e);
    h.app.bus.on("event", listen);
    const path = `/api/service/chats/${s.chat.id}/typing`;
    assert.equal((await s.service("POST", `/api/service/chats/${s.elsewhere.id}/typing`, { agent: "designer", on: true })).status, 404);
    assert.equal((await s.service("POST", path, { agent: "writer", on: true })).status, 403);
    assert.deepEqual(await s.service("POST", path, { agent: "away", on: true }), { status: 409, json: { error: "@away isn't in that chat" } });
    assert.deepEqual(await s.service("POST", path, { agent: "designer", on: "yes" }), { status: 400, json: { error: "on is true or false" } });
    assert.deepEqual(await s.service("POST", path, { agent: "designer" }), { status: 400, json: { error: "on is true or false" } });
    assert.equal((await s.service("POST", path, "not json")).status, 400);
    // a person's session isn't a service's token
    const r = await fetch(h.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agent: "designer", on: true }) });
    assert.equal(r.status, 401);
    h.app.bus.off("event", listen);
    assert.deepEqual(events, []);
  } finally {
    await h.close();
  }
});

test("on lasts its time from the last renewal: a service that stops renewing never leaves the … up", async () => {
  const events: any[] = [];
  const bus = { emitEvent: (e: any) => events.push(e), onEvent: () => () => {} };
  const api = new Hono<any>();
  api.use("*", async (c, next) => {
    c.set("service", { id: "service-1", name: "example-service" });
    await next();
  });
  const app = { svc: { isMember: () => true }, bus, db: new DatabaseSync(":memory:") } as any;
  const scope = { chatFor: (_s: any, id: string) => ({ id }), agentFor: () => ({ id: "agent-1", handle: "designer", name: "Designer" }), handled: (fn: any) => fn };
  registerServiceTyping(api, app, scope, 60);
  const post = (on: boolean) => api.request("/api/service/chats/chat-1/typing", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agent: "designer", on }) });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  assert.equal((await post(true)).status, 200);
  await wait(40);
  assert.equal((await post(true)).status, 200);
  await wait(40);
  assert.deepEqual(events.map((e) => e.on), [true], "a renewal moves the end");
  await wait(60);
  assert.deepEqual(events, [
    { type: "typing", chatId: "chat-1", agentId: "agent-1", on: true },
    { type: "typing", chatId: "chat-1", agentId: "agent-1", on: false },
  ]);
  // off after it ended by itself sends nothing more
  assert.equal((await post(false)).status, 200);
  assert.equal(events.length, 2);
});
