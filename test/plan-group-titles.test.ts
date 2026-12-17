// SPDX-License-Identifier: AGPL-3.0-only
// A plan group's name in its plans' titles (server/src/plangrouptitles.ts): titles that hold the name a
// service sent take the name the person saves when asked, the group's name for plans posted later, and
// each new name after a rename; a title someone changed by hand stays theirs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, Client, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { holdsName, swapName, withGroupName } from "../server/src/plangrouptitles.ts";

const svcCall = (h: Harness, t: string) => async (method: string, path: string, body?: unknown) => {
  const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${t}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: any = text;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: r.status, json };
};

test("the name is found as whole words, and swapped only there", () => {
  assert.equal(holdsName("Write the brief of Week page", "Week page"), true);
  assert.equal(holdsName("Write the brief of Week pages", "Week page"), false, "inside a longer word");
  assert.equal(holdsName("Make the app happy", "app"), true);
  assert.equal(swapName("Make the app happy", "app", "example-app"), "Make the example-app happy", "not the app in happy");
  assert.equal(swapName("Review of acme/app#12, the review of acme/app#12", "acme/app#12", "Acme"), "Review of Acme, the review of Acme", "every time, with the name's own signs");
  assert.equal(swapName("Brief: Week page", "Week page", "$& and $1"), "Brief: $& and $1", "the new name as written");
  assert.equal(swapName("Brief: Week page", "", "Acme"), "Brief: Week page");
  const long = swapName("Brief: Week page", "Week page", "x".repeat(250));
  assert.equal(long.length, 200, "at most a title's 200 characters");
  assert.ok(long.endsWith("…"));
  const plan = { title: "Brief: Week page", steps: ["Write the brief of Week page", "Check the sources"] };
  assert.deepEqual(withGroupName(plan, "Week page", "Acme week"), { title: "Brief: Acme week", steps: ["Write the brief of Acme week", "Check the sources"] });
  assert.equal(withGroupName(plan, undefined, "Acme week"), plan, "no name sent: nothing to swap");
  assert.equal(withGroupName(plan, "Week page", "Week page"), plan);
});

test("titles take the name a person saves, later plans take it too, a rename follows, and a title changed by hand stays", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const r0 = await owner.post("/api/users", { email: "person-a@example.com", name: "Person A", password: "example-password-1", role: "member" });
    const a = new Client(h.url);
    assert.equal((await a.post("/api/login", { email: "person-a@example.com", password: "example-password-1" })).status, 200);
    const designer = await mockAgent(owner, "designer");
    const reviewer = await mockAgent(owner, "reviewer");
    const db = h.app.db;
    const svc = h.app.svc;
    serviceCommand(db, "service-create", ["example-design"]);
    serviceCommand(db, "service-drive", ["example-design", "designer"]);
    serviceCommand(db, "service-create", ["example-review"]);
    serviceCommand(db, "service-drive", ["example-review", "reviewer"]);
    const design = svcCall(h, serviceCommand(db, "service-token", ["example-design"]).stdout ?? "");
    const review = svcCall(h, serviceCommand(db, "service-token", ["example-review"]).stdout ?? "");
    const chat = (await owner.post("/api/chats", { name: "acme page", users: [r0.json.user.id], agents: [designer.id, reviewer.id] })).json.chat;
    const asked = svc.insertMessage({ chatId: chat.id, authorType: "user", authorId: r0.json.user.id, kind: "text", body: "Please design the example-app week page.", meta: {} });

    const titles = (planId: string) => (db.prepare("SELECT title FROM tasks WHERE plan_id = ? ORDER BY created_at, rowid").all(planId) as any[]).map((t) => t.title);
    const card = (planId: string) => db.prepare("SELECT body, meta FROM messages WHERE kind = 'plan' AND json_extract(meta, '$.planId') = ?").get(planId) as any;
    const cardSteps = (planId: string) => JSON.parse(card(planId).meta).steps.map((t: any) => t.title);

    // the designer's first plan, with the name it suggests in its titles
    const group = { key: "design:week-page", name: "Week page", messageId: asked.id };
    const first = await design("POST", `/api/service/chats/${chat.id}/plans`, { agent: "designer", title: "Brief: Week page", steps: ["Write the brief of Week page", "Check the sources", "Approve the brief of Week page"], planGroup: group });
    assert.equal(first.status, 201, JSON.stringify(first.json));
    const p1 = first.json.plan.id;
    const gid = first.json.planGroup.id;
    // the reviewer's plan in the same group, sent with no name: never changed
    const other = await review("POST", `/api/service/chats/${chat.id}/plans`, { agent: "reviewer", title: "Review of Week page", steps: ["Review Week page"], planGroup: { key: "design:week-page" } });
    assert.equal(other.status, 201, JSON.stringify(other.json));

    // the person edits the suggestion before saving: the titles take the name saved, the plan card's steps too
    const named = await a.post(`/api/plan-groups/${gid}/naming`, { name: "Acme week" });
    assert.equal(named.status, 200, JSON.stringify(named.json));
    assert.equal(card(p1).body, "Brief: Acme week");
    assert.deepEqual(titles(p1), ["Write the brief of Acme week", "Check the sources", "Approve the brief of Acme week"]);
    assert.deepEqual(cardSteps(p1), titles(p1), "the plan card shows the new titles");
    assert.deepEqual(titles(other.json.plan.id), ["Review Week page"], "a plan sent with no name isn't changed");
    assert.equal(card(other.json.plan.id).body, "Review of Week page");

    // the designer's next plan still sends its own name: it's posted with the group's
    const second = await design("POST", `/api/service/chats/${chat.id}/plans`, { agent: "designer", title: "Map: Week page", steps: ["Map the screens of Week page"], planGroup: group });
    assert.equal(second.status, 201, JSON.stringify(second.json));
    const p2 = second.json.plan.id;
    assert.equal(second.json.plan.title, "Map: Acme week");
    assert.deepEqual(second.json.tasks.map((t: any) => t.title), ["Map the screens of Acme week"], "the answer has the titles as posted");
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM plan_group_namings").get() as any).n, 1, "no second question");

    // someone changes one card's title and the plan's title by hand: those stay theirs
    const mine = (db.prepare("SELECT id FROM tasks WHERE plan_id = ? AND title = ?").get(p1, "Approve the brief of Acme week") as any).id;
    assert.equal((await owner.patch(`/api/tasks/${mine}`, { title: "Approve the Acme week brief by Friday" })).status, 200);
    assert.equal((await owner.patch(`/api/plans/${p2}`, { title: "Map of Acme week, first pass" })).status, 200);

    // a rename later: every title still as it was set follows
    const renamed = await owner.patch(`/api/plan-groups/${gid}`, { name: "Acme planner" });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.json));
    assert.equal(card(p1).body, "Brief: Acme planner");
    assert.deepEqual(titles(p1), ["Write the brief of Acme planner", "Check the sources", "Approve the Acme week brief by Friday"]);
    assert.equal(card(p2).body, "Map of Acme week, first pass", "the plan's own rename stays");
    assert.deepEqual(titles(p2), ["Map the screens of Acme planner"]);
    assert.deepEqual(titles(other.json.plan.id), ["Review Week page"]);
    // the chat's messages stay as they were said
    assert.equal(svc.message(asked.id)?.body, "Please design the example-app week page.");

    // and again: the hand-changed ones are no longer followed
    assert.equal((await owner.patch(`/api/plan-groups/${gid}`, { name: "Acme" })).status, 200);
    assert.deepEqual(titles(p1), ["Write the brief of Acme", "Check the sources", "Approve the Acme week brief by Friday"]);
    assert.deepEqual(titles(p2), ["Map the screens of Acme"]);
  } finally {
    await h.close();
  }
});

