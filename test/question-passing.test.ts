// SPDX-License-Identifier: AGPL-3.0-only
// A question passed on to somebody else (server/src/questionpassing.ts, web/src/questionpassing.ts): to a role
// or a person in the chat; to somebody outside it only by a person who may add them, checked again at the click;
// open for a role nobody has; never both answered and passed on; only this server's own accounts are listed,
// and no agent or service sees who is outside its chats. A question for one person takes only their answer.
// Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, Client, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { setRolesOfPerson, useWorkRoles } from "../server/src/workroles.ts";
import { taskCommentTools } from "../server/src/taskcomments.ts";
import { closedLead, closedWords } from "../web/src/questionclosed.ts";
import { passedTo, roleLine, roleTitle } from "../web/src/questionpassing.ts";
import { mayAnswer } from "../web/src/workroles.ts";

const PASSWORD = "example-password-1";
const ROLES = ["Designer", "Developer", "Builder", "Reviewer"];
const CHOICES = [
  { value: "toast", label: "Show a toast", recommended: true, reason: "It keeps people on the page." },
  { value: "page", label: "Open a page" },
];
const PASS_ON = {
  label: "Ask someone else",
  to: [
    { value: "developer", label: "Developer", workRoles: ["developer", "Builder"], expected: true },
    { value: "reviewer", label: "Reviewer", workRoles: ["Reviewer"] },
    { value: "legal", label: "Legal", workRoles: ["Legal"] },
  ],
};

/** Person A and Person B in a chat with the designer agent; Person C and Person D aren't in it. */
async function seed(h: Harness, prefix = "person") {
  const owner = await setupOwner(h);
  const db = h.app.db;
  useWorkRoles(db, { roles: ROLES, newPeople: [] });
  const person = async (letter: string, ...roles: string[]) => {
    const email = `${prefix}-${letter}@example.com`;
    const r = await owner.post("/api/users", { email, name: `${prefix} ${letter}`, password: PASSWORD, role: "member" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const c = new Client(h.url);
    assert.equal((await c.post("/api/login", { email, password: PASSWORD })).status, 200);
    setRolesOfPerson(db, r.json.user.id, roles);
    return { c, id: r.json.user.id as string };
  };
  const a = await person("a", "Designer");
  const b = await person("b", "Builder");
  const c = await person("c", "Reviewer");
  const d = await person("d");
  const designer = await mockAgent(owner, "designer");
  serviceCommand(db, "service-create", ["example-service"]);
  serviceCommand(db, "service-drive", ["example-service", "designer"]);
  const token = serviceCommand(db, "service-token", ["example-service"]).stdout ?? "";
  const service = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: r.status, text, json };
  };
  const chat = (await a.c.post("/api/chats", { name: "acme launch", users: [b.id], agents: [designer.id] })).json.chat;
  const task = h.app.svc.createTask({ chatId: chat.id, title: "Design the order page", assigneeType: "agent", assigneeId: designer.id, createdBy: designer.id });
  h.app.svc.updateTask(task.id, { status: "working" });
  const at = `/api/service/tasks/${task.id}/comments`;
  const post = (extra: Record<string, unknown> = {}) => service("POST", at, { body: "How does saving show?", title: "How does saving show?", choices: CHOICES, passOn: PASS_ON, ...extra });
  const ask = async (extra: Record<string, unknown> = {}) => {
    const r = await post(extra);
    assert.equal(r.status, 201, r.text);
    return r.json.comment.id as string;
  };
  const path = (id: string) => `/api/tasks/${task.id}/comments/${id}`;
  const list = (who: Client, id: string) => who.get(`${path(id)}/pass-on`);
  const pass = (who: Client, id: string, body: unknown) => who.post(`${path(id)}/pass-on`, body);
  const answer = (who: Client, id: string, choice = "toast") => who.post(`${path(id)}/answer`, { choice });
  const read = async (id: string) => ((await service("GET", at)).json.comments as any[]).find((x) => x.id === id);
  const inChat = (id: string) => h.app.svc.isMember(chat.id, "user", id);
  return { h, db, owner, a, b, c, d, designer, service, chat, task, at, post, ask, path, list, pass, answer, read, inChat };
}
type Seed = Awaited<ReturnType<typeof seed>>;
const withApp = async (f: (s: Seed) => Promise<void>) => {
  const h = await startApp();
  try {
    await f(await seed(h));
  } finally {
    await h.close();
  }
};
const ids = (l: { id: string }[]) => l.map((x) => x.id);

