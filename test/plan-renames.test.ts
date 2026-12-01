// SPDX-License-Identifier: AGPL-3.0-only
// Plan names (server/src/planrenames.ts): the distinct name the server gives a plan an agent starts on
// its own ("<agent> · <subject> · <start>"), and renaming a plan or a plan group by anyone who may see
// it, live, one name per plan. The task window's rename choices (web/src/planrename.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, Client, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { parseSubject, startStamp } from "../server/src/planrenames.ts";
import { RENAME_TEXT, renameValue } from "../web/src/planrename.ts";
import { groupOfPlan } from "../web/src/board.ts";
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

test("a plan's start, short, in the server's time zone; a subject's checks; the rename choices", () => {
  assert.equal(startStamp(new Date(2026, 11, 1, 8, 12).getTime()), "Dec 1 08:12");
  assert.equal(startStamp(new Date(2026, 0, 23, 17, 5).getTime()), "Jan 23 17:05");
  assert.equal(parseSubject("  nightly   check "), "nightly check");
  for (const bad of ["", "  ", 3, "x".repeat(121)]) assert.ok(typeof parseSubject(bad) === "object", String(bad));
  assert.equal(renameValue("  New   name ", "Old"), "New name");
  assert.equal(renameValue("Old ", "Old"), null, "unchanged: nothing to send");
  assert.equal(renameValue("   ", "Old"), null);
  assert.ok(RENAME_TEXT.group.button.includes(planGroupWord));
  const groups = [{ id: "pg_1", name: "One", createdAt: 1, plans: ["p1", "p2"] }];
  assert.equal(groupOfPlan(groups, "p2")?.id, "pg_1");
  assert.equal(groupOfPlan(groups, "p3"), undefined);
  assert.equal(groupOfPlan(groups, ""), undefined);
});

test("a subject in place of a title: the server names the plan, distinct, unless a person's message started it", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const a = await person(h, owner, "Person A", "person-a@example.com");
    const designer = await mockAgent(owner, "designer");
    const db = h.app.db;
    serviceCommand(db, "service-create", ["example-design"]);
    serviceCommand(db, "service-drive", ["example-design", "designer"]);
    const call = svcCall(h, serviceCommand(db, "service-token", ["example-design"]).stdout ?? "");
    const chat = (await owner.post("/api/chats", { name: "acme page", users: [a.id], agents: [designer.id] })).json.chat;
    const post = (b: Record<string, unknown>) => call("POST", `/api/service/chats/${chat.id}/plans`, { agent: "designer", steps: ["Check"], ...b });
    const card = (mid: string) => (db.prepare("SELECT body FROM messages WHERE id = ?").get(mid) as any).body;

    const first = await post({ subject: " nightly   check " });
    assert.equal(first.status, 201, JSON.stringify(first.json));
    const [name, subject, stamp] = first.json.plan.title.split(" · ");
    assert.deepEqual([name, subject], ["Designer", "nightly check"]);
    assert.match(stamp, /^[A-Z][a-z]{2} \d{1,2} \d{2}:\d{2}$/);
    assert.equal(card(first.json.plan.messageId), first.json.plan.title, "the plan card has the name");

    // the same agent, subject and minute: made distinct
    const second = await post({ subject: "nightly check" });
    assert.equal(second.status, 201);
    assert.notEqual(second.json.plan.title, first.json.plan.title);
    // and a name taken already gets the next number
    const base = first.json.plan.title.replace(/ \(\d+\)$/, "");
    db.prepare("UPDATE messages SET body = ? WHERE id = ?").run(base, first.json.plan.messageId);
    db.prepare("UPDATE messages SET body = ? WHERE id = ?").run(`${base} (2)`, second.json.plan.messageId);
    const at = Date.now();
    const third = await post({ subject: "nightly check" });
    if (startStamp(at) === base.split(" · ")[2]) assert.equal(third.json.plan.title, `${base} (3)`);

    // a person's message behind it: the subject is the name
    const asked = h.app.svc.insertMessage({ chatId: chat.id, authorType: "user", authorId: a.id, kind: "text", body: "Please check the page", meta: {} });
    const fromPerson = await post({ subject: "Check the page", planGroup: { key: "design:example-page", messageId: asked.id } });
    assert.equal(fromPerson.status, 201, JSON.stringify(fromPerson.json));
    assert.equal(fromPerson.json.plan.title, "Check the page");

    // a title wins; neither is refused; a bad subject is refused, and nothing is made
    assert.equal((await post({ title: "Exact title", subject: "ignored" })).json.plan.title, "Exact title");
    const tasks = (db.prepare("SELECT COUNT(*) AS n FROM tasks").get() as any).n;
    assert.equal((await post({})).status, 400);
    assert.equal((await post({ subject: "   " })).status, 400);
    assert.equal((await post({ subject: "x".repeat(121) })).status, 400);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM tasks").get() as any).n, tasks);
  } finally {
    await h.close();
  }
});

