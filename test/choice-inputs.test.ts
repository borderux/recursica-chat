// SPDX-License-Identifier: AGPL-3.0-only
// A choice that asks for one more thing on the card (server/src/choiceinputs.ts, web/src/choiceinputs.ts):
// what a service may send, what an answer must hold, and the line everyone reads afterwards. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startApp, setupOwner, mockAgent, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { parseChoices } from "../server/src/taskcomments.ts";
import { MAX_FIELD, saidLine } from "../server/src/choiceinputs.ts";
import * as server from "../server/src/answersentence.ts";
import * as web from "../web/src/answersentence.ts";
import * as webInputs from "../web/src/choiceinputs.ts";

const LIST = { label: "Project", button: "Add", empty: "Choose a project first", items: [{ value: "p1", label: "Library website" }, { value: "p2", label: "Park signs" }] };
const FIELD = { label: "Name of the new project", button: "Start", empty: "Enter a name first" };
const LOOK = { value: "look", label: "Just read it" };
const ADD = { value: "add", label: "Add to a project", said: "Added to {answer}", list: LIST };
const NEW = { value: "new", label: "Start a new project", said: "Started {answer}", field: FIELD };

test("what a choice may ask for, and why the rest is refused", () => {
  assert.deepEqual(parseChoices([LOOK, ADD, NEW]), [LOOK, ADD, { ...NEW, field: { ...FIELD, max: MAX_FIELD } }]);
  const no = (c: unknown, why: RegExp) => assert.throws(() => parseChoices([LOOK, c]), why);
  no({ ...ADD, field: FIELD }, /a list or a field, not both/);
  no({ ...ADD, said: undefined }, /said must be one line/);
  no({ ...ADD, said: "Added" }, /must hold \{answer\} once/);
  no({ ...ADD, said: "{answer} to {answer}" }, /must hold \{answer\} once/);
  no({ value: "x", label: "X", said: "Did {answer}" }, /for a choice with a list or a field/);
  no({ ...ADD, note: true }, /takes no note/);
  no({ ...NEW, file: true }, /takes no file/);
  no({ ...ADD, decided: "It is added." }, /said, not decided/);
  no({ ...ADD, list: { ...LIST, items: [] } }, /1 to 200/);
  no({ ...ADD, list: { ...LIST, items: Array.from({ length: 201 }, (_, i) => ({ value: `p${i}`, label: "P" })) } }, /1 to 200/);
  no({ ...ADD, list: { ...LIST, items: [LIST.items[0], LIST.items[0]] } }, /p1 twice/);
  no({ ...ADD, list: { ...LIST, items: [{ value: "a b", label: "A" }] } }, /value must be/);
  no({ ...ADD, list: { ...LIST, items: [{ value: "a", label: " " }] } }, /label must be one line/);
  no({ ...ADD, list: { ...LIST, empty: "" } }, /empty must be one line/);
  no({ ...ADD, list: { ...LIST, max: 5 } }, /list has max/);
  no({ ...NEW, field: { ...FIELD, max: 0 } }, /1 to 200/);
  no({ ...NEW, field: "name" }, /must be an object/);
  assert.throws(() => parseChoices([{ ...ADD, menu: "Where" }, { value: "b", label: "B", menu: "Where" }]), /question with menus/);
});

test("the line: the server's and the web app's are the same, and a name is only ever a name", () => {
  for (const label of ["Library website", "$& $1 {answer}", "Week plan."]) {
    assert.equal(saidLine(ADD.said, { value: "x", label }), webInputs.saidLine(ADD.said, { label }));
    assert.equal(webInputs.saidLine(ADD.said, { label }), `Added to ${label}`);
  }
  const q = { title: "Where should this go?", body: "Where should this go?", choices: [LOOK, ADD, NEW], answer: { choice: "add", given: LIST.items[1] } };
  assert.equal(web.chosenLine(web.answerParts(q)!, "Person A"), "Added to Park signs, chosen by Person A");
  assert.deepEqual(server.answerParts(q as any), web.answerParts(q));
  assert.equal(web.answeredLead(web.answerParts(q)!, "Person A"), "Where should this go? Added to Park signs. Person A chose this");
});

