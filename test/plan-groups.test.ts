// SPDX-License-Identifier: AGPL-3.0-only
// Plan groups (server/src/plangroups.ts): services make a group by its key and put their agents' plans
// in it, when a plan is posted or afterwards. The Board (server/src/board.ts) lists the groups a person
// may see, newest first, each with only the plans that person may see, and filters by a group. The
// Board's plan menu (web/src/board.ts) and the one word people see (web/src/plangroupword.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { startApp, setupOwner, mockAgent, Client, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { nameFromKey, parseGroupKey, parseGroupName, parseGroupRequest } from "../server/src/plangroups.ts";
import { NO_FILTERS, PLAN_MENU_TEXT, cardPlan, filterCount, openGroups, pickGroup, pickPlan, planMenu, planMenuLabel, readQuery } from "../web/src/board.ts";
import { PLAN_GROUP_WORD, PLAN_GROUP_WORDS, planGroupWord, planGroupWords } from "../web/src/plangroupword.ts";
import { PLAN_WORD } from "../web/src/planword.ts";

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

test("a plan group's key and name: checked and trimmed, and the name a key gives", () => {
  assert.equal(parseGroupKey(" design:example-page "), "design:example-page");
  assert.equal(parseGroupKey("study:example-study/2"), "study:example-study/2");
  for (const bad of [undefined, "", "  ", "Design:Page", "design page", ":page", "x".repeat(121), 7]) assert.ok(typeof parseGroupKey(bad) === "object", String(bad));
  assert.equal(parseGroupName(undefined), undefined);
  assert.equal(parseGroupName("  An   example  page "), "An example page");
  assert.ok(typeof parseGroupName("  ") === "object");
  assert.ok(typeof parseGroupName("x".repeat(201)) === "object");
  assert.ok(typeof parseGroupName(3) === "object");
  assert.deepEqual(parseGroupRequest({ key: "design:a", name: "A" }), { key: "design:a", name: "A" });
  assert.deepEqual(parseGroupRequest({ key: "design:a" }), { key: "design:a" });
  assert.ok("error" in (parseGroupRequest("design:a") as any));
  assert.ok("error" in (parseGroupRequest(["design:a"]) as any));
  assert.equal(nameFromKey("design:week-plan"), "week-plan");
  assert.equal(nameFromKey("study:example-study/round-2"), "round-2");
  assert.equal(nameFromKey("plain"), "plain");
});

test("the plan menu: groups newest first with their plans, then the plans in none; one choice at a time", () => {
  const titles = { p1: "Draft", p2: "Review", p3: "Loose plan", p4: "Check" };
  const info = { p1: { agentId: "a_designer", startedAt: 1 }, p2: { agentId: "a_reviewer", startedAt: 2 }, p3: { agentId: "a_writer", startedAt: 3 }, p4: { agentId: "a_designer", startedAt: 4 } };
  const groups = [
    { id: "pg_new", name: "Example page", createdAt: 20, plans: ["p4", "p2"] },
    { id: "pg_old", name: "Example study", createdAt: 10, plans: ["p1"] },
  ];
  const name = (id: string) => id.slice(2);
  const menu = planMenu(groups, ["p4", "p3", "p2", "p1"], titles, info, name, (ts) => `t${ts}`);
  assert.deepEqual(menu.groups, [
    { id: "pg_new", name: "Example page", plans: [["p4", "Check · designer · t4"], ["p2", "Review · reviewer · t2"]] },
    { id: "pg_old", name: "Example study", plans: [["p1", "Draft · designer · t1"]] },
  ]);
  assert.deepEqual(menu.loose, [["p3", "Loose plan · writer · t3"]], "a plan in no group is still there");

  assert.deepEqual(pickGroup("pg_new"), { group: "pg_new", plan: "" });
  assert.deepEqual(pickPlan("p3"), { plan: "p3", group: "" });
  assert.deepEqual([...openGroups({ group: "", plan: "p1" }, menu)], ["pg_old"], "the chosen plan's group starts open");
  assert.deepEqual([...openGroups({ group: "pg_new", plan: "" }, menu)], ["pg_new"]);
  assert.deepEqual([...openGroups({ group: "", plan: "p3" }, menu)], []);

  assert.equal(planMenuLabel({ group: "", plan: "" }, menu), PLAN_MENU_TEXT.all);
  assert.equal(planMenuLabel({ group: "pg_old", plan: "" }, menu), `${PLAN_GROUP_WORD}: Example study`);
  assert.equal(planMenuLabel({ group: "", plan: "p2" }, menu), "Review · reviewer · t2");
  assert.equal(planMenuLabel({ group: "", plan: "p_gone" }, menu), PLAN_MENU_TEXT.missing);
  assert.equal(filterCount(readQuery("?group=pg_new")), 1);
  assert.deepEqual(NO_FILTERS, { agent: "", chat: "", person: "", plan: "", group: "", column: "" });
});

