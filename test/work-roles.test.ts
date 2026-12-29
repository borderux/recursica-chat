// SPDX-License-Identifier: AGPL-3.0-only
// Work roles (server/src/workroles.ts, web/src/workroles.ts): the install's file and its checks, off
// when unset or bad; the list for signed-in people and services only; new accounts' roles from any
// path; an admin sets a person's roles; services see them on a person's comments, answers and requests to
// a driven agent, and on the people of a chat they see; no role
// means no answers, and a question for some roles takes an answer only from a person who holds one; a
// question whose roles are gone takes none; delete-person removes the rows. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { startApp, setupOwner, mockAgent, Client, waitFor, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { applySeed } from "../server/src/hosting.ts";
import { deletePerson } from "../server/src/deleteperson.ts";
import { NO_ROLE_TEXT, goneText, loadWorkRoles, parseWorkRoles, refusalText, rolesOfPerson, senderRoles, useWorkRoles, workRolesOf } from "../server/src/workroles.ts";
import { mayAnswer, orList, rolesText, setWorkRoles, whoMayAnswer, workRolesList } from "../web/src/workroles.ts";
import { needsYouBox, openQuestion } from "../web/src/needsyou.ts";
import type { TaskComment } from "../web/src/api.ts";

const PASSWORD = "example-password-1";
const ROLES = { roles: ["Role A", "Reviewer", "Approver", "Everything"], newPeople: ["Everything"] };
const CHOICES = [
  { value: "go-ahead", label: "Go ahead" },
  { value: "stop", label: "Stop" },
];