test("on the card: a search by words, and what's missing before anything is sent", () => {
  assert.deepEqual(webInputs.found(LIST.items, " SIGNS park ").map((x) => x.value), ["p2"]);
  assert.equal(webInputs.found(LIST.items, "").length, 2);
  assert.deepEqual(webInputs.giving(ADD as any, ""), { missing: "Choose a project first" });
  assert.deepEqual(webInputs.giving(NEW as any, "  "), { missing: "Enter a name first" });
  assert.deepEqual(webInputs.giving(NEW as any, "  Market   stalls "), { given: { value: "Market stalls", label: "Market stalls" } });
});

test("the picture's words are a question the server takes", () => {
  const words = JSON.parse(readFileSync(new URL("../e2e/question-words.json", import.meta.url), "utf8"));
  assert.equal(parseChoices(words.question.choices).length, 3);
});

async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const designer = await mockAgent(owner, "designer");
  serviceCommand(h.app.db, "service-create", ["example-service"]);
  serviceCommand(h.app.db, "service-drive", ["example-service", "designer"]);
  const token = serviceCommand(h.app.db, "service-token", ["example-service"]).stdout ?? "";
  const service = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  const chat = (await owner.post("/api/chats", { name: "acme launch", agents: [designer.id] })).json.chat.id as string;
  const ask = async () => {
    const title = "Where should this go?";
    const task = (await service("POST", `/api/service/chats/${chat}/plans`, { agent: "designer", title, steps: [title] })).json.tasks[0].id as string;
    const r = await service("POST", `/api/service/tasks/${task}/comments`, { title, body: title, choices: [LOOK, ADD, NEW] });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const q = r.json.comment.id as string;
    return { task, q, answer: (body: unknown) => owner.post(`/api/tasks/${task}/comments/${q}/answer`, body), read: async () => (await service("GET", `/api/service/tasks/${task}/comments`)).json.comments as any[] };
  };
  return { owner, service, ask };
}

test("an answer from the list: only one of the question's own items, and the service reads which", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    assert.equal((await s.service("GET", "/api/service/features")).json.choiceInputs, true);
    const a = await s.ask();
    for (const [body, why] of [[{ choice: "add" }, /Choose a project first/], [{ choice: "add", value: "p9" }, /isn't in the list/], [{ choice: "add", value: "Park signs" }, /isn't in the list/], [{ choice: "add", value: ["p1"] }, /isn't in the list/], [{ choice: "look", value: "p1" }, /doesn't take a value/], [{ value: "p1" }, /choice must be one of/]] as [unknown, RegExp][]) {
      const r = await a.answer(body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.match(r.json.error, why);
    }
    assert.equal((await a.read()).find((c) => c.id === a.q).answer, null, "a refused answer leaves the question open");
    assert.equal((await a.answer({ choice: "add", value: "p2" })).status, 201);
    const list = await a.read();
    const q = list.find((c) => c.id === a.q);
    assert.equal(q.answer.choice, "add");
    assert.deepEqual(q.answer.given, { value: "p2", label: "Park signs" });
    assert.equal(list.find((c) => c.answerTo === a.q).body, "Added to Park signs");
    const tasks = (await s.owner.get("/api/tasks")).json.tasks as any[];
    assert.equal(tasks.find((t) => t.id === a.task).answered.label, "Added to Park signs", "on the Board too");
    assert.equal((await a.answer({ choice: "add", value: "p1" })).status, 409);
  } finally {
    await h.close();
  }
});

test("an answer with a name: trimmed, never empty or too long; a plain choice carries nothing; a deleted answer keeps no name", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const a = await s.ask();
    for (const [value, why] of [[undefined, /Enter a name first/], ["  \n ", /Enter a name first/], ["x".repeat(MAX_FIELD + 1), /at most 80 fit/], [7, /must be text/]] as [unknown, RegExp][]) {
      const r = await a.answer({ choice: "new", ...(value === undefined ? {} : { value }) });
      assert.equal(r.status, 400);
      assert.match(r.json.error, why);
    }
    const given = await a.answer({ choice: "new", value: "  Market \n stalls " });
    assert.equal(given.status, 201);
    assert.deepEqual((await a.read()).find((c) => c.id === a.q).answer.given, { value: "Market stalls", label: "Market stalls" });
    assert.equal((await s.owner.del(`/api/tasks/${a.task}/comments/${given.json.comment.id}`)).status, 204);
    const after = await a.read();
    assert.doesNotMatch(JSON.stringify(after), /Market/);
    assert.equal(after.find((c) => c.id === a.q).answer.choice, "new", "the question stays answered");

    const b = await s.ask();
    assert.equal((await b.answer({ choice: "look" })).status, 201);
    assert.equal("given" in (await b.read()).find((c) => c.id === b.q).answer, false);
  } finally {
    await h.close();
  }
});

