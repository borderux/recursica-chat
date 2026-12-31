// SPDX-License-Identifier: AGPL-3.0-only
// What an agent decided by itself, on its question's card (server/src/decidedlist.ts, web/src/decidedlist.ts), who may
// change a goal's number (server/src/tasknumbers.ts), and the newer file of a result (server/src/taskresults.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startApp, setupOwner, mockAgent, Client } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { useWorkRoles } from "../server/src/workroles.ts";
import { aboutLine } from "../server/src/aboutline.ts";
import { afterAll, writeLine } from "../web/src/writeto.ts";
import { decidedGroups } from "../web/src/decidedlist.ts";

const PASSWORD = "example-password-1";
const PNG = Buffer.from("89504e470d0a1a0a0000000d494844520000002800000014080200000000000000", "hex");
const APPROVE = { value: "approve", label: "Approve" };
const CHANGE = { value: "change", label: "Ask for a change", note: true };
const LINE = { id: "look:all:font", group: "The whole app", label: "Font of the buttons", value: "Lato" };

async function seed() {
  const h = await startApp();
  const owner = await setupOwner(h);
  const designer = await mockAgent(owner, "designer");
  serviceCommand(h.app.db, "service-create", ["example-service"]);
  serviceCommand(h.app.db, "service-drive", ["example-service", "designer"]);
  const token = serviceCommand(h.app.db, "service-token", ["example-service"]).stdout ?? "";
  const service = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  const person = async (email: string) => {
    const id = (await owner.post("/api/users", { email, name: email.split("@")[0], password: PASSWORD, role: "member" })).json.user.id as string;
    const c = new Client(h.url);
    await c.post("/api/login", { email, password: PASSWORD });
    return { c, id };
  };
  const a = await person("person-a@example.com"), b = await person("person-b@example.com");
  const chat = (await owner.post("/api/chats", { name: "acme launch", agents: [designer.id], users: [a.id, b.id] })).json.chat;
  const make = (title: string, chatId = chat.id) => h.app.svc.createTask({ chatId, title, assigneeType: "agent", assigneeId: designer.id, createdBy: designer.id }).id as string;
  const ask = (task: string, body: object) => service("POST", `/api/service/tasks/${task}/comments`, { title: "Is this design ready?", body: "Is this design ready?", choices: [APPROVE, CHANGE], ...body });
  const took = async (task: string, more: object = {}) => (await ask(task, { title: "Which header?", body: "Which header?", choices: [{ value: "logo", label: "Logo" }, { value: "name", label: "Name" }], took: { choice: "logo", text: 'I took "Logo".' }, ...more })).json.comment.id as string;
  const read = async (task: string, id: string) => ((await service("GET", `/api/service/tasks/${task}/comments`)).json.comments as any[]).find((c) => c.id === id);
  return { h, owner, service, a, b, chat, make, ask, took, read };
}
const withApp = (f: (s: Awaited<ReturnType<typeof seed>>) => Promise<void>) => async () => {
  const s = await seed();
  try {
    await f(s);
  } finally {
    useWorkRoles(s.h.app.db, null);
    await s.h.close();
  }
};

test("the lines stand under their group's name, each group once", () => {
  const l = (id: string, group: string) => ({ ...LINE, id, group });
  assert.deepEqual(decidedGroups([l("1", "App"), l("2", "Map"), l("3", "App")]).map((g) => [g.name, g.lines.map((x) => x.id)]), [["App", ["1", "3"]], ["Map", ["2"]]]);
});

test("a wrong list is refused, with its reason", withApp(async (s) => {
  const features = (await s.service("GET", "/api/service/features")).json;
  assert.deepEqual([features.questionDecided, features.resultNewestFile], [true, true]);
  const task = s.make("Design the pages");
  for (const [more, why] of [
    [{ decided: [] }, /1 to 40/],
    [{ decided: Array.from({ length: 41 }, (_, i) => ({ ...LINE, id: `x${i}` })) }, /1 to 40/],
    [{ decided: [LINE, LINE] }, /twice/],
    [{ decided: [{ ...LINE, label: "" }] }, /label/],
    [{ decided: [{ ...LINE, onclick: "x" }] }, /not onclick/],
    [{ decided: [{ ...LINE, ask: true, question: { taskId: task, id: "q" } }] }, /not both/],
    [{ decided: [{ ...LINE, question: { id: "q" } }] }, /taskId/],
    [{ decided: [{ ...LINE, ask: true }], choices: [APPROVE, { value: "no", label: "No" }] }, /"change"/],
    [{ decided: [LINE], choices: [{ value: "start", label: "Start" }], groups: [{ id: "a", label: "A", own: true }] }, /no asMessage, groups or pick/],
  ] as const) {
    const r = await s.ask(task, more);
    assert.equal(r.status, 400, JSON.stringify(more).slice(0, 90));
    assert.match(r.json.error, why);
  }
}));