const svcCall = (h: Harness, t: string) => async (method: string, path: string, body?: unknown) => {
  const r = await fetch(h.url + path, {
    method,
    headers: { authorization: `Bearer ${t}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  return { status: r.status, text, json: JSON.parse(text) };
};

async function addPerson(h: Harness, admin: Client, email: string, role = "member"): Promise<{ c: Client; id: string }> {
  const r = await admin.post("/api/users", { email, name: email.split("@")[0], password: PASSWORD, role });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const c = new Client(h.url);
  assert.equal((await c.post("/api/login", { email, password: PASSWORD })).status, 200);
  return { c, id: r.json.user.id };
}

/** The owner, three people in a chat with an agent a service drives, and the agent's task. */
async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const ownerId = (await owner.get("/api/me")).json.user.id;
  const a = await addPerson(h, owner, "person-a@example.com");
  const b = await addPerson(h, owner, "person-b@example.com");
  const admin = await addPerson(h, owner, "person-c@example.com", "admin");
  const designer = await mockAgent(owner, "designer");
  const db = h.app.db;
  serviceCommand(db, "service-create", ["example-service"]);
  serviceCommand(db, "service-drive", ["example-service", "designer"]);
  const token = serviceCommand(db, "service-token", ["example-service"]).stdout ?? "";
  const service = svcCall(h, token);
  const chat = (await a.c.post("/api/chats", { name: "acme launch", users: [b.id, admin.id, ownerId], agents: [designer.id] })).json.chat;
  const task = h.app.svc.createTask({ chatId: chat.id, title: "Draft the landing page", assigneeType: "agent", assigneeId: designer.id, createdBy: a.id });
  const ask = (extra: Record<string, unknown> = {}) => service("POST", `/api/service/tasks/${task.id}/comments`, { body: "Go ahead with the draft?", choices: CHOICES, ...extra });
  const answer = (who: Client, qid: string, choice = "go-ahead") => who.post(`/api/tasks/${task.id}/comments/${qid}/answer`, { choice });
  return { owner, ownerId, a, b, admin, designer, token, service, chat, task, ask, answer };
}

async function listen(url: string, headers: Record<string, string>, sockets: WebSocket[]): Promise<any[]> {
  const ws = new WebSocket(url, { headers });
  sockets.push(ws);
  const events: any[] = [];
  ws.on("message", (d) => events.push(JSON.parse(String(d))));
  await new Promise((r, j) => {
    ws.on("open", r);
    ws.on("error", j);
  });
  return events;
}

// ---------------------------------------------------------------- the file

test("the file: checked, and a bad or missing one turns the feature off with one log line", () => {
  assert.deepEqual(parseWorkRoles({ roles: ["Role A", "Reviewer"] }), { roles: ["Role A", "Reviewer"], newPeople: [] }, "newPeople is optional");
  assert.deepEqual(parseWorkRoles(ROLES), ROLES);
  assert.deepEqual(parseWorkRoles({ roles: ["Role A", "Reviewer"], newPeople: ["reviewer"] }).newPeople, ["Reviewer"], "newPeople matches ignoring case, in the list's spelling");
  assert.equal(parseWorkRoles({ roles: ["R".repeat(40)] }).roles[0].length, 40, "40 characters is fine");
  assert.equal(parseWorkRoles({ roles: Array.from({ length: 32 }, (_, i) => `Role ${i}`) }).roles.length, 32, "32 roles is fine");

  const bad: [string, unknown][] = [
    ["not an object", ["Role A"]],
    ["no roles", {}],
    ["roles not a list", { roles: "Role A" }],
    ["no names", { roles: [] }],
    ["33 names", { roles: Array.from({ length: 33 }, (_, i) => `Role ${i}`) }],
    ["an empty name", { roles: [""] }],
    ["41 characters", { roles: ["R".repeat(41)] }],
    ["a space at the end", { roles: ["Role A "] }],
    ["a control character", { roles: ["Role\nA"] }],
    ["not text", { roles: [5] }],
    ["twice, ignoring case", { roles: ["Reviewer", "reviewer"] }],
    ["newPeople not a list", { roles: ["Role A"], newPeople: "Role A" }],
    ["newPeople not on the list", { roles: ["Role A"], newPeople: ["Approver"] }],
    ["newPeople twice", { roles: ["Role A"], newPeople: ["Role A", "role a"] }],
    ["an unknown field", { roles: ["Role A"], new_people: [] }],
  ];
  for (const [why, raw] of bad) assert.throws(() => parseWorkRoles(raw), Error, why);

  const dir = mkdtempSync(join(tmpdir(), "cc-wr-"));
  try {
    const logs: string[] = [];
    const log = (l: string) => logs.push(l);
    assert.equal(loadWorkRoles({}, log), null, "unset: off");
    assert.equal(logs.length, 0, "unset logs nothing");
    const good = join(dir, "good.json");
    writeFileSync(good, JSON.stringify(ROLES));
    assert.deepEqual(loadWorkRoles({ CIRCLECHAT_WORK_ROLES_FILE: good }, log), ROLES);
    assert.equal(logs.length, 0);
    for (const [name, text] of [
      ["broken.json", "{ not json"],
      ["wrong.json", JSON.stringify({ roles: ["Role A"], newPeople: ["Approver"] })],
      ["missing.json", null],
    ] as const) {
      logs.length = 0;
      const f = join(dir, name);
      if (text !== null) writeFileSync(f, text);
      assert.equal(loadWorkRoles({ CIRCLECHAT_WORK_ROLES_FILE: f }, log), null, `${name}: off`);
      assert.equal(logs.length, 1, `${name}: one log line`);
      assert.match(logs[0], /^Work roles: .*work roles are off/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- off

test("off (no file): nothing new anywhere, and a question can't be for a role", async () => {
  const h = await startApp();
  try {
    assert.equal(workRolesOf(h.app.db), null);
    const s = await seed(h);
    const state = await s.a.c.get("/api/state");
    assert.equal("workRoles" in state.json, false, "no workRoles in the state");
    assert.deepEqual((await s.a.c.get("/api/work-roles")).json, { workRoles: null }, "people's route: null");
    assert.deepEqual((await s.service("GET", "/api/service/work-roles")).json, { workRoles: null }, "the service's route: null");
    const users = (await s.a.c.get("/api/users")).json.users as any[];
    assert.ok(users.length >= 4);
    for (const u of users) assert.equal("workRoles" in u, false, "no workRoles on a person");
    assert.equal((await s.owner.put(`/api/users/${s.a.id}/work-roles`, { workRoles: ["Role A"] })).status, 404, "the route answers 404");

    const plain = await s.ask();
    assert.equal(plain.status, 201, "a question with no roles, as before");
    assert.equal("workRoles" in plain.json.comment, false);
    assert.equal((await s.ask({ workRoles: [] })).status, 201, "an empty list is no roles");
    assert.equal((await s.ask({ workRoles: null })).status, 201, "null is no roles");
    const refused = await s.ask({ workRoles: ["Role A"] });
    assert.equal(refused.status, 400);
    assert.match(refused.json.error, /Work roles are off on this server/);

    // anyone in the chat answers, and the service sees no roles
    assert.equal((await s.answer(s.b.c, plain.json.comment.id)).status, 201);
    const got = await s.service("GET", `/api/service/tasks/${s.task.id}/comments`);
    assert.equal(got.text.includes("workRoles"), false, "no workRoles anywhere in the service's view");
    const n = (h.app.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'user_work_roles'").get() as any).n;
    assert.equal(n, 0, "no table made");
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------- new accounts

test("newPeople: the file's roles go to every new account, at setup, an admin's add and a seed file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cc-wr-"));
  const file = join(dir, "work-roles.json");
  writeFileSync(file, JSON.stringify(ROLES));
  process.env.CIRCLECHAT_WORK_ROLES_FILE = file;
  let h: Harness | undefined;
  let h2: Harness | undefined;
  try {
    h = await startApp(); // reads the file when the routes are built, before anyone signs up
    const owner = await setupOwner(h);
    const ownerId = (await owner.get("/api/me")).json.user.id;
    assert.deepEqual(rolesOfPerson(h.app.db, ownerId), ["Everything"], "setup");
    const a = await addPerson(h, owner, "person-a@example.com");
    assert.deepEqual(rolesOfPerson(h.app.db, a.id), ["Everything"], "an admin's add");
    const users = (await a.c.get("/api/users")).json.users as any[];
    assert.deepEqual(
      users.map((u) => u.workRoles),
      [["Everything"], ["Everything"]],
      "each person carries workRoles, and a person sees their own",
    );
    // the list: for signed-in people and services, never the public state
    assert.deepEqual((await a.c.get("/api/work-roles")).json, { workRoles: { roles: ROLES.roles, unlisted: [] } });
    assert.equal("workRoles" in (await a.c.get("/api/state")).json, false, "not in the state, signed in");
    const anon = new Client(h.url);
    assert.equal("workRoles" in (await anon.get("/api/state")).json, false, "not in the public state");
    assert.equal((await anon.get("/api/work-roles")).status, 401, "people's route needs a session");
    serviceCommand(h.app.db, "service-create", ["example-service"]);
    const token = serviceCommand(h.app.db, "service-token", ["example-service"]).stdout ?? "";
    assert.deepEqual((await svcCall(h, token)("GET", "/api/service/work-roles")).json, { workRoles: { roles: ROLES.roles, unlisted: [] } }, "the service's route");
    assert.equal((await fetch(`${h.url}/api/service/work-roles`)).status, 401, "the service's route needs a token");
    assert.equal((await fetch(`${h.url}/api/service/work-roles`, { headers: { cookie: a.c.cookie } })).status, 403, "a person's session isn't a token");

    // the file read before the routes: a seed file's owner gets them too
    h2 = await startApp();
    const r = applySeed(h2.app, { owner: { email: "person-b@example.com", name: "person-b", password: PASSWORD }, chat: "" });
    assert.deepEqual(rolesOfPerson(h2.app.db, r.ownerId), ["Everything"], "a seed file");

    // with no newPeople, a new account gets none
    useWorkRoles(h.app.db, { roles: ROLES.roles, newPeople: [] });
    const b = await addPerson(h, owner, "person-b@example.com");
    assert.deepEqual(rolesOfPerson(h.app.db, b.id), [], "none to give");
    assert.deepEqual((await owner.get("/api/users")).json.users.find((u: any) => u.id === b.id).workRoles, [], "on, with none: an empty list");
  } finally {
    delete process.env.CIRCLECHAT_WORK_ROLES_FILE;
    await h?.close();
    await h2?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- setting a person's roles

test("PUT /api/users/:id/work-roles: admins only, names on the list only, replacing what was there", async () => {
  const h = await startApp();
  try {
    useWorkRoles(h.app.db, { roles: ROLES.roles, newPeople: [] });
    const s = await seed(h);
    const put = (who: Client, id: string, body: unknown) => who.put(`/api/users/${id}/work-roles`, body);

    const builder = await addPerson(h, s.owner, "person-d@example.com", "builder");
    for (const who of [s.a.c, builder.c]) {
      const r = await put(who, s.b.id, { workRoles: ["Reviewer"] });
      assert.equal(r.status, 403, "not an admin");
      assert.equal(r.json.error, "Only admins can set a person's roles");
    }
    assert.equal((await put(s.a.c, s.a.id, { workRoles: ["Reviewer"] })).status, 403, "not even their own");

    const unknown = await put(s.admin.c, s.b.id, { workRoles: ["Reviewer", "Role Z"] });
    assert.equal(unknown.status, 400);
    assert.equal(unknown.json.error, `"Role Z" isn't a role on this server. The roles are: Role A, Reviewer, Approver, Everything.`);
    assert.deepEqual(rolesOfPerson(h.app.db, s.b.id), [], "nothing changed");
    for (const body of [{}, { workRoles: "Reviewer" }, { workRoles: [5] }, null]) assert.equal((await put(s.admin.c, s.b.id, body)).status, 400, JSON.stringify(body));
    assert.equal((await put(s.admin.c, "u_nobody", { workRoles: [] })).status, 404, "no such person");

    const set = await put(s.admin.c, s.b.id, { workRoles: ["approver", "Reviewer", "Reviewer"] });
    assert.equal(set.status, 200);
    assert.deepEqual(set.json.workRoles, ["Reviewer", "Approver"], "the list's order and spelling, once each");
    assert.deepEqual((await put(s.owner, s.ownerId, { workRoles: ["Role A"] })).json.workRoles, ["Role A"], "the owner sets their own");
    assert.deepEqual((await put(s.admin.c, s.b.id, { workRoles: ["Role A"] })).json.workRoles, ["Role A"], "replaces");
    assert.deepEqual((await s.b.c.get("/api/users")).json.users.find((u: any) => u.id === s.b.id).workRoles, ["Role A"], "the person sees their own");
    assert.deepEqual((await put(s.admin.c, s.b.id, { workRoles: [] })).json.workRoles, [], "an empty list clears");
    assert.equal((await s.owner.get("/api/me")).json.user.role, "owner", "the access rank is untouched");
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------- questions for roles

test("no role, no answers; a question for roles takes only a holder; each refusal has its plain reason; unknown names refused at post time", async () => {
  const h = await startApp();
  try {
    useWorkRoles(h.app.db, { roles: ROLES.roles, newPeople: [] });
    const s = await seed(h);
    await s.admin.c.put(`/api/users/${s.a.id}/work-roles`, { workRoles: ["Approver"] });
    await s.admin.c.put(`/api/users/${s.b.id}/work-roles`, { workRoles: ["Role A"] });

    // refused at post time
    const unknown = await s.ask({ workRoles: ["Reviewer", "Role Z", "Role Y"] });
    assert.equal(unknown.status, 400);
    assert.equal(unknown.json.error, `"Role Z", "Role Y" aren't roles on this server. The roles are: Role A, Reviewer, Approver, Everything.`);
    assert.equal((await s.ask({ workRoles: "Reviewer" })).status, 400, "not a list");
    const noChoices = await s.service("POST", `/api/service/tasks/${s.task.id}/comments`, { body: "A note", workRoles: ["Reviewer"] });
    assert.equal(noChoices.status, 400, "only on a question");
    assert.match(noChoices.json.error, /only on a question/);
    assert.equal(h.app.svc.task(s.task.id).openQuestions, 0, "nothing was posted");

    const asked = await s.ask({ workRoles: ["approver", "Reviewer"] });
    assert.equal(asked.status, 201);
    const q = asked.json.comment;
    assert.deepEqual(q.workRoles, ["Reviewer", "Approver"], "the list's order and spelling");
    const seen = (await s.b.c.get(`/api/tasks/${s.task.id}/comments`)).json.comments.find((x: any) => x.id === q.id);
    assert.deepEqual(seen.workRoles, ["Reviewer", "Approver"], "people's route carries the question's roles");

    const refused = await s.answer(s.b.c, q.id);
    assert.equal(refused.status, 403);
    assert.equal(refused.json.error, "This question is for a Reviewer or an Approver. An admin can give you a role on the People page.");
    const none = await s.answer(s.owner, q.id);
    assert.equal(none.status, 403, "the owner too: work roles aren't the access rank");
    assert.equal(none.json.error, "You have no role yet, so you can't answer questions. An admin can give you a role on the People page.");
    assert.equal(h.app.svc.task(s.task.id).openQuestions, 1, "still waiting");

    const ok = await s.answer(s.a.c, q.id);
    assert.equal(ok.status, 201, "a holder answers");
    assert.equal((await s.answer(s.b.c, q.id)).status, 409, "answered already comes first");

    // a question with no roles: anyone who holds a role, never a person with none
    const open = await s.ask();
    assert.equal("workRoles" in open.json.comment, false);
    for (const who of [s.owner, s.admin.c]) {
      const r = await s.answer(who, open.json.comment.id);
      assert.equal(r.status, 403, "no role, no answer");
      assert.equal(r.json.error, NO_ROLE_TEXT);
    }
    assert.equal((await s.answer(s.b.c, open.json.comment.id)).status, 201, "any role answers a question with none");

    assert.equal(refusalText(["Role A"]), "This question is for a Role A. An admin can give you a role on the People page.");
    assert.equal(refusalText(["Role A", "Reviewer", "Everything"]), "This question is for a Role A, a Reviewer or an Everything. An admin can give you a role on the People page.");
    assert.equal(goneText(["Approver"]), "This question is for Approver, a role no longer on this server, so no one can answer it.");
  } finally {
    await h.close();
  }
});

test("a choice kept for a message's writer: theirs with no role too, and nothing else of the question", async () => {
  const h = await startApp();
  try {
    useWorkRoles(h.app.db, { roles: ROLES.roles, newPeople: [] });
    const s = await seed(h);
    const m = (await s.b.c.post(`/api/chats/${s.chat.id}/messages`, { body: "the landing page needs work" })).json.message;
    const mine = (writerOf: unknown) => s.ask({ workRoles: ["Reviewer"], choices: [...CHOICES, { value: "neither", label: "Neither", writerOf }] });
    for (const wrong of ["m_none", 7, h.app.svc.insertMessage({ chatId: s.chat.id, authorType: "agent", authorId: s.designer.id, kind: "text", body: "hello", meta: {} }).id]) assert.equal((await mine(wrong)).status, 400);
    for (const more of [{ note: true }, { file: true }, { list: { label: "Project", button: "Add", empty: "Choose a project first", items: [{ value: "p1", label: "Example" }] }, said: "Added to {answer}" }, { field: { label: "Name", button: "Start", empty: "Enter a name first" }, said: "Started {answer}" }]) assert.equal((await s.ask({ workRoles: ["Reviewer"], choices: [...CHOICES, { value: "neither", label: "Neither", writerOf: m.id, ...more }] })).status, 400, "one press, with nothing else");
    const q = (await mine(m.id)).json.comment;
    assert.deepEqual(q.choices.map((c: any) => c.writer), [undefined, undefined, s.b.id]);
    assert.equal((await s.answer(s.b.c, q.id)).status, 403, "the rest stays with the roles");
    assert.equal((await s.answer(s.a.c, q.id, "neither")).status, 403, "somebody else, with no role");
    assert.equal((await s.answer(s.b.c, q.id, "neither")).status, 201);
  } finally {
    await h.close();
  }
});

test("services see a person's roles on author and answer.by, in routes and events; never on an agent, never for people", async () => {
  const h = await startApp();
  const sockets: WebSocket[] = [];
  try {
    useWorkRoles(h.app.db, { roles: ROLES.roles, newPeople: [] });
    const s = await seed(h);
    await s.admin.c.put(`/api/users/${s.a.id}/work-roles`, { workRoles: ["Reviewer", "Role A"] });
    const svcEvents = await listen(h.url.replace("http", "ws") + "/ws/service", { authorization: `Bearer ${s.token}` }, sockets);
    const peopleEvents = await listen(h.url.replace("http", "ws") + "/ws", { origin: h.url, cookie: s.b.c.cookie }, sockets);
    await waitFor(() => svcEvents.find((e) => e.type === "hello"), "the service's hello");

    const asked = await s.ask({ workRoles: ["Reviewer"] });
    assert.equal("workRoles" in asked.json.comment.author, false, "never on an agent");
    const qid = asked.json.comment.id;
    assert.equal((await s.answer(s.a.c, qid)).status, 201);
    assert.equal((await s.a.c.post(`/api/tasks/${s.task.id}/comments`, { body: "A note from a role holder" })).status, 201);
    assert.equal((await s.b.c.post(`/api/tasks/${s.task.id}/comments`, { body: "A note from someone with none" })).status, 201);

    const list = (await s.service("GET", `/api/service/tasks/${s.task.id}/comments`)).json.comments as any[];
    const q = list.find((x) => x.id === qid);
    assert.deepEqual(q.answer.by.workRoles, ["Role A", "Reviewer"], "on answer.by, in the list's order");
    assert.deepEqual(q.workRoles, ["Reviewer"], "the question's own roles");
    assert.equal("workRoles" in q.author, false, "never on an agent");
    assert.deepEqual(list.find((x) => x.answerTo === qid).author.workRoles, ["Role A", "Reviewer"], "on the answer's author");
    assert.deepEqual(list.find((x) => x.body === "A note from a role holder").author.workRoles, ["Role A", "Reviewer"]);
    assert.equal("workRoles" in list.find((x) => x.body === "A note from someone with none").author, false, "absent with none");

    const svcComments = await waitFor(() => {
      const xs = svcEvents.filter((e) => e.type === "task_comment");
      return xs.length >= 5 ? xs : null;
    }, "the service's task_comment events");
    assert.deepEqual(svcComments.find((e) => e.comment.id === qid && e.comment.answer).comment.answer.by.workRoles, ["Role A", "Reviewer"]);
    assert.deepEqual(svcComments.find((e) => e.comment.body === "A note from a role holder").comment.author.workRoles, ["Role A", "Reviewer"]);
    assert.equal(svcComments.some((e) => e.comment.author.type === "agent" && "workRoles" in e.comment.author), false, "never on an agent");

    const peopleComments = await waitFor(() => {
      const xs = peopleEvents.filter((e) => e.type === "task_comment");
      return xs.length >= 5 ? xs : null;
    }, "a person's task_comment events");
    for (const e of peopleComments) {
      assert.equal("workRoles" in e.comment.author, false, "people's socket: never on an author");
      if (e.comment.answer) assert.equal("workRoles" in e.comment.answer.by, false, "people's socket: never on answer.by");
    }
    const people = (await s.b.c.get(`/api/tasks/${s.task.id}/comments`)).json.comments as any[];
    assert.equal(people.some((x) => "workRoles" in x.author || (x.answer && "workRoles" in x.answer.by)), false, "people's route: never on an author");
  } finally {
    for (const ws of sockets) ws.terminate();
    await h.close();
  }
});

test("a request to a driven agent carries the person's roles on from, on the socket and in the routes; absent with none or off", async () => {
  const h = await startApp();
  const sockets: WebSocket[] = [];
  try {
    const db = h.app.db;
    useWorkRoles(db, { roles: ROLES.roles, newPeople: [] });
    const s = await seed(h);
    await s.admin.c.put(`/api/users/${s.a.id}/work-roles`, { workRoles: ["Reviewer", "Role A"] });
    const svcEvents = await listen(h.url.replace("http", "ws") + "/ws/service", { authorization: `Bearer ${s.token}` }, sockets);
    await waitFor(() => svcEvents.find((e) => e.type === "hello"), "the service's hello");

    await s.a.c.post(`/api/chats/${s.chat.id}/messages`, { body: "@designer approve the draft" });
    await s.b.c.post(`/api/chats/${s.chat.id}/messages`, { body: "@designer a request from someone with none" });
    const reqs = await waitFor(() => {
      const got = svcEvents.filter((e) => e.type === "service_request").map((e) => e.request);
      return got.length >= 2 ? got : null;
    }, "two requests");
    const fromA = reqs.find((r: any) => r.text === "@designer approve the draft");
    const fromB = reqs.find((r: any) => r.text === "@designer a request from someone with none");
    assert.deepEqual(fromA.from, { type: "user", handle: fromA.from.handle, workRoles: ["Role A", "Reviewer"] }, "on from, in the list's order");
    assert.ok(fromA.from.handle, "the handle is still there");
    assert.equal("workRoles" in fromB.from, false, "absent with none");

    const listed = (await s.service("GET", "/api/service/requests")).json.requests as any[];
    assert.deepEqual(listed.find((r) => r.id === fromA.id).from.workRoles, ["Role A", "Reviewer"], "in the list route");
    assert.equal("workRoles" in listed.find((r) => r.id === fromB.id).from, false);
    assert.deepEqual((await s.service("GET", `/api/service/requests/${fromA.id}`)).json.request.from.workRoles, ["Role A", "Reviewer"], "in the one-request route");

    // the roles held when the service reads the request
    await s.admin.c.put(`/api/users/${s.a.id}/work-roles`, { workRoles: ["Role A"] });
    assert.deepEqual((await s.service("GET", `/api/service/requests/${fromA.id}`)).json.request.from.workRoles, ["Role A"]);

    // never for an agent, a trigger or a service; nothing while off
    assert.deepEqual(senderRoles(db, "agent", s.designer.id), {});
    assert.deepEqual(senderRoles(db, "trigger", "nightly"), {});
    assert.deepEqual(senderRoles(db, "user", s.a.id), { workRoles: ["Role A"] });
    useWorkRoles(db, null);
    assert.deepEqual(senderRoles(db, "user", s.a.id), {});
    assert.equal("workRoles" in (await s.service("GET", `/api/service/requests/${fromA.id}`)).json.request.from, false, "off: absent");
  } finally {
    for (const ws of sockets) ws.terminate();
    await h.close();
  }
});

test("a chat a service sees: each person's roles, [] with none; people outside it not named; nothing while off", async () => {
  const h = await startApp();
  try {
    const db = h.app.db;
    useWorkRoles(db, { roles: ROLES.roles, newPeople: [] });
    const s = await seed(h);
    const outside = await addPerson(h, s.owner, "person-d@example.com");
    await s.admin.c.put(`/api/users/${s.a.id}/work-roles`, { workRoles: ["Reviewer", "Role A"] });
    await s.admin.c.put(`/api/users/${outside.id}/work-roles`, { workRoles: ["Approver"] });

    const members = async () => (await s.service("GET", `/api/service/chats/${s.chat.id}`)).json.chat.members as any[];
    const people = (list: any[]) => list.filter((m) => m.type === "user");
    const now = await members();
    assert.equal(people(now).length, 4, "the chat's four people");
    assert.deepEqual(people(now).filter((m) => m.workRoles.length).map((m) => m.workRoles), [["Role A", "Reviewer"]], "the one who holds some, in the list's order");
    assert.equal(people(now).filter((m) => m.workRoles.length === 0).length, 3, "[] for a person with none");
    assert.ok(people(now).every((m) => m.handle), "the handle is still there");
    assert.equal(now.some((m) => m.workRoles?.includes("Approver")), false, "nothing about a person outside the chat");
    assert.equal(now.some((m) => m.type === "agent" && "workRoles" in m), false, "never on an agent");
    const listed = ((await s.service("GET", "/api/service/chats")).json.chats as any[]).find((c) => c.id === s.chat.id);
    assert.deepEqual(listed.members, now, "the list route says the same");

    useWorkRoles(db, null);
    assert.equal((await members()).some((m) => "workRoles" in m), false, "off: absent");
  } finally {
    await h.close();
  }
});

test("a role taken out of the file is ignored, not deleted; a question whose roles are all gone takes no one", async () => {
  const h = await startApp();
  try {
    const db = h.app.db;
    useWorkRoles(db, { roles: ROLES.roles, newPeople: [] });
    const s = await seed(h);
    await s.admin.c.put(`/api/users/${s.a.id}/work-roles`, { workRoles: ["Reviewer", "Approver"] });
    await s.admin.c.put(`/api/users/${s.b.id}/work-roles`, { workRoles: ["Role A"] });
    const forApprover = (await s.ask({ workRoles: ["Approver"] })).json.comment;
    const forBoth = (await s.ask({ workRoles: ["Approver", "Reviewer"] })).json.comment;

    useWorkRoles(db, { roles: ["Role A", "Reviewer", "Everything"], newPeople: [] });
    assert.deepEqual((await s.a.c.get("/api/users")).json.users.find((u: any) => u.id === s.a.id).workRoles, ["Reviewer"], "not shown");
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM user_work_roles WHERE user_id = ? AND role = 'Approver'").get(s.a.id) as any).n, 1, "kept in the table");
    const comments = (await s.b.c.get(`/api/tasks/${s.task.id}/comments`)).json.comments as any[];
    assert.equal("workRoles" in comments.find((x) => x.id === forApprover.id), false, "a role no longer on the list isn't shown");
    assert.deepEqual(comments.find((x) => x.id === forBoth.id).workRoles, ["Reviewer"]);
    for (const who of [s.a.c, s.b.c]) {
      const gone = await s.answer(who, forApprover.id);
      assert.equal(gone.status, 403, "a question whose roles are all gone takes no one, not even a past holder");
      assert.equal(gone.json.error, "This question is for Approver, a role no longer on this server, so no one can answer it.");
    }
    const refused = await s.answer(s.b.c, forBoth.id);
    assert.equal(refused.status, 403);
    assert.equal(refused.json.error, "This question is for a Reviewer. An admin can give you a role on the People page.", "the reason names only roles on the list");
    assert.equal((await s.admin.c.put(`/api/users/${s.b.id}/work-roles`, { workRoles: ["Approver"] })).status, 400, "can't be given");

    // setting roles leaves the one off the list alone
    await s.admin.c.put(`/api/users/${s.a.id}/work-roles`, { workRoles: [] });
    assert.deepEqual(rolesOfPerson(db, s.a.id), []);
    useWorkRoles(db, { roles: ROLES.roles, newPeople: [] });
    assert.deepEqual(rolesOfPerson(db, s.a.id), ["Approver"], "back when it returns to the file");

    // the feature off: a question with roles takes no one; one with none takes anyone, as before; nothing shows
    useWorkRoles(db, null);
    const off = await s.answer(s.a.c, forBoth.id);
    assert.equal(off.status, 403);
    assert.equal(off.json.error, "This question is for Reviewer or Approver, roles no longer on this server, so no one can answer it.");
    const plain = (await s.ask()).json.comment;
    assert.equal((await s.answer(s.owner, plain.id)).status, 201, "off: a question with no roles takes anyone");
    assert.equal((await s.a.c.get(`/api/tasks/${s.task.id}/comments`)).json.comments.some((x: any) => "workRoles" in x), false);
  } finally {
    await h.close();
  }
});

test("delete-person removes the person's work roles", async () => {
  const h = await startApp();
  try {
    const db = h.app.db;
    useWorkRoles(db, { roles: ROLES.roles, newPeople: ["Everything"] });
    const owner = await setupOwner(h);
    const a = await addPerson(h, owner, "person-a@example.com");
    await owner.put(`/api/users/${a.id}/work-roles`, { workRoles: ["Reviewer", "Everything"] });
    assert.equal((await owner.post(`/api/users/${a.id}/deactivate`, {})).status, 200);
    const lines = deletePerson(db, "person-a@example.com");
    assert.match(lines[0], /work roles \(2\)/);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM user_work_roles WHERE user_id = ?").get(a.id) as any).n, 0);
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------- the web app's side

test("the web app: the list from the state, the For line, who may answer, and the yellow box", () => {
  setWorkRoles(undefined);
  assert.equal(workRolesList(), null, "absent: off");
  setWorkRoles({ roles: ["Role A", "Reviewer"] });
  assert.deepEqual(workRolesList(), ["Role A", "Reviewer"]);
  setWorkRoles(null);

  assert.equal(orList(["Role A"]), "Role A");
  assert.equal(orList(["Role A", "Reviewer", "Approver"]), "Role A, Reviewer or Approver");
  assert.equal(rolesText([]), "No roles");
  assert.equal(rolesText(["Role A", "Reviewer"]), "Role A, Reviewer");

  const forReviewer = { workRoles: ["Reviewer", "Approver"] };
  assert.equal(mayAnswer(forReviewer, ["reviewer"]), true, "a holder, ignoring case");
  assert.equal(mayAnswer(forReviewer, ["Role A"]), false);
  assert.equal(mayAnswer(forReviewer, []), false);
  assert.equal(mayAnswer(forReviewer, null), true, "off, or not known: the server decides");
  assert.equal(mayAnswer({}, ["Role A"]), true, "no roles on the question: anyone with a role");
  assert.equal(mayAnswer({}, []), false, "no role: no answers");
  assert.equal(mayAnswer({}, null), true, "off: as before");
  assert.equal(whoMayAnswer(forReviewer.workRoles), "a Reviewer or an Approver");
  assert.equal(whoMayAnswer(undefined), "");

  const designer = { type: "agent" as const, id: "a_designer", name: "Designer" };
  const q = (id: string, workRoles?: string[]): TaskComment => ({ id, taskId: "t1", author: designer, body: "Go ahead?", createdAt: 1, deleted: false, choices: CHOICES, answer: null, ...(workRoles ? { workRoles } : {}) });
  const notMine = q("q1", ["Reviewer"]);
  const mine = q("q2", ["Role A"]);
  const may = (c: TaskComment) => mayAnswer(c, ["Role A"]);
  assert.equal(openQuestion([notMine, mine], may), mine, "one this person may answer comes first");
  assert.equal(openQuestion([notMine], may), notMine, "else the oldest waiting");
  assert.equal(openQuestion([notMine, mine]), notMine, "no roles given: the oldest, as before");
  assert.deepEqual(needsYouBox([notMine, mine], may), { question: mine });
});