test("the line afterwards: the question's own agent puts the true one in its place, and who chose what stays", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    assert.equal((await s.service("GET", "/api/service/features")).json.saidLater, true);
    const a = await s.ask();
    const later = (body: unknown, q = a.q) => s.service("PATCH", `/api/service/tasks/${a.task}/comments/${q}`, body);
    assert.equal((await later({ said: "Added to {answer}" })).status, 409, "nobody answered yet");
    assert.equal((await a.answer({ choice: "add", value: "p2" })).status, 201);
    const before = (await a.read()).find((c) => c.id === a.q).answer;
    for (const body of [undefined, {}, { said: "Added" }, { said: "Added to {answer}", choice: "new" }, { said: "Added to {answer}", why: "" }, { said: "Added to {answer}", why: "x".repeat(201) }]) assert.equal((await later(body)).status, 400, JSON.stringify(body));

    const heard: any[] = [];
    const off = h.app.svc.bus.onEvent((e: any) => void (e.type === "task_comment" && heard.push(e.comment)));
    const failed = await later({ said: "Not added to {answer}", why: "The folder can't be reached" });
    assert.equal(failed.status, 200, JSON.stringify(failed.json));
    const line = web.answerParts(failed.json.comment)!;
    assert.equal(web.chosenLine(line, "Person A"), "Not added to Park signs, chosen by Person A");
    assert.equal(line.why, "The folder can't be reached");
    assert.match(server.answeredLine(failed.json.comment, "Person A", "today"), /Not added to Park signs\. Person A chose this, today\. The folder can't be reached\.$/);

    assert.equal((await later({ said: "Really added to {answer}" })).status, 200);
    assert.equal((await later({ said: "Really added to {answer}" })).status, 200, "the same again changes nothing");
    assert.deepEqual(heard.map((c) => c.id), [a.q, a.q], "no event for the answer: nobody answered again");
    if (typeof off === "function") off();
    const list = await a.read();
    const q = list.find((c) => c.id === a.q);
    assert.deepEqual(q.answer, before, "who, what and when");
    assert.equal("why" in q.choices.find((c: any) => c.value === "add"), false);
    assert.equal(list.find((c) => c.answerTo === a.q).body, "Really added to Park signs");
    const tasks = (await s.owner.get("/api/tasks")).json.tasks as any[];
    assert.equal(tasks.find((t) => t.id === a.task).answered.label, "Really added to Park signs", "on the Board too");

    // another service, whose agent didn't ask, can't
    const helper = await mockAgent(s.owner, "helper");
    serviceCommand(h.app.db, "service-create", ["other-service"]);
    serviceCommand(h.app.db, "service-drive", ["other-service", "helper"]);
    const other = serviceCommand(h.app.db, "service-token", ["other-service"]).stdout ?? "";
    const chat = h.app.svc.task(a.task)!.chatId;
    assert.ok((await s.owner.post(`/api/chats/${chat}/members`, { type: "agent", id: helper.id })).status < 300);
    const r = await fetch(`${h.url}/api/service/tasks/${a.task}/comments/${a.q}`, { method: "PATCH", headers: { authorization: `Bearer ${other}`, "content-type": "application/json" }, body: JSON.stringify({ said: "Lost {answer}" }) });
    assert.equal(r.status, 403, await r.text());
    // a plain choice has no such line
    const b = await s.ask();
    await b.answer({ choice: "look" });
    assert.equal((await s.service("PATCH", `/api/service/tasks/${b.task}/comments/${b.q}`, { said: "Read {answer}" })).status, 409);
  } finally {
    await h.close();
  }
});