test("words about one line are the card's answer: they approve nothing, and only who may answer gives them", withApp(async (s) => {
  useWorkRoles(s.h.app.db, { roles: ["Role A", "Role B"], newPeople: [] } as any);
  await s.owner.put(`/api/users/${s.a.id}/work-roles`, { workRoles: ["Role A"] });
  await s.owner.put(`/api/users/${s.b.id}/work-roles`, { workRoles: ["Role B"] });
  const task = s.make("Design the pages");
  const plain = { ...LINE, id: "plain" };
  const q = (await s.ask(task, { decided: [{ ...LINE, ask: true }, plain], workRoles: ["Role A"] })).json.comment;
  assert.deepEqual(q.decided, [{ ...LINE, ask: true }, plain]);
  const answer = (who: Client, body: object) => who.post(`/api/tasks/${task}/comments/${q.id}/answer`, { choice: "change", text: "Use a serif.", decided: LINE.id, ...body });
  assert.equal((await answer(s.b.c, {})).status, 403, "not one of its roles");
  for (const [body, why] of [
    [{ choice: "approve" }, /"change"/],
    [{ decided: "plain" }, /takes the person's words/],
    [{ decided: "other" }, /takes the person's words/],
    [{ text: " " }, /./],
    [{ note: "x" }, /only/],
  ] as const) {
    const r = await answer(s.a.c, body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(r.json.error, why);
  }
  assert.equal((await s.read(task, q.id)).answer, null, "nothing is answered yet");
  assert.equal((await answer(s.a.c, {})).status, 201);
  const got = (await s.read(task, q.id)).answer;
  assert.deepEqual([got.choice, got.decided, got.text, got.said, got.by.id], ["change", LINE.id, "Use a serif.", "Font of the buttons: Use a serif.", s.a.id]);
  assert.equal((await answer(s.a.c, {})).status, 409, "once");
  assert.equal(((await s.service("GET", `/api/service/tasks/${task}/comments`)).json.comments as any[]).length, 2, "no comment of its own follows");
}));

test("a question it took by itself: asked again from its line, and left out once it can't be", withApp(async (s) => {
  const task = s.make("Design the pages"), before = s.make("Wireframe the layouts");
  const other = (await s.owner.post("/api/chats", { name: "acme other", agents: [(s.h.app.svc.task(task) as any).assigneeId] })).json.chat;
  const elsewhere = s.make("Elsewhere", other.id);
  const open = await s.took(before), final = await s.took(before, { took: { choice: "logo", text: 'I took "Logo".', final: true } }), far = await s.took(elsewhere);
  const line = (id: string, taskId: string, qid: string) => ({ ...LINE, id, question: { taskId, id: qid } });
  const q = (await s.ask(task, { decided: [line("1", before, open), line("2", before, final), line("3", elsewhere, far), line("4", before, "tcm_gone")] })).json.comment;
  const asked = async () => (await s.read(task, q.id)).decided.map((l: any) => l.question);
  assert.deepEqual(await asked(), [{ taskId: before, id: open, chatId: s.chat.id }, undefined, undefined, undefined]);
  assert.equal((await s.owner.post(`/api/tasks/${before}/comments/${open}/change`, {})).status, 200);
  assert.equal((await asked())[0].id, open, "still there while it's open");
  assert.equal((await s.read(task, q.id)).answer, null, "the card itself has no answer");
  assert.equal((await s.owner.post(`/api/tasks/${before}/comments/${open}/answer`, { choice: "name" })).status, 201);
  assert.equal((await asked())[0], undefined, "a person answered it");
}));

test("a goal's number: changed by those who may answer its questions, seen by all", withApp(async (s) => {
  const { db } = s.h.app;
  useWorkRoles(db, { roles: ["Role A", "Role B"], newPeople: [] } as any);
  await s.owner.put(`/api/users/${s.a.id}/work-roles`, { workRoles: ["Role A"] });
  const task = s.make("Design the pages");
  const put = (body: object) => s.service("PUT", `/api/service/tasks/${task}/numbers/wait`, { label: "Wait", min: 0, max: 60, value: 1, ...body });
  assert.equal((await put({ workRoles: ["Role X"] })).status, 400, "not on the list");
  assert.deepEqual((await put({ workRoles: ["Role A"] })).json.number.workRoles, ["Role A"]);
  const save = (c: Client, value: number) => c.put(`/api/tasks/${task}/numbers/wait`, { value });
  await s.owner.put(`/api/users/${s.b.id}/work-roles`, { workRoles: ["Role B"] });
  const refused = await save(s.b.c, 0);
  assert.equal(refused.status, 403);
  assert.equal((await s.b.c.get(`/api/tasks/${task}/numbers`)).json.numbers[0].value, 1, "seen, and as it was");
  assert.equal((await put({ workRoles: ["Role A"], value: 0, by: s.b.id })).status, 403, "nor through the service");
  assert.equal((await save(s.a.c, 0)).json.number.value, 0);
  // no roles named: whoever may answer questions
  assert.equal((await put({})).json.number.workRoles, undefined);
  assert.equal((await save(s.b.c, 5)).status, 200);
  await s.owner.put(`/api/users/${s.b.id}/work-roles`, { workRoles: [] });
  assert.equal((await save(s.b.c, 6)).status, 403, "somebody without a role answers nothing");
}));

test("a number made before its task joined a goal comes along", withApp(async (s) => {
  const make = async (key?: string) => (await s.service("POST", `/api/service/chats/${s.chat.id}/plans`, { agent: "designer", title: "Page", steps: ["Plan the page"], ...(key ? { planGroup: { key, name: key } } : {}) })).json.tasks[0];
  const alone = await make(), one = await make("example-page");
  await s.service("PUT", `/api/service/tasks/${alone.id}/numbers/wait`, { label: "Wait", min: 0, max: 60, value: 7 });
  const { db } = s.h.app;
  const group = (db.prepare("SELECT group_id FROM plan_group_plans WHERE plan_id = ?").get(one.planId) as any).group_id;
  db.prepare("INSERT INTO plan_group_plans(plan_id, group_id, chat_id, added_at) SELECT ?, group_id, chat_id, added_at FROM plan_group_plans WHERE plan_id = ?").run(alone.planId, one.planId);
  assert.ok(group);
  assert.equal((await s.service("GET", `/api/service/tasks/${alone.id}/numbers`)).json.numbers[0].value, 7);
  assert.equal((await s.service("GET", `/api/service/tasks/${one.id}/numbers`)).json.numbers[0].value, 7);
}));

test("a result's newer file: only its link goes when the file does", withApp(async (s) => {
  const task = s.make("Wordsmith labels");
  const file = async (name: string) => ((r) => (r.file ?? r.files[0]).id as string)((await s.service("POST", `/api/service/tasks/${task}/files`, { name, data: PNG.toString("base64") })).json);
  const one = await file("one.png"), two = await file("two.png");
  const put = (r: object) => s.service("PUT", `/api/service/tasks/${task}/results`, { results: [r] });
  for (const bad of [{ newestFile: "f_none" }, { newestFile: two, newest: "https://example.com/x" }]) assert.equal((await put({ name: "Labels, version 1", file: one, ...bad })).status, 400);
  const result = { name: "Labels, version 1", file: one, newestFile: two };
  assert.deepEqual((await put(result)).json.task.results, [result]);
  s.h.app.db.prepare("DELETE FROM files WHERE id = ?").run(two);
  assert.deepEqual(s.h.app.svc.task(task).results, [{ name: "Labels, version 1", file: one }]);
}));

test("words written in the message field: the bubble says what for, and a closed question's words are a message about it", withApp(async (s) => {
  const task = s.make("Design the pages");
  assert.equal((await s.ask(task, { about: "x".repeat(61) })).status, 400);
  const q = (await s.ask(task, { about: "the brief", ownAnswer: true })).json.comment;
  assert.equal(q.about, "the brief");
  await s.service("POST", `/api/service/chats/${s.chat.id}/agent-messages`, { agent: "designer", text: q.body, question: { taskId: task, commentId: q.id } });
  assert.equal((await s.a.c.post(`/api/tasks/${task}/comments/${q.id}/answer`, { choice: "change", note: "Make it shorter." })).status, 201);
  const last = () => (s.h.app.svc.messages(s.chat.id) as any[]).at(-1);
  assert.deepEqual([last().body, last().meta.answers], ["Make it shorter.", { taskId: task, commentId: q.id, asked: "Changing: the brief" }]);
  const before = (await s.service("GET", "/api/service/requests")).json.requests.length;
  const about = { taskId: task, commentId: q.id };
  assert.equal((await s.b.c.post(`/api/chats/${s.chat.id}/messages`, { body: "@designer And blue.", about })).status, 200);
  const requests = (await s.service("GET", "/api/service/requests")).json.requests;
  assert.equal(requests.length, before + 1, "the answer made no request, the message one");
  const r = requests.find((x: any) => x.text.includes("And blue."));
  assert.deepEqual(r.about, { ...about, line: "Changing: the brief" });
  await s.b.c.post(`/api/chats/${s.chat.id}/messages`, { body: "@designer Hello", about: { taskId: task, commentId: "tcm_none" } });
  assert.equal(last().meta.about, undefined, "nothing of this chat");
  // both sides make the same line
  for (const [x, how] of [[{ title: "Is **this** right?", body: "b" }, {}], [{ body: "First line\nsecond" }, { own: true }], [{ body: "b" }, { line: "Font" }], [{ body: "word ".repeat(60) }, {}]] as const) assert.equal(writeLine(x as any, how), aboutLine(x as any, how));
  assert.equal(afterAll({ handle: "designer" }, "Use a serif"), "@designer Use a serif");
  assert.equal(afterAll({ handle: "designer" }, "Please, @designer, a serif"), "Please, @designer, a serif");
}));

test("a row without a task can say whose results are its own", withApp(async (s) => {
  const task = s.make("Map user flows");
  const url = `/api/service/chats/${s.chat.id}/status`;
  const row = { id: "flows", name: "Map user flows", line: "", state: "running" };
  const send = (h: object) => s.service("POST", url, { agent: "designer", line: "Designing", helpers: [{ ...row, ...h }] });
  assert.equal((await send({ resultsOf: "t_none" })).status, 400);
  assert.equal((await send({ resultsOf: task, taskId: task })).status, 400);
  const r = await send({ resultsOf: task });
  assert.equal(r.status, 201);
  const [h] = s.h.app.svc.message(r.json.messageId)!.meta.helpers;
  assert.equal(h.resultsOf, task);
  assert.ok(h.clock.since, "its own clock runs");
}));

test("a status message gives back every field of a row as it was sent", withApp(async (s) => {
  const task = s.make("Design the pages");
  const helpers = [
    { id: "pages", name: "Design pages", line: "1 of 2", state: "running", taskId: task },
    { id: "one", name: "Overview", line: "Stopped", state: "stopped", under: "pages", number: "1", paused: true, resultsOf: task, steps: [{ id: "wire", name: "Wireframe the page", state: "done", ms: 9000 }] },
  ];
  const all = ["id", "name", "line", "state", "taskId", "resultsOf", "url", "under", "number", "paused", "steps"];
  // a new field of a row belongs into this test: these are the ones the server keeps
  const src = readFileSync("server/src/agentvoice.ts", "utf8").match(/export interface Helper \{([\s\S]*?)\n\}/)![1];
  assert.deepEqual([...src.matchAll(/^  (\w+)\??:/gm)].map((m) => m[1]).filter((f) => f !== "request").sort(), [...all].sort());
  process.env.CIRCLECHAT_RESULT_ADDRESSES = "https://previews.example.com";
  try {
    const sent = [{ ...helpers[0], url: "https://previews.example.com/1" }, helpers[1]];
    const r = await s.service("POST", `/api/service/chats/${s.chat.id}/status`, { agent: "designer", line: "Designing", helpers: sent });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.deepEqual((await s.service("GET", `/api/service/status/${r.json.messageId}`)).json.helpers, sent);
  } finally {
    delete process.env.CIRCLECHAT_RESULT_ADDRESSES;
  }
}));

test("words about a line need the roles of the choice they go with", withApp(async (s) => {
  useWorkRoles(s.h.app.db, { roles: ["Role A", "Role B"], newPeople: [] } as any);
  await s.owner.put(`/api/users/${s.a.id}/work-roles`, { workRoles: ["Role A"] });
  const task = s.make("Design the pages");
  const q = (await s.ask(task, { decided: [{ ...LINE, ask: true }], choices: [{ value: "approve", label: "Approve" }, { value: "change", label: "Ask for a change", note: true, workRoles: ["Role A"] }] })).json.comment;
  const say = (who: typeof s.a) => who.c.post(`/api/tasks/${task}/comments/${q.id}/answer`, { choice: "change", decided: LINE.id, text: "Another one." });
  assert.equal((await say(s.b)).status, 403);
  assert.equal((await say(s.a)).status, 201);
}));
