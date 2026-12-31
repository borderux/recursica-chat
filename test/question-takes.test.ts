// SPDX-License-Identifier: AGPL-3.0-only
// A question with a time limit (server/src/questiontakes.ts, web/src/questiontakes.ts): it counts down to a moment the
// server keeps, stops for good once somebody begins to answer, says what was taken in the agent's words, and opens
// again with "Change". Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { canChange, counts, takingLine, tookText } from "../web/src/questiontakes.ts";
import { closedLead, closedLine } from "../web/src/questionclosed.ts";

const CHOICES = [
  { value: "notice", label: "Copyright notice" },
  { value: "links", label: "Links to the main pages" },
  { value: "words", label: "Something else", note: true },
];
const TEXT = "I'm taking the copyright notice in the footer.";

async function seed() {
  const h = await startApp();
  const owner = await setupOwner(h);
  const designer = await mockAgent(owner, "designer");
  const db = h.app.db;
  serviceCommand(db, "service-create", ["example-service"]);
  serviceCommand(db, "service-drive", ["example-service", "designer"]);
  const token = serviceCommand(db, "service-token", ["example-service"]).stdout ?? "";
  const service = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  const chat = (await owner.post("/api/chats", { name: "example-app", agents: [designer.id] })).json.chat;
  const t = h.app.svc.createTask({ chatId: chat.id, title: "Design the footer", assigneeType: "agent", assigneeId: designer.id, createdBy: designer.id });
  h.app.svc.updateTask(t.id, { status: "working" });
  const at = `/api/service/tasks/${t.id}/comments`, people = `/api/tasks/${t.id}/comments`;
  const ask = (more: object = {}) => service("POST", at, { body: "What goes in the footer?", title: "What goes in the footer?", choices: CHOICES, takes: { choice: "notice", inMs: 180_000 }, ...more });
  // the moment has come
  const due = (id: string) => db.prepare("UPDATE task_comments SET takes = json_set(takes, '$.at', 1) WHERE id = ?").run(id);
  const take = (id: string, more: object = {}) => service("POST", `${at}/${id}/close`, { took: { choice: "notice", text: TEXT, ...more } });
  const read = async (id: string) => ((await service("GET", at)).json.comments as any[]).find((c) => c.id === id);
  return { h, owner, service, at, people, ask, due, take, read, now: () => h.app.svc.task(t.id) };
}
const withApp = (f: (s: Awaited<ReturnType<typeof seed>>) => Promise<void>) => async () => {
  const s = await seed();
  try {
    await f(s);
  } finally {
    await s.h.close();
  }
};

test("the server keeps the moment, and nothing is taken before it", withApp(async (s) => {
  assert.equal((await s.service("GET", "/api/service/features")).json.questionTakes, true);
  const before = Date.now();
  const q = (await s.ask()).json.comment;
  assert.equal(q.takes.choice, "notice");
  assert.ok(q.takes.at >= before + 180_000 && q.takes.at <= Date.now() + 180_000);
  const early = await s.take(q.id);
  assert.deepEqual([early.status, early.json.early, early.json.at], [409, true, q.takes.at]);
  assert.equal(s.now().status, "needs_you");
}));

test("taken when its time is up: the agent's words stay, and the task goes on", withApp(async (s) => {
  const { id } = (await s.ask()).json.comment;
  s.due(id);
  const r = await s.take(id);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual([r.json.comment.closed.choice, r.json.comment.closed.text, r.json.comment.answer], ["notice", TEXT, null]);
  assert.equal(s.now().status, "working");
  assert.equal((await s.take(id)).status, 200, "asked twice after a restart");
}));

test("once somebody has begun to answer, nothing is taken by itself", withApp(async (s) => {
  const { id } = (await s.ask()).json.comment;
  const events: any[] = [];
  s.h.app.svc.bus.onEvent((e: any) => events.push(e));
  const b = await s.owner.post(`${s.people}/${id}/begin`, {});
  assert.equal(b.status, 200, JSON.stringify(b.json));
  assert.deepEqual([typeof b.json.comment.takes.begun.at, b.json.comment.takes.at], ["number", undefined]);
  assert.deepEqual(events.map((e) => e.type), ["task_comment", "task"], "every open page and the service hear of it");
  await s.owner.post(`${s.people}/${id}/begin`, {});
  assert.equal(events.length, 2, "a second click says nothing new");
  const r = await s.take(id);
  assert.deepEqual([r.status, r.json.begun], [409, true]);
  assert.equal(s.now().openQuestion.id, id, "it still waits");
  assert.equal((await s.owner.post(`${s.people}/${id}/answer`, { choice: "links" })).status, 201);
  assert.deepEqual([(await s.take(id)).json.answered, (await s.read(id)).answer.choice], [true, "links"]);
  // work that ends takes its question along, begun or not
  const other = (await s.ask()).json.comment.id;
  await s.owner.post(`${s.people}/${other}/begin`, {});
  assert.equal((await s.service("POST", `${s.at}/${other}/close`, {})).status, 200);
}));