test("renaming: anyone who may see a plan or a plan group renames it, live, one name per plan; no admin right", async () => {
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
    serviceCommand(db, "service-drive", ["example-design", "reviewer"]);
    const call = svcCall(h, serviceCommand(db, "service-token", ["example-design"]).stdout ?? "");
    // Person A's own chat: the owner, an admin, isn't in it
    const aChat = (await a.c.post("/api/chats", { name: "acme page", agents: [designer.id] })).json.chat;
    assert.ok(aChat?.id, "Person A made a chat");
    const ownerChat = (await owner.post("/api/chats", { name: "acme review", agents: [reviewer.id] })).json.chat;
    const asked = svc.insertMessage({ chatId: aChat.id, authorType: "user", authorId: a.id, kind: "text", body: "Please design the page", meta: {} });
    const drafted = await call("POST", `/api/service/chats/${aChat.id}/plans`, { agent: "designer", title: "Draft the page", steps: ["Draft"], planGroup: { key: "design:example-page", name: "Example page", messageId: asked.id } });
    assert.equal(drafted.status, 201, JSON.stringify(drafted.json));
    const reviewed = await call("POST", `/api/service/chats/${ownerChat.id}/plans`, { agent: "reviewer", title: "Review the page", steps: ["Review"], planGroup: { key: "design:example-page" } });
    const gid = drafted.json.planGroup.id;
    const pid = drafted.json.plan.id;

    const events: any[] = [];
    const listen = (e: any) => events.push(e);
    h.app.bus.on("event", listen);

    // a plan: Person A sees it; Person B and the admin don't
    assert.equal((await b.c.patch(`/api/plans/${pid}`, { title: "Nope" })).status, 404);
    assert.equal((await owner.patch(`/api/plans/${pid}`, { title: "Nope" })).status, 404, "admins get no extra right");
    assert.equal((await a.c.patch(`/api/plans/plan_none`, { title: "Nope" })).status, 404);
    assert.equal((await a.c.patch(`/api/plans/${pid}`, { title: "  " })).status, 400);
    assert.equal((await a.c.patch(`/api/plans/${pid}`, {})).status, 400);
    const renamed = await a.c.patch(`/api/plans/${pid}`, { title: "  Draft   the week page " });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.json));
    assert.deepEqual(renamed.json.plan, { id: pid, title: "Draft the week page" });
    const msg = (await a.c.get(`/api/chats/${aChat.id}/messages`)).json.messages.find((m: any) => m.id === drafted.json.plan.messageId);
    assert.equal(msg.body, "Draft the week page", "the chat's card");
    assert.equal(msg.kind, "plan");
    assert.equal(msg.meta.planId, pid, "the card is the same plan");
    assert.equal((await a.c.get("/api/board")).json.plans[pid], "Draft the week page", "the Board and its menu");
    assert.ok(events.some((e) => e.type === "message_updated" && e.chatId === aChat.id && e.message.id === drafted.json.plan.messageId && e.message.body === "Draft the week page"), "live");

    // a plan group: visible through any one of its plans
    assert.equal((await b.c.patch(`/api/plan-groups/${gid}`, { name: "Nope" })).status, 404, "none of its plans is Person B's to see");
    assert.equal((await a.c.patch("/api/plan-groups/pg_none", { name: "Nope" })).status, 404);
    assert.equal((await a.c.patch(`/api/plan-groups/${gid}`, { name: "" })).status, 400);
    const byOwner = await owner.patch(`/api/plan-groups/${gid}`, { name: "Example page, reviewed" });
    assert.equal(byOwner.status, 200, "the owner sees the review plan");
    assert.equal((await a.c.get("/api/plan-groups/namings")).json.namings.length, 1, "another's rename leaves Person A's question");
    assert.equal((await a.c.get("/api/plan-groups/namings")).json.namings[0].name, "Example page, reviewed", "pre-filled with the name it has now");
    events.length = 0;
    const byA = await a.c.patch(`/api/plan-groups/${gid}`, { name: "The week page" });
    assert.equal(byA.status, 200);
    assert.deepEqual(byA.json.group, { id: gid, name: "The week page", createdAt: drafted.json.planGroup.createdAt });
    assert.deepEqual((await a.c.get("/api/plan-groups/namings")).json.namings, [], "renaming it themselves answers their question");
    assert.ok(events.some((e) => e.type === "plan_group_naming" && e.userId === a.id && e.naming.state === "answered"));
    assert.deepEqual(new Set(events.filter((e) => e.type === "plan_group" && e.groupId === gid).map((e) => e.chatId)), new Set([aChat.id, ownerChat.id]), "every chat of its plans hears of it");
    assert.equal((await owner.get("/api/board")).json.planGroups.find((g: any) => g.id === gid).name, "The week page");
    assert.ok(reviewed.json.plan.id);
    h.app.bus.off("event", listen);
  } finally {
    await h.close();
  }
});