test("keeping the suggestion changes nothing, and a plan put in a group afterwards takes its name", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const r0 = await owner.post("/api/users", { email: "person-a@example.com", name: "Person A", password: "example-password-1", role: "member" });
    const a = new Client(h.url);
    assert.equal((await a.post("/api/login", { email: "person-a@example.com", password: "example-password-1" })).status, 200);
    const designer = await mockAgent(owner, "designer");
    const db = h.app.db;
    serviceCommand(db, "service-create", ["example-design"]);
    serviceCommand(db, "service-drive", ["example-design", "designer"]);
    const call = svcCall(h, serviceCommand(db, "service-token", ["example-design"]).stdout ?? "");
    const chat = (await owner.post("/api/chats", { name: "acme page", users: [r0.json.user.id], agents: [designer.id] })).json.chat;
    const asked = h.app.svc.insertMessage({ chatId: chat.id, authorType: "user", authorId: r0.json.user.id, kind: "text", body: "Please study the example-app sign-up.", meta: {} });
    const titles = (planId: string) => (db.prepare("SELECT title FROM tasks WHERE plan_id = ? ORDER BY created_at, rowid").all(planId) as any[]).map((t) => t.title);

    const group = { key: "study:sign-up", name: "Sign-up study", messageId: asked.id };
    const first = await call("POST", `/api/service/chats/${chat.id}/plans`, { agent: "designer", title: "Sign-up study", steps: ["Read Sign-up study's notes"], planGroup: group });
    assert.equal(first.status, 201, JSON.stringify(first.json));
    const gid = first.json.planGroup.id;
    assert.equal((await a.post(`/api/plan-groups/${gid}/naming`, { keep: true })).status, 200);
    assert.deepEqual(titles(first.json.plan.id), ["Read Sign-up study's notes"]);

    // posted with no group, then put in it with the old name: it takes the group's
    assert.equal((await owner.patch(`/api/plan-groups/${gid}`, { name: "Acme sign-up" })).status, 200);
    assert.deepEqual(titles(first.json.plan.id), ["Read Acme sign-up's notes"]);
    const loose = await call("POST", `/api/service/chats/${chat.id}/plans`, { agent: "designer", title: "Approval: Sign-up study", steps: ["Approve Sign-up study"] });
    assert.equal(loose.status, 201);
    const joined = await call("POST", `/api/service/plans/${loose.json.plan.id}/plan-group`, { key: "study:sign-up", name: "Sign-up study" });
    assert.equal(joined.status, 200, JSON.stringify(joined.json));
    assert.deepEqual(titles(loose.json.plan.id), ["Approve Acme sign-up"]);
    const body = (db.prepare("SELECT body FROM messages WHERE kind = 'plan' AND json_extract(meta, '$.planId') = ?").get(loose.json.plan.id) as any).body;
    assert.equal(body, "Approval: Acme sign-up");
    assert.equal((await owner.patch(`/api/plan-groups/${gid}`, { name: "Acme" })).status, 200);
    assert.deepEqual(titles(loose.json.plan.id), ["Approve Acme"], "and follows it from then on");
  } finally {
    await h.close();
  }
});
