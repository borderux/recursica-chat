// SPDX-License-Identifier: AGPL-3.0-only
// A question answered from a dropdown (server/src/questionpick.ts, web/src/questionpick.ts): one choice or
// more, one that goes with no other, one that can't be picked and says why, and an answer changed later,
// the earlier ones kept. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { taskCommentTools } from "../server/src/taskcomments.ts";
import * as server from "../server/src/questionpick.ts";
import { answerParts, answeredLead } from "../web/src/answersentence.ts";
import { answeredLine } from "../server/src/answersentence.ts";
import { afterClick, besides, canUse, dropdownWords, earlierAnswers, joined, listed, pickedLabels } from "../web/src/questionpick.ts";
import { needsYouBox } from "../web/src/needsyou.ts";

const CHOICES = [
  { value: "s1", label: "Example study one", description: "85% reviewed" },
  { value: "s2", label: "Example study two" },
  { value: "s3", label: "Example study three", unavailable: "Only 40% reviewed. It needs 80%." },
  { value: "none", label: "None" },
];
const PICK = { many: true, none: "none", again: true };

async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const designer = await mockAgent(owner, "designer");
  const db = h.app.db;
  serviceCommand(db, "service-create", ["example-service"]);
  serviceCommand(db, "service-drive", ["example-service", "designer"]);
  const token = serviceCommand(db, "service-token", ["example-service"]).stdout ?? "";
  const service = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  const chat = (await owner.post("/api/chats", { name: "acme launch", agents: [designer.id] })).json.chat;
  const task = (await service("POST", `/api/service/chats/${chat.id}/plans`, { agent: "designer", title: "Design", steps: ["Design the week screen"] })).json.tasks[0];
  const ask = (extra: Record<string, unknown> = {}) => service("POST", `/api/service/tasks/${task.id}/comments`, { body: "Which studies should this use?", title: "Which studies should this use?", choices: CHOICES, pick: PICK, ...extra });
  const answer = (id: string, body: unknown) => owner.post(`/api/tasks/${task.id}/comments/${id}/answer`, body);
  const read = async () => (await service("GET", `/api/service/tasks/${task.id}/comments`)).json.comments as any[];
  const status = () => h.app.svc.task(task.id).status as string;
  return { h, owner, designer, service, chat, task, ask, answer, read, status };
}
const withApp = async (f: (s: Awaited<ReturnType<typeof seed>>) => Promise<void>) => {
  const h = await startApp();
  try {
    await f(await seed(h));
  } finally {
    await h.close();
  }
};

