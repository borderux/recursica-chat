// SPDX-License-Identifier: AGPL-3.0-only
// Naming a plan group a person's message started (server/src/plangroupnaming.ts): the service names
// the message; the message's author, and only they, is asked what to call the group, pre-filled with the
// suggestion, which is the name until they answer. Their pending namings, the answer, the live event to
// them alone, and the web app's choices (web/src/plangroupnaming.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { startApp, setupOwner, mockAgent, Client, waitFor, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { eventFor } from "../server/src/eventfilter.ts";
import { NAMING_TEXT, applyNaming, namingAnswer, nextNaming } from "../web/src/plangroupnaming.ts";
import { planGroupWord } from "../web/src/plangroupword.ts";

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

const naming = (groupId: string, createdAt: number, state: "pending" | "answered" = "pending") => ({ groupId, name: "n", suggested: "n", messageId: "m", chatId: "c", excerpt: "", createdAt, state });

test("the web app's naming: oldest first, answered ones leave, put-off ones wait, and Save keeps an unchanged name", () => {
  let list = applyNaming([], naming("pg_2", 2));
  list = applyNaming(list, naming("pg_1", 1));
  assert.deepEqual(list.map((n) => n.groupId), ["pg_1", "pg_2"]);
  assert.deepEqual(applyNaming(list, naming("pg_1", 1, "answered")).map((n) => n.groupId), ["pg_2"]);
  assert.equal(nextNaming(list, new Set())?.groupId, "pg_1");
  assert.equal(nextNaming(list, new Set(["pg_1"]))?.groupId, "pg_2");
  assert.equal(nextNaming(list, new Set(["pg_1", "pg_2"])), undefined);
  assert.deepEqual(namingAnswer("  Example   page ", { name: "Suggested" }), { name: "Example page" });
  assert.deepEqual(namingAnswer("Suggested ", { name: "Suggested" }), { keep: true });
  assert.equal(namingAnswer("   ", { name: "Suggested" }), null);
  assert.ok(NAMING_TEXT.title.includes(planGroupWord), "the word from plangroupword.ts");
});

test("a group a person's message started: they alone are asked to name it, and the suggestion is its name until they answer", async () => {
  const h = await startApp();
  let wsA: WebSocket | undefined;
  let wsB: WebSocket | undefined;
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

    const open = async (c: Client) => {
      const ws = new WebSocket(h.url.replace("http", "ws") + "/ws", { headers: { origin: h.url, cookie: c.cookie } });
      const got: any[] = [];
      await new Promise((r, j) => {
        ws.on("open", r);
        ws.on("error", j);
      });
      ws.on("message", (d) => got.push(JSON.parse(String(d))));
      return { ws, got };
    };
    const sa = await open(a.c);
    const sb = await open(b.c);
    wsA = sa.ws;
    wsB = sb.ws;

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

    // the plan, its new group, and the question to Person A
    const r = await post({ key: "design:week-page", name: "Week page", messageId: asked.id });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const gid = r.json.planGroup.id;
    assert.equal(r.json.planGroup.name, "Week page", "the suggestion is the name until they answer");
    const pending = (await a.c.get("/api/plan-groups/namings")).json.namings;
    assert.equal(pending.length, 1);
    assert.deepEqual(
      { ...pending[0], createdAt: 0 },
      { groupId: gid, name: "Week page", suggested: "Week page", messageId: asked.id, chatId: chat.id, excerpt: "Please design the example-app week page, with a calendar and a list of things to do this week.", createdAt: 0, state: "pending" },
    );
    assert.deepEqual((await b.c.get("/api/plan-groups/namings")).json.namings, [], "another person in the chat isn't asked");
    assert.deepEqual((await owner.get("/api/plan-groups/namings")).json.namings, [], "nor an admin");

    // live, to Person A alone
    await waitFor(() => sa.got.some((e) => e.type === "plan_group_naming" && e.naming.groupId === gid), "Person A's question");
    await new Promise((res) => setTimeout(res, 100));
    assert.ok(!sb.got.some((e) => e.type === "plan_group_naming"), "Person B's socket gets nothing of it");
    const ev = { type: "plan_group_naming" as const, userId: a.id, naming: {} };
    assert.ok(eventFor(ev, { userId: a.id, isAdmin: false, seesChat: () => true }));
    assert.equal(eventFor(ev, { userId: "u_admin", isAdmin: true, seesChat: () => true }), null);

    // another plan for the same group: no second question
    const again = await post({ key: "design:week-page", name: "Other", messageId: asked.id });
    assert.equal(again.status, 201);
    assert.equal(again.json.planGroup.id, gid);
    assert.equal((await a.c.get("/api/plan-groups/namings")).json.namings.length, 1);

    // only Person A answers, with a name
    const answer = (c: Client, g: string, body: unknown) => c.post(`/api/plan-groups/${g}/naming`, body);
    assert.equal((await answer(b.c, gid, { name: "Mine" })).status, 403);
    assert.equal((await answer(owner, gid, { name: "Mine" })).status, 403, "admins get no extra right");
    assert.equal((await answer(a.c, gid, {})).status, 400);
    assert.equal((await answer(a.c, gid, { name: "   " })).status, 400);
    assert.equal((await answer(a.c, gid, { name: "x".repeat(201) })).status, 400);
    assert.equal((await answer(a.c, "pg_none", { name: "x" })).status, 404);
    sb.got.length = 0;
    const done = await answer(a.c, gid, { name: "  The week page " });
    assert.equal(done.status, 200, JSON.stringify(done.json));
    assert.equal(done.json.group.name, "The week page");
    assert.equal(done.json.naming.state, "answered");
    assert.deepEqual((await a.c.get("/api/plan-groups/namings")).json.namings, []);
    assert.equal((await answer(a.c, gid, { name: "Again" })).status, 409, "once");
    const board = (await b.c.get("/api/board")).json;
    assert.equal(board.planGroups.find((g: any) => g.id === gid).name, "The week page", "everyone sees the new name");
    await waitFor(() => sb.got.some((e) => e.type === "plan_group" && e.groupId === gid), "the chat hears of the new name");
    await waitFor(() => sa.got.some((e) => e.type === "plan_group_naming" && e.naming.state === "answered"), "Person A's other tabs close it");

    // a plan joined afterwards may start a group too; keep the suggestion
    const loose = await call("POST", `/api/service/chats/${chat.id}/plans`, { agent: "designer", title: "Another", steps: ["Step"] });
    const joined = await call("POST", `/api/service/plans/${loose.json.plan.id}/plan-group`, { key: "design:month-page", name: "Month page", messageId: asked.id });
    assert.equal(joined.status, 200, JSON.stringify(joined.json));
    const second = joined.json.group.id;
    assert.equal((await a.c.get("/api/plan-groups/namings")).json.namings[0].groupId, second);
    const kept = await answer(a.c, second, { keep: true });
    assert.equal(kept.status, 200);
    assert.equal(kept.json.group.name, "Month page");

    // made by the group route, with a message: asked too
    const made = await call("POST", "/api/service/plan-groups", { key: "design:year-page", messageId: asked.id });
    assert.equal(made.status, 201);
    assert.equal((await a.c.get("/api/plan-groups/namings")).json.namings[0].suggested, "year-page", "the name from the key is the suggestion");
  } finally {
    wsA?.terminate();
    wsB?.terminate();
    await h.close();
  }
});