test("Change asks again on the same question, while the agent works on", withApp(async (s) => {
  const { id } = (await s.ask()).json.comment;
  s.due(id);
  await s.take(id);
  assert.equal((await s.owner.post(`${s.people}/${id}/answer`, { choice: "links" })).status, 409, "not before Change");
  const c = await s.owner.post(`${s.people}/${id}/change`, {});
  assert.equal(c.status, 200, JSON.stringify(c.json));
  assert.deepEqual([c.json.comment.closed, c.json.comment.takes.reopened], [undefined, true]);
  assert.deepEqual([s.now().status, s.now().openQuestions, s.now().openQuestion], ["working", 0, null]);
  assert.equal((await s.take(id)).status, 409, "and nothing is taken a second time");
  assert.equal((await s.owner.post(`${s.people}/${id}/answer`, { choice: "links" })).status, 201);
  assert.equal((await s.read(id)).answer.choice, "links");
  assert.equal(s.now().status, "working");
}));

test("what can't be changed any more isn't opened again", withApp(async (s) => {
  const { id } = (await s.ask()).json.comment;
  s.due(id);
  await s.take(id, { final: true });
  assert.equal((await s.owner.post(`${s.people}/${id}/change`, {})).status, 409);
  // closed without a word of what was taken, as before
  const plain = (await s.ask({ takes: undefined })).json.comment.id;
  await s.service("POST", `${s.at}/${plain}/close`, { choice: "notice" });
  assert.equal((await s.owner.post(`${s.people}/${plain}/change`, {})).status, 409);
}));

test("a limit that can't be is refused", withApp(async (s) => {
  const pick = { choices: CHOICES.slice(0, 2), pick: { many: true } };
  for (const [more, ok] of [
    [{ takes: { choice: "words", inMs: 60_000 } }, false],
    [{ takes: { choice: "nothing", inMs: 60_000 } }, false],
    [{ takes: { choice: "notice", inMs: 10 } }, false],
    [{ takes: { choice: "notice" } }, false],
    [{ takes: { choices: ["notice", "links"], inMs: 60_000 } }, false],
    [{ choices: [{ value: "approve", label: "Approve" }, { value: "no", label: "Not yet" }], takes: { choice: "no", inMs: 60_000 } }, false],
    [{ ...pick, takes: { choices: ["notice", "notice"], inMs: 60_000 } }, false],
    [{ ...pick, takes: { choices: ["notice", "links"], inMs: 60_000 } }, true],
    [{ takes: { inMs: 60_000 } }, true],
  ] as [object, boolean][]) assert.equal((await s.ask(more)).status, ok ? 201 : 400, JSON.stringify(more));
}));

test("the line names what will be taken, and when", () => {
  const q: any = { author: { name: "Designer" }, choices: CHOICES, takes: { choice: "notice", at: 200_000 }, answer: null };
  assert.equal(takingLine(q, 95_000), 'Designer takes "Copyright notice" in 1m 45s');
  assert.equal(takingLine(q, 199_500), 'Designer takes "Copyright notice" in 1s');
  assert.equal(takingLine(q, 200_000), 'Designer takes "Copyright notice" now');
  assert.equal(takingLine({ ...q, takes: { choices: ["notice", "links"], at: 60_000 } }, 0), 'Designer takes "Copyright notice" and "Links to the main pages" in 1m 0s');
  assert.equal(takingLine({ ...q, takes: { at: 50_000 } }, 0), "Designer takes the recommended answers in 50s");
  for (const no of [{ takes: { begun: { at: 1 } } }, { closed: { at: 1 } }, { answer: {} }, { takes: undefined }]) assert.equal(counts({ ...q, ...no }), false);
});

test("what was taken reads as the agent said it, never as nobody's answer", () => {
  const q: any = { title: "What goes in the footer?", body: "", choices: CHOICES, answer: null, closed: { at: 1, choice: "notice", text: TEXT } };
  assert.deepEqual([tookText(q), closedLine(q), closedLead(q)], [TEXT, TEXT, "What goes in the footer? I'm taking the copyright notice in the footer"]);
  assert.deepEqual([canChange(q), canChange({ ...q, closed: { ...q.closed, final: true } }), canChange({ ...q, closed: { at: 1, choice: "notice" } })], [true, false, false]);
});