test("two choices at once: the answer carries both, its first for older readers, and every line names both", () =>
  withApp(async (s) => {
    assert.equal((await s.service("GET", "/api/service/features")).json.questionPick, true);
    const q = await s.ask();
    assert.equal(q.status, 201, JSON.stringify(q.json));
    assert.deepEqual(q.json.comment.pick, PICK);
    assert.deepEqual(q.json.comment.choices, CHOICES);
    assert.equal(s.status(), "needs_you");
    const a = await s.answer(q.json.comment.id, { choices: ["s2", "s1"] });
    assert.equal(a.status, 201, JSON.stringify(a.json));
    assert.equal(a.json.comment.body, "Example study one and Example study two");
    const [asked] = await s.read();
    assert.equal(asked.answer.choice, "s1");
    assert.deepEqual(asked.answer.choices, ["s1", "s2"], "in the question's order");
    assert.equal(s.status(), "working", "answered: the task goes on");
    const lead = "Which studies should this use? Example study one and Example study two. Person A chose this";
    assert.equal(answeredLine(asked, "Person A", "now"), `${lead}, now.`);
    assert.equal(answeredLead(answerParts(asked)!, "Person A"), lead, "the web app says the same");
    assert.equal(s.h.app.svc.task(s.task.id).answered.label, "Example study one and Example study two");
    const tool = taskCommentTools(s.h.app).find((t) => t.name === "task_comments")!;
    const text = String(await tool.run({ task_id: s.task.id }, { agent: { id: s.designer.id } } as any));
    assert.match(text, /s3 \(Example study three, can't be picked: Only 40% reviewed\. It needs 80%\.\)/);
    assert.match(text, /Answered: Which studies should this use\? Example study one and Example study two\./);
  }));

test("an answer the question doesn't take is refused, and stores nothing", () =>
  withApp(async (s) => {
    const q = (await s.ask()).json.comment.id;
    const refused: [unknown, RegExp][] = [
      [{ choices: ["s3"] }, /can't be picked: Only 40% reviewed/],
      [{ choices: ["s1", "none"] }, /"None" goes with no other choice/],
      [{ choices: ["s9"] }, /must be from: s1, s2, s3, none/],
      [{ choices: ["s1", "s1"] }, /twice/],
      [{ choices: [] }, /one or more/],
      [{ choices: "s1" }, /must be a list/],
      [{ choices: [1] }, /must be a list/],
      [{ choice: "s1" }, /answered with choices/],
      [{ text: "the first one" }, /answered with choices/],
      [{ choices: ["s1"], text: "x" }, /answered with choices/],
      [{ choices: ["s1"], files: ["f"] }, /doesn't take files/],
    ];
    for (const [body, why] of refused) {
      const r = await s.answer(q, body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.match(r.json.error, why);
    }
    assert.equal((await s.read()).length, 1);
    assert.equal(s.status(), "needs_you");
    assert.equal((await s.answer(q, { choices: ["none"] })).status, 201, "none alone is an answer");
  }));

test("one choice only without many; and without again the first answer is the answer", () =>
  withApp(async (s) => {
    const q = (await s.ask({ pick: {} })).json.comment;
    assert.deepEqual(q.pick, {});
    assert.match((await s.answer(q.id, { choices: ["s1", "s2"] })).json.error, /takes one choice/);
    assert.equal((await s.answer(q.id, { choices: ["s1"] })).status, 201);
    const again = await s.answer(q.id, { choices: ["s2"] });
    assert.equal(again.status, 409);
    assert.match(again.json.error, /answered already/);
  }));

test("a question with a pick that can't work is refused; one without a pick is as before", () =>
  withApp(async (s) => {
    const bad: [Record<string, unknown>, RegExp][] = [
      [{ pick: "many" }, /pick must be/],
      [{ pick: { many: "yes" } }, /pick\.many must be true or false/],
      [{ pick: { most: 3 } }, /takes many, none, again, button and beside only/],
      [{ pick: { none: "nothing" } }, /isn't one of the choices/],
      [{ pick: { none: "s3" } }, /can't be unavailable/],
      [{ choices: [] }, /1 to 100 choices/],
      [{ choices: Array.from({ length: 101 }, (_, i) => ({ value: `s${i}`, label: `Study ${i}` })), pick: {} }, /1 to 100 choices, not 101/],
      [{ choices: [CHOICES[2]], pick: {} }, /no choice can be picked/],
      [{ choices: [{ ...CHOICES[0], recommended: true, reason: "It fits." }], pick: {} }, /choice 1 has recommended/],
      [{ choices: [{ ...CHOICES[0], note: true }], pick: {} }, /choice 1 has note/],
      [{ choices: [{ ...CHOICES[0], unavailable: "two\nlines" }], pick: {} }, /its reason, one line/],
      [{ choices: undefined }, /pick is for a question/],
      [{ ownAnswer: true }, /no ownAnswer/],
    ];
    for (const [extra, why] of bad) {
      const r = await s.ask(extra);
      assert.equal(r.status, 400, JSON.stringify(extra).slice(0, 120));
      assert.match(r.json.error, why);
    }
    assert.equal((await s.ask({ choices: Array.from({ length: 100 }, (_, i) => ({ value: `s${i}`, label: `Study ${i}` })), pick: {} })).status, 201, "100 is fine");
    const plain = await s.ask({ pick: undefined, choices: CHOICES.slice(0, 2) });
    assert.equal(plain.status, 201);
    assert.ok(!("pick" in plain.json.comment));
    assert.match((await s.answer(plain.json.comment.id, { choices: ["s1"] })).json.error, /answer with choice/);
    const r = await s.answer(plain.json.comment.id, { choice: "s1" });
    assert.equal(r.status, 201);
    assert.ok(!("choices" in (await s.read()).find((c) => c.id === plain.json.comment.id).answer));
  }));

test("an answer changed later: the newest counts, the earlier ones stay, the same events go out, and the task stays where it is", () =>
  withApp(async (s) => {
    const q = (await s.ask()).json.comment.id;
    await s.answer(q, { choices: ["s1"] });
    assert.equal(s.h.app.svc.task(s.task.id).answered.label, "Example study one");
    const events: any[] = [];
    s.h.app.svc.bus.on("event", (e: any) => (e.type === "task_comment" || e.type === "task") && events.push(e));
    const b = await s.answer(q, { choices: ["s1", "s2"] });
    assert.equal(b.status, 201, JSON.stringify(b.json));
    assert.deepEqual(events.map((e) => e.type), ["task_comment", "task_comment", "task"], "the answer, the question, the task: as for a first one");
    assert.deepEqual(events[1].comment.answer.choices, ["s1", "s2"]);
    assert.equal(s.status(), "working");
    assert.equal(s.h.app.svc.task(s.task.id).answered.label, "Example study one and Example study two", "the task's line names the answer that counts");
    assert.equal((await s.answer(q, { choices: ["s2", "s1"] })).status, 409, "the same once more");
    s.h.app.svc.updateTask(s.task.id, { status: "done" });
    assert.equal((await s.answer(q, { choices: ["none"] })).status, 201);
    assert.equal(s.status(), "done");
    const list = await s.read();
    assert.deepEqual(list[0].answer.choices, ["none"]);
    const answers = list.filter((c) => c.answerTo === q);
    assert.deepEqual(answers.map((c) => c.body), ["Example study one", "Example study one and Example study two", "None"], "each is kept, and names its question");
    const t = s.h.app.svc.task(s.task.id);
    assert.equal(t.openQuestions, 0);
    assert.equal(t.commentCount, 0, "an earlier answer is no comment");
    assert.deepEqual(earlierAnswers(list[0], list).map((c) => c.body), ["Example study one", "Example study one and Example study two"]);
    assert.equal((needsYouBox(list) as any).question.id, q, "the box still shows the question, answered");
  }));

test("a change on a task that waits for another answer leaves it waiting", () =>
  withApp(async (s) => {
    const q = (await s.ask()).json.comment.id;
    await s.answer(q, { choices: ["s1"] });
    assert.equal((await s.ask({ pick: undefined, title: "Go on?", body: "Go on?", choices: [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }] })).status, 201);
    assert.equal((await s.answer(q, { choices: ["s2"] })).status, 201);
    assert.equal(s.status(), "needs_you");
    assert.equal(s.h.app.svc.task(s.task.id).openQuestions, 1);
  }));

test("what the dropdown picks and says", () => {
  const q: any = { choices: CHOICES, pick: PICK, answer: null };
  const c = (v: string) => CHOICES.find((x) => x.value === v)!;
  assert.equal(dropdownWords(q, []), "Choose one or more");
  assert.equal(dropdownWords({ ...q, pick: {} }, []), "Choose one");
  assert.equal(canUse(q, []), false, "nothing is picked beforehand");
  assert.deepEqual(afterClick(q, [], c("s3")), [], "unavailable");
  const two = afterClick(q, afterClick(q, [], c("s2")), c("s1"));
  assert.equal(dropdownWords(q, two), "Example study one and Example study two");
  assert.deepEqual(afterClick(q, two, c("s1")), ["s2"], "a second click takes it out");
  assert.deepEqual(afterClick(q, two, c("none")), ["none"]);
  assert.deepEqual(afterClick(q, ["none"], c("s1")), ["s1"]);
  assert.deepEqual(afterClick({ pick: {} }, ["s1"], c("s2")), ["s2"], "one only");
  const answered: any = { ...q, answer: { choice: "s1", choices: ["s1", "s2"] } };
  assert.equal(canUse(answered, ["s2", "s1"]), false, "the answer already");
  assert.equal(canUse(answered, ["s2"]), true);
  assert.equal(pickedLabels(answered), "Example study one and Example study two");
  for (const l of [[], ["A"], ["A", "B"], ["A", "B", "C"]]) assert.equal(joined(l), server.joined(l), "the server's words");
  assert.equal(joined(["A", "B", "C"]), "A, B and C");
});

test("the button's own words, and choices that stand beside the list: one click, alone", () =>
  withApp(async (s) => {
    assert.equal((await s.service("GET", "/api/service/features")).json.pickButtons, true);
    const pick = { many: true, again: true, button: "Use it", beside: ["none"] };
    const bad: [Record<string, unknown>, RegExp][] = [
      [{ button: "" }, /pick\.button must be one line/],
      [{ button: "x".repeat(81) }, /pick\.button must be one line/],
      [{ beside: [] }, /pick\.beside must be/],
      [{ beside: ["none", "none"] }, /each once/],
      [{ beside: "none" }, /pick\.beside must be/],
      [{ beside: ["s9"] }, /isn't one of the choices/],
      [{ beside: ["s3"] }, /can't be unavailable/],
      [{ beside: ["s1", "s2", "none"] }, /the list has no choice/],
    ];
    for (const [extra, why] of bad) {
      const r = await s.ask({ pick: { ...pick, ...extra } });
      assert.equal(r.status, 400, JSON.stringify(extra));
      assert.match(r.json.error, why);
    }
    const q = (await s.ask({ pick })).json.comment;
    assert.deepEqual(q.pick, pick);
    assert.deepEqual(listed(q).map((c) => c.value), ["s1", "s2", "s3"]);
    assert.deepEqual(besides(q).map((c) => c.value), ["none"]);
    assert.deepEqual(besides({ ...q, pick: PICK } as any), [], "without it, every choice is in the list, as before");
    const both = await s.answer(q.id, { choices: ["s1", "none"] });
    assert.equal(both.status, 400);
    assert.match(both.json.error, /"None" goes with no other choice/);
    assert.equal((await s.answer(q.id, { choices: ["none"] })).status, 201);
    assert.equal((await s.answer(q.id, { choices: ["s1", "s2"] })).status, 201, "and changed later, from the list");
  }));