test("what a card says its task is part of: its plan group, else its plan, else nothing", () => {
  const titles = { p1: "Draft", p3: "Loose plan" };
  const groups = [
    { id: "pg_new", name: "Example page", createdAt: 20, plans: [] },
    { id: "pg_old", name: "Example study", createdAt: 10, plans: ["p1"] },
  ];
  assert.deepEqual(cardPlan({ planId: "p1", planGroupId: "" }, groups, titles), { label: PLAN_GROUP_WORD, name: "Example study" }, "its plan's group");
  assert.deepEqual(cardPlan({ planId: "", planGroupId: "pg_new" }, groups, titles), { label: PLAN_GROUP_WORD, name: "Example page" }, "added to the group straight away");
  assert.deepEqual(cardPlan({ planId: "p3", planGroupId: "" }, groups, titles), { label: PLAN_WORD, name: "Loose plan" }, "a plan in no group");
  assert.equal(cardPlan({ planId: "", planGroupId: "" }, groups, titles), null, "on its own");
  assert.equal(cardPlan({ planId: "p_unseen", planGroupId: "pg_unseen" }, groups, titles), null, "nothing the person may not see");
});

test("the word people see lives in one module, and the menu's text comes from it", () => {
  assert.equal(planGroupWord, PLAN_GROUP_WORD.toLowerCase());
  assert.equal(planGroupWords, PLAN_GROUP_WORDS.toLowerCase());
  assert.ok(PLAN_MENU_TEXT.all.includes(planGroupWords));
  assert.ok(PLAN_MENU_TEXT.label.includes(PLAN_GROUP_WORD));
  assert.equal(PLAN_MENU_TEXT.groups, PLAN_GROUP_WORDS);
  // no other web file spells the word: it changes in one line. starters.ts is upstream's, and no page shows it (off.ts)
  const word = new RegExp(PLAN_GROUP_WORD, "i");
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
  const root = join(import.meta.dirname, "..", "web", "src");
  const spelled = walk(root).filter((f) => !f.endsWith("plangroupword.ts") && !f.endsWith(join("src", "starters.ts")) && word.test(readFileSync(f, "utf8")));
  assert.deepEqual(spelled, [], "only web/src/plangroupword.ts has the word");
});