test("the list: who in the chat has each role; people outside it only for a role nobody here has, and by name", () =>
  withApp(async (s) => {
    assert.equal((await s.service("GET", "/api/service/features")).json.questionPassing, true);
    const id = await s.ask();
    const r = await s.list(s.a.c, id);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.mayAdd, true);
    const [developer, reviewer, legal] = r.json.roles;
    assert.deepEqual([developer.label, developer.expected, ids(developer.here), developer.outside], ["Developer", true, [s.b.id], []], "any of the role's work roles counts");
    assert.deepEqual([ids(reviewer.here), ids(reviewer.outside)], [[], [s.c.id]]);
    assert.deepEqual([legal.here, legal.outside], [[], []], "a role this server doesn't have: nobody");
    assert.deepEqual(ids(r.json.people.here), [s.b.id], "never the person asking");
    assert.ok(ids(r.json.people.outside).includes(s.d.id));
    assert.equal(r.json.people.outside.find((p: any) => p.id === s.d.id).canAnswer, false);
    assert.deepEqual(Object.keys(r.json.people.here[0]).sort(), ["canAnswer", "handle", "id", "name"], "no address");
    // who isn't in the chat sees nothing of it
    assert.equal((await s.list(s.c.c, id)).status, 404);
  }));

test("passed on to a role in the chat: it isn't an answer, it ends the question once, and the service reads who has it now", () =>
  withApp(async (s) => {
    const id = await s.ask();
    assert.equal(s.h.app.svc.task(s.task.id).status, "needs_you");
    const r = await s.pass(s.a.c, id, { to: "developer" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const q = await s.read(id);
    assert.equal(q.answer, null);
    assert.deepEqual([q.passedOn.by.id, q.passedOn.to, ids(q.passedOn.people), "added" in q.passedOn], [s.a.id, { value: "developer", label: "Developer" }, [s.b.id], false]);
    assert.deepEqual(q.closed, { at: q.passedOn.at, passedOn: true });
    const t = s.h.app.svc.task(s.task.id);
    assert.deepEqual([t.status, t.openQuestions, t.openQuestion], ["working", 0, null]);
    // once, and no answer after it
    assert.equal((await s.pass(s.a.c, id, { to: "reviewer" })).status, 409);
    const late = await s.answer(s.b.c, id);
    assert.deepEqual([late.status, late.json.error], [409, "This question was passed on by person a, so it takes no answer here."]);
    assert.equal(passedTo(q), "Passed on to person b (Developer)");
    assert.equal(closedWords(q), "Passed on to person b (Developer).");
    // the service goes on for now, once: the card says so, and never that nobody answered
    assert.equal((await s.service("POST", `${s.at}/${id}/close`, { choice: "toast" })).status, 200);
    assert.equal((await s.service("POST", `${s.at}/${id}/close`, { choice: "page" })).status, 200);
    const went = await s.read(id);
    assert.deepEqual([went.closed.choice, went.closed.passedOn], ["toast", true], "the first stays");
    assert.equal(closedWords(went), 'Passed on to person b (Developer). Until there\'s an answer, the choice marked "For now" is used.');
    assert.equal(closedLead(went), "How does saving show? For now: Show a toast. Passed on to person b (Developer)");
    const tool = taskCommentTools(s.h.app).find((x) => x.name === "task_comments")!;
    const said = String(await tool.run({ task_id: s.task.id }, { agent: s.h.app.svc.agent(s.designer.id) } as any));
    assert.match(said, /passed on to @person-b; toast was taken for now/);
    assert.doesNotMatch(said, /nobody answered/);
  }));

test("nobody in the chat has the role: it's open for that role, and nobody is added", () =>
  withApp(async (s) => {
    for (const to of ["reviewer", "legal"]) {
      const id = await s.ask();
      assert.equal((await s.pass(s.a.c, id, { to })).status, 200);
      const q = await s.read(id);
      assert.deepEqual(q.passedOn.people, []);
      assert.match(closedWords(q), /^Open for the role (Reviewer|Legal)\.$/);
    }
    assert.equal(s.inChat(s.c.id), false);
  }));

test("a person outside the chat is added with one click, the chat's own way, and then has the question", () =>
  withApp(async (s) => {
    const events: any[] = [];
    s.h.app.bus.on("event", (e: any) => events.push(e));
    // an earlier message that named them waits for them, as for anyone added
    const handle = (await s.list(s.a.c, await s.ask())).json.roles[1].outside[0].handle;
    const sent = (await s.a.c.post(`/api/chats/${s.chat.id}/messages`, { body: `@${handle} please look` })).json.message;
    const id = await s.ask();
    assert.equal((await s.pass(s.a.c, id, { to: "reviewer", person: s.c.id })).status, 400, "not without add");
    assert.equal(s.inChat(s.c.id), false);
    events.length = 0;
    const r = await s.pass(s.a.c, id, { to: "reviewer", person: s.c.id, add: true });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(s.inChat(s.c.id), true);
    const q = await s.read(id);
    assert.deepEqual([ids(q.passedOn.people), q.passedOn.added], [[s.c.id], true]);
    const order = events.map((e) => e.type);
    assert.ok(order.indexOf("chat") >= 0 && order.indexOf("chat") < order.indexOf("task_comment"), `in the chat first: ${order.join(", ")}`);
    const still = (await s.a.c.get(`/api/chats/${s.chat.id}/messages`)).json.messages.find((m: any) => m.id === sent.id);
    assert.ok(!still.meta?.notInChat?.length, "their waiting mention was handed over");
    assert.equal((await s.c.c.get(`/api/tasks/${s.task.id}/comments`)).status, 200, "they see the chat's work now");
  }));

test("the right to add is checked again at the click: refused, nobody is added and the question stays open", () =>
  withApp(async (s) => {
    const id = await s.ask();
    assert.equal((await s.list(s.a.c, id)).json.mayAdd, true, "the list was read while they could");
    s.db.prepare("UPDATE chats SET kind = 'dm' WHERE id = ?").run(s.chat.id);
    const now = (await s.list(s.a.c, id)).json;
    assert.deepEqual([now.mayAdd, now.people.outside, now.roles[1].outside], [false, [], []], "and the list shows nobody outside");
    assert.equal(roleLine(now.roles[1], now.mayAdd), "Nobody in this chat has this role", "never that nobody has it: they just can't see who does");
    const r = await s.pass(s.a.c, id, { person: s.c.id, add: true });
    assert.deepEqual([r.status, r.json.error], [403, "You can't add people to this chat"]);
    assert.equal(s.inChat(s.c.id), false);
    assert.equal((await s.read(id)).passedOn, undefined);
    s.db.prepare("UPDATE chats SET kind = 'group' WHERE id = ?").run(s.chat.id);
    // taken out of the chat since: they see none of it
    s.h.app.svc.removeMember(s.chat.id, "user", s.a.id);
    assert.equal((await s.pass(s.a.c, id, { person: s.c.id, add: true })).status, 404);
    assert.equal(s.inChat(s.c.id), false);
  }));

test("an answer first: the passing is refused and nobody is added", () =>
  withApp(async (s) => {
    const id = await s.ask();
    assert.equal((await s.answer(s.b.c, id)).status, 201);
    assert.equal((await s.pass(s.a.c, id, { to: "reviewer", person: s.c.id, add: true })).status, 409);
    assert.equal(s.inChat(s.c.id), false);
    const q = await s.read(id);
    assert.deepEqual([q.answer.choice, q.passedOn, q.closed], ["toast", undefined, undefined]);
  }));

test("the person asking is the only one with the role: nobody else has it, and they aren't in the list", () =>
  withApp(async (s) => {
    const id = await s.ask();
    const list = async () => (await s.list(s.b.c, id)).json;
    const alone = await list();
    assert.deepEqual([alone.roles[0].you, alone.roles[0].here, alone.roles[1].you], [true, [], undefined]);
    assert.equal(roleLine(alone.roles[0], alone.mayAdd), "Nobody else has this role yet");
    setRolesOfPerson(s.db, s.d.id, ["Developer"]);
    const more = await list();
    assert.deepEqual(ids(more.roles[0].outside), [s.d.id]);
    assert.equal(roleLine(more.roles[0], more.mayAdd), "Nobody else in this chat has this role");
  }));

test("one person by name: in the chat, or added; never one without a role, turned off, or the person asking", () =>
  withApp(async (s) => {
    const first = await s.ask();
    assert.equal((await s.pass(s.a.c, first, { person: s.b.id })).status, 200);
    const q = await s.read(first);
    assert.deepEqual([q.passedOn.to, ids(q.passedOn.people)], [undefined, [s.b.id]]);
    assert.equal(passedTo(q), "Passed on to person b");
    const id = await s.ask();
    const none = await s.pass(s.a.c, id, { person: s.d.id, add: true });
    assert.equal(none.status, 400);
    assert.match(none.json.error, /has no role yet/);
    assert.equal((await s.pass(s.a.c, id, { person: s.a.id })).status, 404);
    assert.equal((await s.pass(s.a.c, id, { to: "reviewer", person: s.b.id })).status, 400, "not a holder of that role");
    assert.equal((await s.owner.post(`/api/users/${s.c.id}/deactivate`, {})).status, 200);
    assert.ok(!ids((await s.list(s.a.c, id)).json.people.outside).includes(s.c.id));
    assert.equal((await s.pass(s.a.c, id, { person: s.c.id, add: true })).status, 404);
    assert.equal((await s.pass(s.a.c, id, { person: s.c.id, add: true, to: "reviewer" })).status, 404);
    for (const bad of [{}, { to: "nobody" }, { to: "developer", add: true }, { person: s.b.id, add: "yes" }]) assert.equal((await s.pass(s.a.c, id, bad)).status, 400, JSON.stringify(bad));
    assert.equal((await s.read(id)).passedOn, undefined);
    assert.deepEqual([s.inChat(s.c.id), s.inChat(s.d.id)], [false, false]);
  }));

test("only a person who may answer passes a question on", () =>
  withApp(async (s) => {
    const id = await s.ask({ workRoles: ["Designer"] });
    assert.equal((await s.list(s.b.c, id)).status, 403);
    assert.equal((await s.pass(s.b.c, id, { person: s.a.id })).status, 403);
    assert.equal((await s.pass(s.a.c, id, { to: "developer" })).status, 200);
    const plain = await s.ask({ passOn: undefined });
    assert.equal((await s.list(s.a.c, plain)).status, 400);
    assert.equal((await s.pass(s.a.c, plain, { to: "developer" })).status, 400);
  }));

test("a question for one person: only they may answer it, and the task names them", () =>
  withApp(async (s) => {
    const id = await s.ask({ passOn: undefined, forPerson: s.b.id });
    const q = await s.read(id);
    assert.equal(q.forPerson.id, s.b.id);
    assert.deepEqual(s.h.app.svc.task(s.task.id).openQuestion.person, { id: s.b.id, name: "person b" });
    const no = await s.answer(s.a.c, id);
    assert.deepEqual([no.status, no.json.error], [403, "This question is for person b."]);
    assert.deepEqual([mayAnswer(q, ["Designer"], s.a.id), mayAnswer(q, ["Builder"], s.b.id), mayAnswer(q, [], s.b.id)], [false, true, false]);
    assert.equal((await s.answer(s.b.c, id)).status, 201);
    for (const [extra, why] of [
      [{ forPerson: s.c.id }, /in the task's chat/],
      [{ forPerson: s.b.id, workRoles: ["Designer"] }, /not both/],
      [{ forPerson: s.b.id, choices: undefined, title: undefined, passOn: undefined }, /for a question/],
    ] as const) {
      const r = await s.post(extra);
      assert.equal(r.status, 400, r.text);
      assert.match(r.json.error, why);
    }
  }));

test("what a service may ask: its words and its list, checked; never on an approval", () =>
  withApp(async (s) => {
    const role = PASS_ON.to[0];
    for (const [passOn, why] of [
      [{ to: [role] }, /label/],
      [{ label: "x".repeat(41), to: [role] }, /label/],
      [{ label: "Ask", to: [] }, /1 to 12 roles/],
      [{ label: "Ask", to: [role, role] }, /used twice/],
      [{ label: "Ask", to: [role, { ...PASS_ON.to[1], expected: true }] }, /at most one/],
      [{ label: "Ask", to: [{ ...role, workRoles: [] }] }, /workRoles/],
      ["Ask", /passOn is/],
    ] as const) {
      const r = await s.post({ passOn });
      assert.equal(r.status, 400, JSON.stringify(passOn));
      assert.match(r.json.error, why);
    }
    const approval = await s.post({ choices: [{ value: "approve", label: "Approve" }, { value: "change", label: "Ask for a change" }] });
    assert.deepEqual([approval.status, /approval can't be passed on/.test(approval.json.error)], [400, true]);
  }));

test("no service and no agent learns who is outside the chat", () =>
  withApp(async (s) => {
    const id = await s.ask();
    assert.notEqual((await s.service("GET", `${s.path(id)}/pass-on`)).status, 200);
    assert.equal((await s.service("GET", `${s.at}/${id}/pass-on`)).status, 404);
    assert.equal((await s.pass(s.a.c, id, { to: "reviewer" })).status, 200);
    for (const path of [s.at, "/api/service/chats", `/api/service/chats/${s.chat.id}`]) {
      const { text } = await s.service("GET", path);
      for (const p of [s.c, s.d]) assert.ok(!text.includes(p.id), path);
      assert.doesNotMatch(text, /person.c|person.d/i, path);
    }
  }));

test("two servers: each lists only the people who have an account on it", async () => {
  const [one, two] = [await startApp(), await startApp()];
  try {
    const [s, other] = [await seed(one, "person"), await seed(two, "guest")];
    for (const [x, mine, theirs] of [[s, "person", "guest"], [other, "guest", "person"]] as const) {
      const text = JSON.stringify((await x.list(x.a.c, await x.ask())).json);
      assert.ok(text.includes(`${mine} c`) && text.includes(`${mine} d`));
      assert.ok(!text.includes(`${theirs} `), `${mine}'s server names nobody of the other`);
    }
    // an id of the other server is nobody here
    const id = await s.ask();
    assert.equal((await s.pass(s.a.c, id, { person: other.c.id, add: true })).status, 404);
    assert.equal(s.inChat(other.c.id), false);
  } finally {
    await one.close();
    await two.close();
  }
});

test("the words beside a role", () => {
  const p = (name: string) => ({ id: name, name, handle: name, canAnswer: true });
  assert.equal(roleLine({ here: [p("Person A"), p("Person B")], outside: [] }, true), "Person A and Person B");
  assert.equal(roleLine({ here: [], outside: [p("Person C")] }, true), "Nobody in this chat has this role");
  assert.equal(roleLine({ here: [], outside: [] }, true), "Nobody has this role yet");
  assert.equal(roleLine({ here: [], outside: [] }, false), "Nobody in this chat has this role");
  assert.equal(roleLine({ here: [], outside: [], you: true }, true), "Nobody else has this role yet");
  assert.equal(roleLine({ here: [], outside: [], you: true }, false), "Nobody else in this chat has this role");
  assert.deepEqual([roleTitle({ label: "Reviewer" }), roleTitle({ label: "Reviewer", you: true })], ["Nobody in this chat has the role Reviewer", "Nobody else in this chat has the role Reviewer"]);
});
