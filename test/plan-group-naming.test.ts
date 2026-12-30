// SPDX-License-Identifier: AGPL-3.0-only
// A plan group keeps the person's message it started from (server/src/plangroupnaming.ts), and nobody is
// asked for its name: the agent's name stands until someone renames the group. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, Client, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";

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

async function person(h: Harness, owner: Client, name: string, email: string): Promise<{ c: Client; id: string }> {
  const r = await owner.post("/api/users", { email, name, password: "example-password-1", role: "member" });
  assert.equal(r.status, 200);
  const c = new Client(h.url);
  assert.equal((await c.post("/api/login", { email, password: "example-password-1" })).status, 200);
  return { c, id: r.json.user.id };
}

test("a group a person's message started: the message is kept, and nobody is asked for a name", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const a = await person(h, owner, "Person A", "person-a@example.com");
    const b = await person(h, owner, "Person B", "person-b@example.com");
    const designer = await mockAgent(owner, "designer");
    const reviewer = await mockAgent(owner, "reviewer");
    const db = h.app.db;
    const svc = h.app.svc;
    serviceCommand(db, "service-create", ["example-design"]);
    serviceCommand(db, "service-drive", ["example-design", "designer"]);
    const call = svcCall(h, serviceCommand(db, "service-token", ["example-design"]).stdout ?? "");
    const chat = (await owner.post("/api/chats", { name: "acme page", users: [a.id, b.id], agents: [designer.id] })).json.chat;
    const elsewhere = (await owner.post("/api/chats", { name: "acme review", users: [a.id], agents: [reviewer.id] })).json.chat;
    const asked = svc.insertMessage({ chatId: chat.id, authorType: "user", authorId: a.id, kind: "text", body: "Please design   the example-app week page, with a calendar and a list of things to do this week.", meta: {} });
    const byAgent = svc.insertMessage({ chatId: chat.id, authorType: "agent", authorId: designer.id, kind: "text", body: "On it", meta: {} });
    const unseen = svc.insertMessage({ chatId: elsewhere.id, authorType: "user", authorId: a.id, kind: "text", body: "Not for that service", meta: {} });

    const events: any[] = [];
    h.app.bus.onEvent((e) => events.push(e));

    // refusals make nothing: an agent's message, a chat the service doesn't see, no such message
    const groups = () => (db.prepare("SELECT COUNT(*) AS n FROM plan_groups").get() as any).n;
    const tasks = () => (db.prepare("SELECT COUNT(*) AS n FROM tasks").get() as any).n;
    const before = { groups: groups(), tasks: tasks() };
    const post = (planGroup: unknown) => call("POST", `/api/service/chats/${chat.id}/plans`, { agent: "designer", title: "Draft the page", steps: ["Draft"], planGroup });
    assert.equal((await post({ key: "design:week-page", messageId: byAgent.id })).status, 400, "an agent's message");
    assert.equal((await post({ key: "design:week-page", messageId: unseen.id })).status, 404, "a chat the service doesn't see");
    assert.equal((await post({ key: "design:week-page", messageId: "m_none" })).status, 404);
    assert.equal((await post({ key: "design:week-page", messageId: 7 })).status, 400);
    assert.equal((await call("POST", "/api/service/plan-groups", { key: "design:week-page", messageId: unseen.id })).status, 404);
    assert.deepEqual({ groups: groups(), tasks: tasks() }, before, "nothing made");

    const r = await post({ key: "design:week-page", name: "Week page", messageId: asked.id });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const gid = r.json.planGroup.id;
    assert.equal(r.json.planGroup.name, "Week page", "the agent's name is the name");
    const start = () => db.prepare("SELECT group_id, message_id, user_id, state FROM plan_group_namings ORDER BY created_at, rowid").all().map((x) => ({ ...(x as any) }));
    assert.deepEqual(start(), [{ group_id: gid, message_id: asked.id, user_id: a.id, state: "answered" }]);
    assert.ok(!events.some((e) => /naming/.test(e.type)), "no window is asked for");
    assert.equal((await a.c.get("/api/plan-groups/namings")).status, 404);

    // another plan for the same group keeps the first message
    const later = svc.insertMessage({ chatId: chat.id, authorType: "user", authorId: b.id, kind: "text", body: "And the month, please.", meta: {} });
    assert.equal((await post({ key: "design:week-page", name: "Other", messageId: later.id })).json.planGroup.name, "Week page");
    assert.equal(start().length, 1);

    // whoever wants another name renames the group
    assert.equal((await b.c.patch(`/api/plan-groups/${gid}`, { name: "The week page" })).json.group.name, "The week page");

    // made by the group route, with a message: kept too
    const made = await call("POST", "/api/service/plan-groups", { key: "design:year-page", messageId: asked.id });
    assert.equal(made.status, 201);
    assert.equal(start().length, 2);
  } finally {
    await h.close();
  }
});