test("services group plans by key: one group across services, at posting or after, and the Board shows each person their part", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const a = await person(h, owner, "Person A", "person-a@example.com");
    const b = await person(h, owner, "Person B", "person-b@example.com");
    const designer = await mockAgent(owner, "designer");
    const reviewer = await mockAgent(owner, "reviewer");
    const writer = await mockAgent(owner, "writer");
    const db = h.app.db;
    serviceCommand(db, "service-create", ["example-design"]);
    serviceCommand(db, "service-drive", ["example-design", "designer"]);
    serviceCommand(db, "service-create", ["example-review"]);
    serviceCommand(db, "service-drive", ["example-review", "reviewer"]);
    const design = svcCall(h, serviceCommand(db, "service-token", ["example-design"]).stdout ?? "");
    const review = svcCall(h, serviceCommand(db, "service-token", ["example-review"]).stdout ?? "");
    // Person A is in the design chat only; the review chat is the owner's
    const designChat = (await owner.post("/api/chats", { name: "acme page", users: [a.id], agents: [designer.id, writer.id] })).json.chat;
    const reviewChat = (await owner.post("/api/chats", { name: "acme review", agents: [reviewer.id] })).json.chat;

    // make a group, then get it again: the name is only for a new group
    const made = await design("POST", "/api/service/plan-groups", { key: "design:example-page", name: "Example page" });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    assert.equal(made.json.created, true);
    assert.match(made.json.group.id, /^pg_/);
    assert.deepEqual([made.json.group.key, made.json.group.name], ["design:example-page", "Example page"]);
    const again = await review("POST", "/api/service/plan-groups", { key: "design:example-page", name: "Another name" });
    assert.equal(again.status, 200);
    assert.deepEqual(again.json, { group: made.json.group, created: false }, "keys are one namespace: another service gets the same group");
    assert.equal((await design("POST", "/api/service/plan-groups", { key: "Design Page" })).status, 400);
    assert.equal((await design("POST", "/api/service/plan-groups", "not json")).status, 400);

    // a plan joins the group when it's posted
    const events: any[] = [];
    const listen = (e: any) => events.push(e);
    h.app.bus.on("event", listen);
    const drafted = await design("POST", `/api/service/chats/${designChat.id}/plans`, { agent: "designer", title: "Draft the page", steps: ["Draft"], planGroup: { key: "design:example-page" } });
    assert.equal(drafted.status, 201, JSON.stringify(drafted.json));
    assert.deepEqual(drafted.json.planGroup, made.json.group);
    assert.ok(events.some((e) => e.type === "plan_group" && e.chatId === designChat.id && e.groupId === made.json.group.id), "the plan's chat hears of it");

    // another service's plan, posted first and put in the group afterwards
    const reviewed = await review("POST", `/api/service/chats/${reviewChat.id}/plans`, { agent: "reviewer", title: "Review the page", steps: ["Review"] });
    assert.equal(reviewed.status, 201);
    assert.equal(reviewed.json.planGroup, undefined, "no group asked for: none");
    const joined = await review("POST", `/api/service/plans/${reviewed.json.plan.id}/plan-group`, { key: "design:example-page" });
    assert.equal(joined.status, 200, JSON.stringify(joined.json));
    assert.equal(joined.json.group.id, made.json.group.id);
    assert.equal(joined.json.created, false);
    h.app.bus.off("event", listen);

    // a new key makes its group on the way; a plan moves when it joins another
    const other = await design("POST", `/api/service/chats/${designChat.id}/plans`, { agent: "designer", title: "Another piece", steps: ["Step"], planGroup: { key: "study:example-study", name: "  Example   study " } });
    assert.equal(other.status, 201);
    assert.equal(other.json.planGroup.name, "Example study");
    const loose = await design("POST", `/api/service/chats/${designChat.id}/plans`, { agent: "designer", title: "Loose plan", steps: ["Step"] });

    // refusals: a bad group makes nothing; a plan the service can't see, or not its agent's
    const tasksBefore = (db.prepare("SELECT COUNT(*) AS n FROM tasks").get() as any).n;
    const bad = await design("POST", `/api/service/chats/${designChat.id}/plans`, { agent: "designer", title: "t", steps: ["s"], planGroup: { key: "" } });
    assert.equal(bad.status, 400);
    assert.match(bad.json.error, /key/);
    assert.equal((await design("POST", `/api/service/chats/${designChat.id}/plans`, { agent: "designer", title: "t", steps: ["s"], planGroup: "design:x" })).status, 400);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM tasks").get() as any).n, tasksBefore, "a refused plan makes nothing");
    assert.equal((await design("POST", `/api/service/plans/${reviewed.json.plan.id}/plan-group`, { key: "design:x" })).status, 404, "a plan in a chat it doesn't see");
    assert.equal((await design("POST", "/api/service/plans/plan_none/plan-group", { key: "design:x" })).status, 404);
    // the writer's own plan, in a chat the design service sees, by an agent it doesn't drive
    const svc = h.app.svc;
    const t = svc.createTask({ chatId: designChat.id, title: "Write", assigneeType: "agent", assigneeId: writer.id, planId: "plan_writer", createdBy: writer.id });
    svc.insertMessage({ chatId: designChat.id, authorType: "agent", authorId: writer.id, kind: "plan", body: "Writer's plan", meta: { planId: "plan_writer", steps: [t] } });
    assert.equal((await design("POST", "/api/service/plans/plan_writer/plan-group", { key: "design:x" })).status, 403);
    assert.equal((await design("POST", `/api/service/plans/${loose.json.plan.id}/plan-group`, { key: "Bad Key" })).status, 400);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM plan_groups WHERE key = 'design:x'").get() as any).n, 0, "a refused join makes no group");

    // the owner sees both plans of the group, and the newer group first
    const ownerBoard = (await owner.get("/api/board")).json;
    assert.deepEqual(
      ownerBoard.planGroups.map((g: any) => [g.name, new Set(g.plans)]),
      [
        ["Example study", new Set([other.json.plan.id])],
        ["Example page", new Set([reviewed.json.plan.id, drafted.json.plan.id])],
      ],
      "newest group first, with its plans",
    );
    for (const g of ownerBoard.planGroups) assert.deepEqual(g.plans, ownerBoard.options.plans.filter((p: string) => g.plans.includes(p)), "its plans in the menu's order, newest first");
    assert.ok(ownerBoard.options.plans.includes(loose.json.plan.id), "a plan in no group is still on the menu");

    // Person A sees only the plan of the chat they're in
    const aBoard = (await a.c.get("/api/board")).json;
    const page = aBoard.planGroups.find((g: any) => g.id === made.json.group.id);
    assert.deepEqual(page.plans, [drafted.json.plan.id], "only the plans they may see");
    assert.ok(!JSON.stringify(aBoard).includes(reviewed.json.plan.id), "nothing of the other plan");

    // filtering by the group: the tasks of its visible plans
    const filtered = (await a.c.get(`/api/board?group=${made.json.group.id}`)).json.tasks;
    assert.deepEqual(filtered.map((x: any) => x.planId), [drafted.json.plan.id]);
    const ownerFiltered = (await owner.get(`/api/board?group=${made.json.group.id}`)).json.tasks;
    assert.deepEqual(new Set(ownerFiltered.map((x: any) => x.planId)), new Set([drafted.json.plan.id, reviewed.json.plan.id]));

    // Person B sees none of the plans: no group, and filtering by it shows nothing
    const bBoard = (await b.c.get("/api/board")).json;
    assert.deepEqual(bBoard.planGroups, []);
    assert.deepEqual((await b.c.get(`/api/board?group=${made.json.group.id}`)).json.tasks, []);
  } finally {
    await h.close();
  }
});
