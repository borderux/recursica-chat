// SPDX-License-Identifier: AGPL-3.0-only
// The question card (server/src/taskcomments.ts, web/src/ui/questioncard.tsx): a question's title, each
// choice's description, the one choice the agent recommends with its reason, an answer in the person's
// own words; questions and answers kept out of the comment count; the waiting question on the task;
// roles left unlisted (server/src/workroles.ts); and who finished a task (server/src/taskfinished.ts).
// Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, Client, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { refusalText, setRolesOfPerson, shownRoles as serverShown, useWorkRoles, workRolesOf, parseWorkRoles } from "../server/src/workroles.ts";
import { setWorkRoles, shownRoles, whoMayAnswer } from "../web/src/workroles.ts";
import { finishedWords } from "../web/src/taskfinished.ts";

const svcCall = (h: Harness, t: string) => async (method: string, path: string, body?: unknown) => {
  const r = await fetch(h.url + path, {
    method,
    headers: { authorization: `Bearer ${t}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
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

const CHOICES = [
  { value: "auto", label: "Adjust at once", description: "The plan changes as soon as the shift is added." },
  { value: "ask", label: "Ask first", description: "The person confirms each change.", recommended: true, reason: "People asked to stay in control in the research." },
  { value: "open", label: "Leave it open", description: "The design goes on without deciding it." },
];

async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const ownerId = (await owner.get("/api/me")).json.user.id;
  const a = await person(h, owner, "Person A", "person-a@example.com");
  const b = await person(h, owner, "Person B", "person-b@example.com");
  const designer = await mockAgent(owner, "designer");
  const db = h.app.db;
  serviceCommand(db, "service-create", ["example-service"]);
  serviceCommand(db, "service-drive", ["example-service", "designer"]);
  const token = serviceCommand(db, "service-token", ["example-service"]).stdout ?? "";
  const service = svcCall(h, token);
  const chat = (await a.c.post("/api/chats", { name: "acme launch", users: [b.id, ownerId], agents: [designer.id] })).json.chat;
  const task = h.app.svc.createTask({ chatId: chat.id, title: "Answer the questions about Week plan", assigneeType: "agent", assigneeId: designer.id, createdBy: a.id });
  h.app.svc.updateTask(task.id, { status: "needs_you" });
  const ask = (body: unknown, tid = task.id) => service("POST", `/api/service/tasks/${tid}/comments`, body);
  return { owner, a, b, designer, service, chat, task, ask };
}

test("a question card: its title, descriptions, the recommended choice and its reason; the checks on each", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const r = await s.ask({ body: "Should the plan change when a shift is added at short notice?", choices: CHOICES, title: "Question about short-notice shifts", ownAnswer: true });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const q = r.json.comment;
    assert.equal(q.title, "Question about short-notice shifts");
    assert.equal(q.ownAnswer, true);
    assert.deepEqual(q.choices[1], { value: "ask", label: "Ask first", description: "The person confirms each change.", recommended: true, reason: "People asked to stay in control in the research." });
    assert.deepEqual(q.choices[0], { value: "auto", label: "Adjust at once", description: "The plan changes as soon as the shift is added." });

    // the task carries the question that waits, and its count leaves questions out
    const t = (await s.a.c.get("/api/tasks")).json.tasks.find((x: any) => x.id === s.task.id);
    assert.deepEqual(t.openQuestion, { id: q.id, title: "Question about short-notice shifts", roles: [], at: q.createdAt });
    assert.equal(t.commentCount, 0, "a question isn't a comment");
    assert.equal(t.finished, null, "open: not finished");

    const bad: [string, unknown][] = [
      ["two recommended", { body: "Which?", choices: [{ ...CHOICES[0], recommended: true, reason: "x" }, CHOICES[1]] }],
      ["recommended with no reason", { body: "Which?", choices: [{ value: "x", label: "X", recommended: true }, CHOICES[0]] }],
      ["a reason, not recommended", { body: "Which?", choices: [{ value: "x", label: "X", reason: "y" }, CHOICES[0]] }],
      ["a reason too long", { body: "Which?", choices: [{ value: "x", label: "X", recommended: true, reason: "r".repeat(201) }, CHOICES[0]] }],
      ["a description too long", { body: "Which?", choices: [{ value: "x", label: "X", description: "d".repeat(401) }, CHOICES[0]] }],
      ["the reserved value", { body: "Which?", choices: [{ value: "own", label: "Mine" }, CHOICES[0]] }],
      ["a title too long", { body: "Which?", choices: CHOICES, title: "t".repeat(121) }],
      ["a title on two lines", { body: "Which?", choices: CHOICES, title: "one\ntwo" }],
      ["a title without choices", { body: "A plain comment.", title: "Question about nothing" }],
      ["an own answer without choices", { body: "A plain comment.", ownAnswer: true }],
    ];
    for (const [why, body] of bad) assert.equal((await s.ask(body)).status, 400, why);
  } finally {
    await h.close();
  }
});

test("a question's details: kept with its lines, given back on the question; refused too long, as other than text, or without choices", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const details = "Check score 0.67. Rule: example-rule-loader.\nWhere: example-screen, line 12.";
    const r = await s.ask({ body: "Does the list show that it's loading?", choices: CHOICES, title: "Does the list show that it's loading?", details: `  ${details}\r\n` });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.comment.details, details, "trimmed, its lines kept");
    assert.equal((await s.ask({ body: "Which?", choices: CHOICES })).json.comment.details, undefined, "none given, none shown");
    assert.equal((await s.ask({ body: "Which?", choices: CHOICES, details: "   " })).json.comment.details, undefined, "blank is none");
    for (const [why, body] of [
      ["details too long", { body: "Which?", choices: CHOICES, details: "d".repeat(1001) }],
      ["details as other than text", { body: "Which?", choices: CHOICES, details: 3 }],
      ["details without choices", { body: "A plain comment.", details: "x" }],
    ] as [string, unknown][])
      assert.equal((await s.ask(body)).status, 400, why);
  } finally {
    await h.close();
  }
});

test("an answer in the person's own words: stored as the answer, the first counts, and the task moves on", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const plain = (await s.ask({ body: "Approve the brief?", choices: CHOICES.slice(0, 2) })).json.comment;
    assert.equal((await s.a.c.post(`/api/tasks/${s.task.id}/comments/${plain.id}/answer`, { text: "Something else" })).status, 400, "a question that takes no own answer");
    // answer the plain one, then a question that takes one waits
    assert.equal((await s.a.c.post(`/api/tasks/${s.task.id}/comments/${plain.id}/answer`, { choice: "ask" })).status, 201);
    h.app.svc.updateTask(s.task.id, { status: "needs_you" });
    const q = (await s.ask({ body: "Should the plan change?", choices: CHOICES, title: "Question about short-notice shifts", ownAnswer: true })).json.comment;
    assert.equal((await s.a.c.post(`/api/tasks/${s.task.id}/comments/${q.id}/answer`, { text: "   " })).status, 400, "an empty own answer");
    const r = await s.b.c.post(`/api/tasks/${s.task.id}/comments/${q.id}/answer`, { text: "Only for shifts over four hours." });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.comment.choice, "own");
    assert.equal(h.app.svc.task(s.task.id).status, "working", "the task moves on at once");
    assert.equal((await s.a.c.post(`/api/tasks/${s.task.id}/comments/${q.id}/answer`, { choice: "auto" })).status, 409, "the first answer counts");
    const read = (await s.service("GET", `/api/service/tasks/${s.task.id}/comments`)).json.comments.find((c: any) => c.id === q.id);
    assert.equal(read.answer.choice, "own");
    assert.equal(read.answer.text, "Only for shifts over four hours.", "the service reads the person's words");
    assert.equal(h.app.svc.task(s.task.id).commentCount, 0, "answers aren't comments either");
  } finally {
    await h.close();
  }
});

test("who finished a task: the person who approved it, the agent that finished it, the person who cancelled it", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const q = (await s.ask({ body: "Approve the brief?", choices: [{ value: "approve", label: "Approve" }, { value: "change", label: "Ask for a change", note: true }] })).json.comment;
    const ans = (await s.a.c.post(`/api/tasks/${s.task.id}/comments/${q.id}/answer`, { choice: "approve" })).json.comment;
    h.app.svc.updateTask(s.task.id, { status: "done" });
    assert.deepEqual(h.app.svc.task(s.task.id).finished, { how: "approved", by: { type: "user", id: s.a.id, name: "Person A" }, at: ans.createdAt });

    // the same choice under another name isn't an approval: the line says what the button said
    const step = h.app.svc.createTask({ chatId: s.chat.id, title: "Lay out the week", assigneeType: "agent", assigneeId: s.designer.id, createdBy: s.a.id });
    h.app.svc.updateTask(step.id, { status: "needs_you" });
    const go = (await s.ask({ body: "Go ahead with this layout?", choices: [{ value: "approve", label: "Go ahead" }, { value: "change", label: "Ask for a change", note: true }] }, step.id)).json.comment;
    const went = (await s.a.c.post(`/api/tasks/${step.id}/comments/${go.id}/answer`, { choice: "approve" })).json.comment;
    h.app.svc.updateTask(step.id, { status: "done" });
    const gone = h.app.svc.task(step.id).finished!;
    assert.deepEqual({ ...gone }, { how: "answered", pressed: "Go ahead", by: { type: "user", id: s.a.id, name: "Person A" }, at: went.createdAt });
    assert.equal(finishedWords({ how: "answered", pressed: "Go ahead", by: { type: "user", id: "u", name: "x" }, at: 0 }, "Person A"), "Go ahead, by Person A");

    // an agent's task with no question, done by the agent
    const work = h.app.svc.createTask({ chatId: s.chat.id, title: "Gather the inputs", assigneeType: "agent", assigneeId: s.designer.id, createdBy: s.a.id });
    h.app.svc.updateTask(work.id, { status: "done" });
    const done = h.app.svc.task(work.id);
    assert.deepEqual(done.finished, { how: "done", by: { type: "agent", id: s.designer.id, name: done.finished.by.name }, at: done.updatedAt });

    // a person cancels: by them; the service cancels: by the agent
    const other = h.app.svc.createTask({ chatId: s.chat.id, title: "Draft the map", assigneeType: "agent", assigneeId: s.designer.id, createdBy: s.a.id });
    assert.equal((await s.b.c.patch(`/api/tasks/${other.id}`, { status: "cancelled" })).status, 200);
    const c = h.app.svc.task(other.id).finished;
    assert.deepEqual([c.how, c.by.type, c.by.id], ["cancelled", "user", s.b.id]);
    const third = h.app.svc.createTask({ chatId: s.chat.id, title: "Draft the prototype", assigneeType: "agent", assigneeId: s.designer.id, createdBy: s.a.id });
    h.app.svc.updateTask(third.id, { status: "cancelled" });
    assert.deepEqual([h.app.svc.task(third.id).finished.how, h.app.svc.task(third.id).finished.by.type], ["cancelled", "agent"]);

    // a person's own task nobody else finished: nothing to say
    const mine = h.app.svc.createTask({ chatId: s.chat.id, title: "Book the room", assigneeType: "user", assigneeId: s.a.id, createdBy: s.a.id });
    h.app.svc.updateTask(mine.id, { status: "done" });
    assert.equal(h.app.svc.task(mine.id).finished, null);

    assert.equal(finishedWords({ how: "approved", by: { type: "user", id: "u", name: "x" }, at: 0 }, "Person A"), "Approved by Person A");
    assert.equal(finishedWords({ how: "done", by: { type: "agent", id: "a", name: "Designer" }, at: 0 }, "Designer"), "Done by Designer");
    assert.equal(finishedWords({ how: "cancelled", by: { type: "user", id: "u", name: "x" }, at: 0 }, "Person B"), "Canceled by Person B");
    assert.equal(finishedWords({ how: "answered", by: { type: "user", id: "u", name: "x" }, at: 0 }, "Person B"), "Answered by Person B");
  } finally {
    await h.close();
  }
});

test("unlisted roles: they answer like any role, but people never see them on a task", async () => {
  const roles = { roles: ["Role A", "Role B", "Everything"], newPeople: [], unlisted: ["Everything"] };
  assert.deepEqual(parseWorkRoles(roles).unlisted, ["Everything"]);
  assert.throws(() => parseWorkRoles({ roles: ["Role A"], unlisted: ["Role Z"] }), Error, "not on the list");
  assert.throws(() => parseWorkRoles({ roles: ["Role A"], unlisted: ["Role A", "Role A"] }), Error, "twice");
  assert.equal(parseWorkRoles({ roles: ["Role A"] }).unlisted, undefined, "none: absent");

  const h = await startApp();
  try {
    const s = await seed(h);
    useWorkRoles(h.app.db, parseWorkRoles(roles));
    setRolesOfPerson(h.app.db, s.a.id, ["Role A", "Everything"]);
    setRolesOfPerson(h.app.db, s.b.id, ["Role B"]);
    assert.deepEqual(serverShown(workRolesOf(h.app.db), ["Role A", "Everything"]), ["Role A"]);
    assert.deepEqual(serverShown(workRolesOf(h.app.db), ["Everything"]), ["Everything"], "all unlisted: shown");
    const q = (await s.ask({ body: "Approve?", choices: CHOICES.slice(0, 2), workRoles: ["Role A", "Everything"] })).json.comment;
    const t = (await s.a.c.get("/api/tasks")).json.tasks.find((x: any) => x.id === s.task.id);
    assert.deepEqual(t.openQuestion.roles, ["Role A"], "the task names only the listed role");
    const no = await s.b.c.post(`/api/tasks/${s.task.id}/comments/${q.id}/answer`, { choice: "ask" });
    assert.equal(no.status, 403);
    assert.equal(no.json.error, refusalText(["Role A"]), "the refusal names only the listed role");
    assert.equal(no.json.error.includes("Everything"), false);
    assert.deepEqual((await s.a.c.get("/api/work-roles")).json.workRoles.unlisted, ["Everything"]);
  } finally {
    await h.close();
  }

  // the web app hides them the same way
  setWorkRoles({ roles: roles.roles, unlisted: roles.unlisted });
  try {
    assert.deepEqual(shownRoles(["Role A", "Everything"]), ["Role A"]);
    assert.equal(whoMayAnswer(["Role A", "Everything"]), "a Role A");
    assert.equal(whoMayAnswer(["Everything", "Role B"]), "a Role B");
    assert.equal(whoMayAnswer([]), "");
  } finally {
    setWorkRoles(null);
  }
});
