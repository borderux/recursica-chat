// SPDX-License-Identifier: AGPL-3.0-only
// A task a person adds from the Board (server/src/newtask.ts): the form's choices for a chat, the checks
// the server makes, the task in To do with its description and goal, and an agent's task asking that
// agent alone, as the person's own message in the chat would. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, agentReply, Client, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { askText } from "../server/src/newtask.ts";
import { boardFor } from "../server/src/board.ts";
import { addableChats, linkValue, readLink } from "../web/src/newtask.ts";

const svcCall = (h: Harness, t: string) => async (method: string, path: string, body?: unknown) => {
  const r = await fetch(h.url + path, {
    method,
    headers: { authorization: `Bearer ${t}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json().catch(() => null)) as any };
};

async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const person = async (email: string, name: string) => {
    const r = await owner.post("/api/users", { email, name, password: "example-password-1", role: "member" });
    const c = new Client(h.url);
    assert.equal((await c.post("/api/login", { email, password: "example-password-1" })).status, 200);
    return { c, id: r.json.user.id as string };
  };
  const a = await person("person-a@example.com", "Person A");
  const b = await person("person-b@example.com", "Person B");
  const outsider = await person("person-c@example.com", "Person C");
  const designer = await mockAgent(owner, "designer");
  const helper = await mockAgent(owner, "helper");
  const elsewhere = await mockAgent(owner, "elsewhere");
  const db = h.app.db;
  serviceCommand(db, "service-create", ["example-service"]);
  serviceCommand(db, "service-drive", ["example-service", "designer"]);
  const service = svcCall(h, serviceCommand(db, "service-token", ["example-service"]).stdout ?? "");
  const chat = (await a.c.post("/api/chats", { name: "acme launch", agents: [designer.id, helper.id] })).json.chat;
  assert.equal((await a.c.post(`/api/chats/${chat.id}/members`, { type: "user", id: b.id })).status, 200);
  const other = (await outsider.c.post("/api/chats", { name: "other work", agents: [elsewhere.id] })).json.chat;
  // a plan of the designer's in the chat, in a goal
  const plan = await service("POST", `/api/service/chats/${chat.id}/plans`, { agent: "designer", title: "Build the example page", steps: ["Draft"], planGroup: { key: "design:example-page", name: "Example page" } });
  assert.equal(plan.status, 201, JSON.stringify(plan.json));
  const planId = (h.app.db.prepare("SELECT json_extract(meta, '$.planId') AS pid FROM messages WHERE kind = 'plan' AND chat_id = ?").get(chat.id) as { pid: string }).pid;
  const goal = h.app.db.prepare("SELECT id FROM plan_groups WHERE key = ?").get("design:example-page") as { id: string };
  return { owner, a, b, outsider, designer, helper, elsewhere, service, chat, other, planId, goalId: goal.id };
}

test("the form's choices: the chat's people and agents, its plans and their goals; only for a person in the chat", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const r = await s.a.c.get(`/api/board/new-task?chat=${s.chat.id}`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.people.map((p: any) => p.name).sort(), ["Person A", "Person B"]);
    assert.deepEqual(r.json.agents.map((x: any) => x.handle).sort(), ["designer", "helper"]);
    assert.deepEqual(r.json.plans, [{ id: s.planId, title: "Build the example page" }]);
    assert.deepEqual(r.json.planGroups, [{ id: s.goalId, name: "Example page" }]);
    assert.equal((await s.outsider.c.get(`/api/board/new-task?chat=${s.chat.id}`)).status, 403);
    assert.equal((await s.a.c.get("/api/board/new-task?chat=nope")).status, 404);
  } finally {
    await h.close();
  }
});

test("a task for a person lands in To do, with its description and goal; the board's goal filter has it", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const events: any[] = [];
    const off = h.app.svc.bus.onEvent((e: any) => events.push(e));
    const r = await s.a.c.post("/api/board/tasks", { chatId: s.chat.id, title: "  Check the copy  ", description: "The footer too.", assignee: { type: "user", id: s.b.id }, planGroupId: s.goalId });
    off();
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const t = r.json.task;
    assert.deepEqual([t.title, t.status, t.assigneeType, t.assigneeId, t.createdBy, t.description, t.planGroupId, t.planId], ["Check the copy", "todo", "user", s.b.id, s.a.id, "The footer too.", s.goalId, ""]);
    assert.equal(events.filter((e) => e.type === "task").at(-1)?.task.description, "The footer too.", "the last task event carries the details");
    assert.equal(events.filter((e) => e.type === "delivery").length, 0, "a person's task asks no agent");
    assert.equal(h.app.svc.task(t.id).description, "The footer too.", "everywhere the task goes");
    const board = boardFor(h.app, s.a.id, { group: s.goalId });
    assert.ok(board.tasks.some((x) => x.id === t.id), "in its goal's filter");
    assert.ok(board.planGroups.some((g) => g.id === s.goalId));
    // with a plan instead: the plan's id, and no goal of its own
    const p = await s.a.c.post("/api/board/tasks", { chatId: s.chat.id, title: "Review the draft", planId: s.planId });
    assert.equal(p.status, 201);
    assert.deepEqual([p.json.task.planId, p.json.task.planGroupId, p.json.task.assigneeType, p.json.task.description], [s.planId, "", "", ""]);
  } finally {
    await h.close();
  }
});

test("a task for a driven agent asks it as the person's message in the chat would: one request, from the person, to that agent alone", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const before = (await s.service("GET", "/api/service/requests?state=pending,taken")).json.requests.length;
    const events: any[] = [];
    const off = h.app.svc.bus.onEvent((e: any) => events.push(e));
    const r = await s.a.c.post("/api/board/tasks", { chatId: s.chat.id, title: "Make a prototype of the example page", description: "Start from the brief.", assignee: { type: "agent", id: s.designer.id } });
    off();
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const reqs = (await s.service("GET", "/api/service/requests?state=pending,taken")).json.requests;
    assert.equal(reqs.length, before + 1);
    const req = reqs.at(-1);
    const text = askText("designer", "Make a prototype of the example page", "Start from the brief.");
    assert.equal(text, "@designer Make a prototype of the example page\n\nStart from the brief.");
    assert.equal(req.agent, "designer");
    assert.equal(req.chatId, s.chat.id);
    assert.equal(req.from.type, "user");
    assert.equal(req.text, text);
    assert.ok(req.messageId, "the request names the message, as a chat request does");
    // the person's message, in the chat for everyone, marked with the task
    const msgs = (await s.b.c.get(`/api/chats/${s.chat.id}/messages`)).json.messages;
    const m = msgs.find((x: any) => x.id === req.messageId);
    assert.deepEqual([m.authorType, m.authorId, m.body, m.meta.taskId], ["user", s.a.id, text, r.json.task.id]);
    // the other agent in the chat isn't asked, though a message to one agent in a two-agent chat names it
    assert.equal(events.filter((e) => e.type === "delivery" && e.delivery.agentId === s.helper.id).length, 0);
  } finally {
    await h.close();
  }
});

test("a task for an agent the server runs itself is a delivery from the person, as a chat message's is", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const events: any[] = [];
    const off = h.app.svc.bus.onEvent((e: any) => events.push(e));
    const r = await s.a.c.post("/api/board/tasks", { chatId: s.chat.id, title: "Summarize the thread", assignee: { type: "agent", id: s.helper.id } });
    off();
    assert.equal(r.status, 201);
    const d = events.find((e) => e.type === "delivery" && e.delivery.agentId === s.helper.id)?.delivery;
    assert.ok(d, "the helper is asked");
    assert.deepEqual([d.fromType, d.fromId, d.chatId, d.text], ["user", s.a.id, s.chat.id, "@helper Summarize the thread"]);
    assert.equal(events.filter((e) => e.type === "delivery" && e.delivery.agentId === s.designer.id).length, 0);
    // the mock agent's turn ends before the server does
    await agentReply(s.a.c, s.chat.id, s.helper.id, r.json.task.createdAt - 1);
  } finally {
    await h.close();
  }
});

test("the server's checks: title, description, the person and the assignee in the chat, an open chat, a plan or a goal of the chat", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const add = (c: Client, b: Record<string, unknown>) => c.post("/api/board/tasks", { chatId: s.chat.id, title: "Check the copy", ...b });
    const refused = async (c: Client, b: Record<string, unknown>, status: number, error: RegExp) => {
      const r = await add(c, b);
      assert.equal(r.status, status, JSON.stringify([b, r.json]));
      assert.match(r.json.error, error);
    };
    await refused(s.a.c, { title: "  " }, 400, /needs a title/);
    await refused(s.a.c, { title: "x".repeat(501) }, 400, /at most 500/);
    await refused(s.a.c, { description: "x".repeat(10_001) }, 400, /at most 10000/);
    await refused(s.a.c, { chatId: "nope" }, 404, /no such chat/);
    await refused(s.outsider.c, {}, 403, /not in that chat/);
    await refused(s.a.c, { assignee: { type: "agent", id: s.elsewhere.id } }, 400, /agent isn't in this chat/);
    await refused(s.a.c, { assignee: { type: "user", id: s.outsider.id } }, 400, /person isn't in this chat/);
    await refused(s.a.c, { assignee: { type: "robot", id: s.designer.id } }, 400, /"user" or "agent"/);
    await refused(s.a.c, { planId: s.planId, planGroupId: s.goalId }, 400, /not both/);
    await refused(s.a.c, { planId: "plan-elsewhere" }, 400, /task list isn't in this chat/);
    await refused(s.a.c, { planGroupId: "goal-elsewhere" }, 400, /plan group has no task list in this chat/);
    // a deactivated person isn't offered, and can't be picked
    assert.equal((await s.owner.post(`/api/users/${s.b.id}/deactivate`, {})).status, 200);
    await refused(s.a.c, { assignee: { type: "user", id: s.b.id } }, 400, /deactivated/);
    assert.deepEqual((await s.a.c.get(`/api/board/new-task?chat=${s.chat.id}`)).json.people.map((p: any) => p.name), ["Person A"]);
    // an archived chat takes no new task
    assert.equal((await s.a.c.post(`/api/chats/${s.chat.id}/archive`, {})).status, 200);
    await refused(s.a.c, {}, 409, /archived/);
    // nothing was made by any refusal, and nothing asked
    assert.equal(h.app.svc.tasks(s.chat.id, "all").filter((t: any) => t.title === "Check the copy").length, 0);
    assert.equal((await s.service("GET", "/api/service/requests?state=pending,taken")).json.requests.length, 0);
  } finally {
    await h.close();
  }
});

test("upstream's task route takes no assignee from outside the chat, and works as before otherwise", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const r1 = await s.a.c.post("/api/tasks", { chatId: s.chat.id, title: "Outside", assigneeType: "agent", assigneeId: s.elsewhere.id });
    assert.equal(r1.status, 400);
    assert.match(r1.json.error, /agent isn't in this chat/);
    const r2 = await s.a.c.post("/api/tasks", { chatId: s.chat.id, title: "Inside", assigneeType: "user", assigneeId: s.b.id });
    assert.equal(r2.status, 200);
    const r3 = await s.a.c.post("/api/tasks", { chatId: s.chat.id, title: "No one", assigneeType: "", assigneeId: "" });
    assert.equal(r3.status, 200);
    assert.deepEqual([r3.json.task.description, r3.json.task.planGroupId], ["", ""]);
  } finally {
    await h.close();
  }
});

test("the form's own logic: the chats it offers, and the link menu's values", () => {
  const chat = (id: string, members: string[], archivedAt: number | null = null) => ({ id, kind: "group" as const, name: id, createdAt: 0, members: members.map((m) => ({ type: "user" as const, id: m })), archivedAt });
  const chats = [chat("mine", ["me"]), chat("theirs", ["you"]), chat("old", ["me"], 5), { ...chat("agents-room", []), kind: "agents" as const }];
  assert.deepEqual(addableChats(chats, "me").map((c) => c.id), ["mine"], "not archived, and one the person is in");
  assert.deepEqual(readLink(linkValue("group", "g1")), { planGroupId: "g1" });
  assert.deepEqual(readLink(linkValue("plan", "p1")), { planId: "p1" });
  assert.deepEqual(readLink(""), {});
});
