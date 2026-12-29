// SPDX-License-Identifier: AGPL-3.0-only
// One question, one card (server/src/questioncards.ts, web/src/answerfield.ts, questionsaid.ts,
// needsyou.ts): a task that is only a question says so, the button that opens the thing, one text field
// that answers at once, a no that counts as an answer, and one name after a rename. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startApp, setupOwner, mockAgent, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import * as serverWords from "../server/src/samequestion.ts";
import { answerField, buttonChoices, fieldAnswer, turn } from "../web/src/answerfield.ts";
import { answerParts, chosenLine, shortLead } from "../web/src/answersentence.ts";
import { cardPlan } from "../web/src/board.ts";
import { isClosed, noteOf, questionWindow } from "../web/src/needsyou.ts";
import { onlyAsks, questionHeading, questionLists, textUnderTitle, wholeTitle } from "../web/src/questionsaid.ts";
import * as webWords from "../web/src/samequestion.ts";
import type { Task, TaskComment } from "../web/src/api.ts";

const START = "Should I start a new design?";
const YES_NO = [
  { value: "yes", label: "Yes, start" },
  { value: "no", label: "No" },
];
const APPROVE = [
  { value: "approve", label: "Approve" },
  { value: "change", label: "Ask for a change", note: true as const },
];

async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const me = (await owner.get("/api/me")).json.user.id as string;
  const designer = await mockAgent(owner, "designer");
  serviceCommand(h.app.db, "service-create", ["example-service"]);
  serviceCommand(h.app.db, "service-drive", ["example-service", "designer"]);
  const token = serviceCommand(h.app.db, "service-token", ["example-service"]).stdout ?? "";
  const service = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  const chat = (await owner.post("/api/chats", { name: "acme launch", agents: [designer.id] })).json.chat.id as string;
  const plan = async (title: string, steps: string[], more: Record<string, unknown> = {}) => {
    const r = await service("POST", `/api/service/chats/${chat}/plans`, { agent: "designer", title, steps, ...more });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    return { id: r.json.plan.id as string, tasks: r.json.tasks as Task[], group: r.json.planGroup };
  };
  const ask = (tid: string, body: Record<string, unknown>) => service("POST", `/api/service/tasks/${tid}/comments`, body);
  const answer = (tid: string, cid: string, body: unknown) => owner.post(`/api/tasks/${tid}/comments/${cid}/answer`, body);
  const seen = async (tid: string) => (await owner.get(`/api/tasks/${tid}/comments`)).json.comments as any[];
  const stepsOf = (planId: string) => JSON.parse((h.app.db.prepare("SELECT meta FROM messages WHERE kind = 'plan' AND json_extract(meta, '$.planId') = ?").get(planId) as any).meta).steps as Task[];
  return { owner, me, designer, service, chat, plan, ask, answer, seen, stepsOf };
}

test("the features say so, and a question without the new fields is as it was", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const f = (await s.service("GET", "/api/service/features")).json;
    assert.deepEqual([f.questionLinks, f.questionAlone, f.answerLine], [true, true, true]);
    const { tasks } = await s.plan("Week plan", ["Draft the page"]);
    const r = await s.ask(tasks[0].id, { body: "Which theme?", choices: YES_NO });
    assert.equal(r.status, 201);
    assert.deepEqual(r.json.comment.choices, YES_NO);
    assert.equal("link" in r.json.comment || "alone" in r.json.comment, false);
  } finally {
    await h.close();
  }
});

test("a task that is only its question says so, on its task list too; work with a question on it doesn't; the service may say it itself", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const only = await s.plan(START, [START]);
    assert.equal(only.tasks[0].asks, undefined, "no question yet");
    assert.equal((await s.ask(only.tasks[0].id, { body: START, title: START, choices: YES_NO })).status, 201);
    assert.equal(h.app.svc.task(only.tasks[0].id).asks, true);
    assert.equal(s.stepsOf(only.id)[0].asks, true, "its list in the chat hears of it");
    // the task at Needs input before its question comes: the list hears of it all the same
    const early = await s.plan("Start again?", ["Start again?"]);
    await s.service("PATCH", `/api/service/tasks/${early.tasks[0].id}`, { status: "needs_you" });
    await s.ask(early.tasks[0].id, { body: "**Start again?**\n\nThe last one is a week old.", choices: YES_NO });
    assert.equal(s.stepsOf(early.id)[0].asks, true, "by the question's first line");

    const work = await s.plan("Week plan", ["Draft the page"]);
    await s.ask(work.tasks[0].id, { body: "Which theme?", title: "Which theme?", choices: YES_NO });
    assert.equal(h.app.svc.task(work.tasks[0].id).asks, undefined, "a question on work");

    const told = await s.plan("Upload", ["Upload"]);
    const r = await s.ask(told.tasks[0].id, { body: "Where does this file go?", choices: YES_NO, alone: true });
    assert.equal(r.json.comment.alone, true);
    assert.deepEqual(r.json.comment.choices, YES_NO, "kept apart from the choices");
    assert.equal(h.app.svc.task(told.tasks[0].id).asks, true, "the service said so");
    const not = await s.plan("Page one", ["Page one"]);
    await s.ask(not.tasks[0].id, { body: "Page one", choices: YES_NO, alone: false });
    assert.equal(h.app.svc.task(not.tasks[0].id).asks, undefined, "it said it isn't");
    assert.equal((await s.ask(not.tasks[0].id, { body: "x", choices: YES_NO, alone: "yes" })).status, 400);
    assert.equal((await s.ask(not.tasks[0].id, { body: "x", alone: true })).status, 400, "only for a question");
  } finally {
    await h.close();
  }
});

/** A question about a file, as a service sends it: its title in the text again, in one paragraph; a long name cut in the title. */
const fileQuestion = (name: string) => {
  const title = `How should I use ${name.length > 80 ? `${name.slice(0, 79)}…` : name}?`;
  return { title, body: `How should I use ${name}? There are none yet.` };
};
const FILES = ["example_notes-week.one.txt", `example_notes_${"week.".repeat(18)}one_two.txt`];
const USES = [
  { value: "read", label: "Just read it", description: "Nothing is kept." },
  { value: "add", label: "Put it with an old one", description: "Say which one.", note: true as const },
  { value: "new", label: "Start a new one", description: "Say its name.", note: true as const },
];

test("a question about a file is only a question, with a long name cut in its title too, and with no title of its own", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    for (const file of FILES) {
      const q = fileQuestion(file);
      const p = await s.plan(q.title, [q.title]);
      assert.equal((await s.ask(p.tasks[0].id, { ...q, choices: USES })).status, 201);
      assert.equal(h.app.svc.task(p.tasks[0].id).asks, true, q.title);
      assert.equal(s.stepsOf(p.id)[0].asks, true);
      const plain = await s.plan(q.title, [q.title]);
      await s.ask(plain.tasks[0].id, { body: q.body, choices: USES });
      assert.equal(h.app.svc.task(plain.tasks[0].id).asks, true, "by the first words of its text");
      const work = await s.plan("How should I use", ["How should I use"]);
      await s.ask(work.tasks[0].id, { ...q, choices: USES });
      assert.equal(h.app.svc.task(work.tasks[0].id).asks, undefined, "other words");
    }
  } finally {
    await h.close();
  }
});

test("a task list posted before the server knew: it says so when it's read, and stays stored as it was", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const only = await s.plan(START, [START]);
    await s.ask(only.tasks[0].id, { body: START, title: START, choices: YES_NO });
    const work = await s.plan("Week plan", ["Draft the page", "Check the page"]);
    await s.ask(work.tasks[0].id, { body: "Which theme?", title: "Which theme?", choices: YES_NO });
    // the old stored form: no step says asks
    const row = (planId: string) => h.app.db.prepare("SELECT id, meta FROM messages WHERE kind = 'plan' AND json_extract(meta, '$.planId') = ?").get(planId) as { id: string; meta: string };
    const old = JSON.parse(row(only.id).meta);
    for (const t of old.steps) delete t.asks;
    h.app.db.prepare("UPDATE messages SET meta = ? WHERE id = ?").run(JSON.stringify(old), row(only.id).id);
    const read = async (planId: string) => ((await s.owner.get(`/api/chats/${s.chat}/messages`)).json.messages as any[]).find((m) => m.meta?.planId === planId).meta.steps;
    assert.deepEqual((await read(only.id)).map((t: any) => t.asks), [true]);
    assert.deepEqual((await read(work.id)).map((t: any) => t.asks), [undefined, undefined]);
    assert.deepEqual(JSON.parse(row(only.id).meta), old, "nothing rewritten");
    const around = h.app.svc.messagesAround(s.chat, row(only.id).id).find((m: any) => m.id === row(only.id).id) as any;
    assert.equal(around.meta.steps[0].asks, true, "also when a search opens the chat there");
  } finally {
    await h.close();
  }
});

test("a task with a progress line of its own is work from then on; the lines around a question change nothing", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const { id: planId, tasks } = await s.plan(START, [START]);
    const tid = tasks[0].id;
    const set = (id: string, body: unknown) => s.service("PATCH", `/api/service/tasks/${id}`, body);
    const q = (await s.ask(tid, { body: START, title: START, choices: YES_NO, alone: true })).json.comment;
    await set(tid, { progress: "Waiting for an answer" });
    assert.equal(h.app.svc.task(tid).asks, true, "a line while it waits");
    await s.answer(tid, q.id, { choice: "yes" });
    await set(tid, { status: "working", progress: "Answered" });
    assert.equal(h.app.svc.task(tid).asks, true, "the line that comes with the answer");
    await set(tid, { progress: "Step 1 of 4" });
    assert.equal(h.app.svc.task(tid).asks, undefined, "work, whatever its service said before");
    assert.equal(s.stepsOf(planId)[0].asks, undefined, "its list is back");
    await set(tid, { progress: "" });
    await set(tid, { status: "done" });
    assert.equal(h.app.svc.task(tid).asks, undefined, "for good");
    assert.deepEqual((await s.seen(tid))[0].choices, YES_NO, "kept apart from the choices");
    // a question on a task that is work already
    const later = await s.plan("Start again?", ["Start again?"]);
    await set(later.tasks[0].id, { status: "working" });
    await set(later.tasks[0].id, { progress: "Step 1 of 2" });
    await s.ask(later.tasks[0].id, { body: "Start again?", choices: YES_NO });
    assert.equal(h.app.svc.task(later.tasks[0].id).asks, undefined);
  } finally {
    await h.close();
  }
});

test("a question nobody answered never looks answered: the newest one counts, not an earlier one with an answer", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    for (const status of ["cancelled", "done"]) {
      const { tasks } = await s.plan(START, [START]);
      const tid = tasks[0].id;
      const first = (await s.ask(tid, { body: START, title: START, choices: YES_NO })).json.comment.id;
      await s.answer(tid, first, { choice: "yes" });
      const second = (await s.ask(tid, { body: "In blue?", title: "In blue?", choices: YES_NO })).json.comment.id;
      await s.service("PATCH", `/api/service/tasks/${tid}`, { status });
      const f = h.app.svc.task(tid).finished;
      assert.deepEqual([f.how, f.by.type], [status, "agent"], "the second waits: nobody answered it");
      // the server still takes an answer there, as before; the web app offers none (isClosed)
      assert.equal((await s.answer(tid, second, { choice: "no" })).status, 201);
      assert.equal(h.app.svc.task(tid).status, status, "and the task stays closed");
      assert.equal(h.app.svc.task(tid).finished.how, "answered");
    }
  } finally {
    await h.close();
  }
});

test("a no is an answer: the finished question says who answered, whatever its service closed it with", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    for (const status of ["cancelled", "done"]) {
      const { tasks } = await s.plan(START, [START]);
      const q = (await s.ask(tasks[0].id, { body: START, title: START, choices: YES_NO })).json.comment.id;
      assert.equal((await s.answer(tasks[0].id, q, { choice: "no" })).status, 201);
      assert.equal((await s.service("PATCH", `/api/service/tasks/${tasks[0].id}`, { status })).status, 200);
      const f = h.app.svc.task(tasks[0].id).finished;
      assert.equal(f.how, "answered", status);
      assert.equal(f.by.id, s.me);
    }
    // work that is canceled after an answer is still canceled work
    const { tasks } = await s.plan("Week plan", ["Draft the page"]);
    const q = (await s.ask(tasks[0].id, { body: "Which theme?", choices: YES_NO })).json.comment.id;
    await s.answer(tasks[0].id, q, { choice: "no" });
    await s.service("PATCH", `/api/service/tasks/${tasks[0].id}`, { status: "cancelled" });
    assert.equal(h.app.svc.task(tasks[0].id).finished.how, "cancelled");
  } finally {
    await h.close();
  }
});

test("the button that opens the thing: http and https only, with a name, and nothing else in it", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const { tasks } = await s.plan(START, [START]);
    const tid = tasks[0].id;
    const ask = (link: unknown, more: Record<string, unknown> = {}) => s.ask(tid, { body: START, choices: YES_NO, link, ...more });
    for (const [link, why] of [
      [{ label: "Look at the page", url: "javascript:alert(1)" }, /http:\/\/ or https:\/\//],
      [{ label: "Look at the page", url: "data:text/html,x" }, /http:\/\/ or https:\/\//],
      [{ label: "Look at the page", url: "/board" }, /isn't an address/],
      [{ label: "Look at the page", url: "https://person:word@example.com/" }, /name or a password/],
      [{ label: "Look at the page", url: `https://example.com/${"x".repeat(2000)}` }, /at most 2000/],
      [{ label: " ", url: "https://example.com/" }, /button's name/],
      [{ label: "x".repeat(41), url: "https://example.com/" }, /button's name/],
      [{ label: "Look", url: "https://example.com/", target: "_self" }, /label and url only/],
      ["https://example.com/", /\{ label, url \}/],
    ] as const) {
      const r = await ask(link);
      assert.equal(r.status, 400, JSON.stringify(link));
      assert.match(r.json.error, why);
    }
    assert.equal((await s.ask(tid, { body: "A note.", link: { label: "Look", url: "https://example.com/" } })).status, 400, "only for a question");
    assert.equal((await s.seen(tid)).length, 0, "a refused question asks nothing");
    const ok = await ask({ label: "  Look at   the page ", url: "https://example.com/acme?page=1#top" });
    assert.equal(ok.status, 201, JSON.stringify(ok.json));
    const link = { label: "Look at the page", url: "https://example.com/acme?page=1#top" };
    assert.deepEqual(ok.json.comment.link, link);
    const [q] = await s.seen(tid);
    assert.deepEqual(q.link, link);
    assert.deepEqual(q.choices, YES_NO);
    assert.equal((await s.owner.del(`/api/tasks/${tid}/comments/${q.id}`)).status, 204);
    assert.equal((await s.seen(tid))[0].link, undefined, "it goes with a deleted question");
  } finally {
    await h.close();
  }
});

test("the words go with the choice in one answer, and the service sees what it saw before: the answer, then the person's comment", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const { tasks } = await s.plan("Week plan", ["Approve the brief"]);
    const tid = tasks[0].id;
    const q = (await s.ask(tid, { body: "Is the brief right?", choices: APPROVE })).json.comment.id;
    for (const [body, why] of [
      [{ choice: "approve", note: "Shorter." }, /doesn't take a note/],
      [{ choice: "change", note: "  " }, /empty/],
      [{ choice: "change", note: 3 }, /string/],
    ] as const) {
      const r = await s.answer(tid, q, body);
      assert.equal(r.status, 400);
      assert.match(r.json.error, why);
    }
    assert.equal((await s.seen(tid)).length, 1, "a refused answer stores nothing");
    assert.equal((await s.answer(tid, q, { choice: "change", note: "Make the headline shorter." })).status, 201);
    assert.equal(h.app.svc.task(tid).status, "working", "nothing more to wait for");
    const list = (await s.service("GET", `/api/service/tasks/${tid}/comments`)).json.comments as any[];
    assert.deepEqual(list.slice(1).map((c) => [c.answerTo, c.choice, c.body, c.author.id]), [
      [q, "change", "Ask for a change", s.me],
      [null, null, "Make the headline shorter.", s.me],
    ]);
    const mine = await s.seen(tid);
    assert.equal(noteOf(mine, mine[0])?.body, "Make the headline shorter.");
    // the old way, the choice first and a comment after it, still works
    const old = await s.plan("Month plan", ["Approve the map"]);
    const q2 = (await s.ask(old.tasks[0].id, { body: "Is the map right?", choices: APPROVE })).json.comment.id;
    await s.answer(old.tasks[0].id, q2, { choice: "change" });
    assert.equal(h.app.svc.task(old.tasks[0].id).status, "needs_you");
    await s.owner.post(`/api/tasks/${old.tasks[0].id}/comments`, { body: "One page less." });
    assert.equal(h.app.svc.task(old.tasks[0].id).status, "working");
  } finally {
    await h.close();
  }
});

test("one name: a question follows a rename, asked before it or after it, and its service still reads its own words", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const start = h.app.svc.insertMessage({ chatId: s.chat, authorType: "user", authorId: s.me, kind: "text", body: "Please design a page for the week.", meta: {} });
    const planGroup = { key: "design:week-page", name: "Week page", messageId: start.id };
    const asks = (what: string) => `Is the ${what} of Week page right?`;
    const choices = [{ value: "approve", label: "Approve", description: "Week page goes on.", decided: "The brief of Week page is approved." }, APPROVE[1]];
    const first = await s.plan(asks("brief"), [asks("brief")], { planGroup });
    const tid = first.tasks[0].id;
    const q = (await s.ask(tid, { title: asks("brief"), body: "Week page has five screens. The Week pages of last year had six.", choices, link: { label: "Look at the brief", url: "https://example.com/Week page" } })).json.comment;
    const other = await s.plan("Another page", ["Another page"]);
    const q0 = (await s.ask(other.tasks[0].id, { body: "Is Week page the one you mean?", choices: YES_NO })).json.comment.id;

    assert.equal((await s.owner.post(`/api/plan-groups/${first.group.id}/naming`, { name: "Acme week" })).status, 200);
    let mine = (await s.seen(tid))[0];
    assert.equal(mine.title, "Is the brief of Acme week right?");
    assert.equal(mine.body, "Acme week has five screens. The Week pages of last year had six.", "whole words only");
    assert.equal(mine.choices[0].description, "Acme week goes on.");
    assert.equal(mine.link.url, "https://example.com/Week%20page", "an address stays");
    const t = h.app.svc.task(tid);
    assert.equal(t.title, mine.title, "the card and the question have one name");
    assert.equal(t.openQuestion.title, mine.title);
    assert.equal(t.asks, true, "still only a question");
    assert.equal((await s.seen(other.tasks[0].id))[0].body, "Is Week page the one you mean?", "a question of another plan stays");
    assert.ok(q0);
    // the service knows its question by its words
    const theirs = (await s.service("GET", `/api/service/tasks/${tid}/comments`)).json.comments[0];
    assert.deepEqual([theirs.title, theirs.body, theirs.choices], [q.title, q.body, choices]);

    // asked after the rename, with the name the service still has
    const second = await s.plan(asks("map"), [asks("map")], { planGroup });
    const late = await s.ask(second.tasks[0].id, { title: asks("map"), body: "The map of Week page.", choices });
    assert.equal(late.json.comment.title, asks("map"), "the service gets its words back");
    assert.equal((await s.seen(second.tasks[0].id))[0].title, "Is the map of Acme week right?");
    assert.equal(h.app.svc.task(second.tasks[0].id).asks, true);

    // renamed once more: both follow, and so does an answered line
    assert.equal((await s.answer(tid, q.id, { choice: "approve" })).status, 201);
    assert.equal((await s.owner.patch(`/api/plan-groups/${first.group.id}`, { name: "Acme month" })).status, 200);
    mine = (await s.seen(tid))[0];
    assert.equal(mine.title, "Is the brief of Acme month right?");
    assert.equal(mine.choices[0].decided, "The brief of Acme month is approved.");
    assert.equal(h.app.svc.task(tid).answered.decided, "The brief of Acme month is approved.");
    assert.equal((await s.seen(second.tasks[0].id))[0].title, "Is the map of Acme month right?");
  } finally {
    await h.close();
  }
});

// ---- the web app's rules, pure

let n = 0;
const agent = { type: "agent" as const, id: "a_1", name: "Designer" };
const personA = { type: "user" as const, id: "u_a", name: "Person A" };
const comment = (over: Partial<TaskComment> = {}): TaskComment => ({ id: `c${++n}`, taskId: "t1", author: agent, body: "A note.", createdAt: n * 1000, deleted: false, ...over });
const question = (over: Partial<TaskComment> = {}) => comment({ title: START, body: START, choices: YES_NO, answer: null, ...over });

test("one text field: the change itself on an approval, turned by a button elsewhere, else the person's own words", () => {
  const approval = { choices: APPROVE, ownAnswer: true as const };
  assert.deepEqual(answerField(approval), { value: "change", label: "Ask for a change" });
  assert.deepEqual(buttonChoices(approval).map((c) => c.value), ["approve"], "the field needs no button beside it");
  assert.deepEqual(fieldAnswer(answerField(approval)!, "Shorter."), { choice: "change", note: "Shorter." });
  const notes = { choices: [{ value: "add", label: "Add to one", note: true as const }, { value: "new", label: "Start one", note: true as const, description: "Give it a name." }, { value: "no", label: "No" }] };
  assert.equal(answerField(notes), null, "no field before a click");
  assert.equal(buttonChoices(notes).length, 3);
  assert.deepEqual(answerField(notes, "new"), { value: "new", label: "Start one", hint: "Give it a name." });
  const own = { choices: YES_NO, ownAnswer: true as const };
  assert.deepEqual(answerField(own), { value: "own", label: "Or say it in your own words" });
  assert.deepEqual(fieldAnswer(answerField(own)!, "Later."), { text: "Later." });
  assert.equal(answerField({ choices: YES_NO }), null);
  // a reason to give with a no never turns the person's own words into that no
  const refute = { choices: [{ value: "affirm", label: "Yes" }, { value: "refute", label: "No, it's fine", note: true as const }], ownAnswer: true as const };
  assert.equal(answerField(refute)!.value, "own");
  assert.equal(answerField(refute, "refute")!.value, "refute");
});

test("the field on an approval says it asks for a change, whatever the choice is called; a second click turns a field back", () => {
  const approval = { choices: [APPROVE[0], { value: "other", label: "Something else", note: true as const }] };
  assert.deepEqual(answerField(approval), { value: "other", label: "Ask for a change" });
  const notes = { choices: [{ value: "add", label: "Add to one", note: true as const }, { value: "new", label: "Start one", note: true as const }], ownAnswer: true as const };
  let now = turn("", "add");
  assert.equal(answerField(notes, now)!.label, "Add to one");
  now = turn(now, "new");
  assert.equal(answerField(notes, now)!.label, "Start one");
  now = turn(now, "new");
  assert.equal(answerField(notes, now)!.label, "Or say it in your own words");
});

test("the words beside an answer are the answerer's own, never another person's", () => {
  const q = question({ choices: APPROVE, answer: { by: personA, choice: "change", at: 1 } });
  const own = comment({ author: personA, body: "Shorter." });
  const other = comment({ author: { type: "user", id: "u_b", name: "Person B" }, body: "I like it." });
  assert.equal(noteOf([q, own, other], q)?.body, "Shorter.");
  assert.equal(noteOf([q, other], q), undefined);
  assert.equal(noteOf([q, other, own], q), undefined, "the task went on with the first comment, so a later one isn't the note");
});

test("a finished task has nothing to answer", () => {
  assert.deepEqual((["todo", "working", "checking", "needs_you", "done", "cancelled", undefined] as const).map(isClosed), [false, false, false, false, true, true, false]);
});

test("a cut title: the whole question heads the card, and no word of the text is lost", () => {
  const title = "Should I take the damaged tools out of the list on the…?";
  const whole = "Should I take the damaged tools out of the list on the first page and delete their bookings?";
  const words = (s: string) => s.replace(/[*`]/g, "").split(/\s+/).filter(Boolean);
  for (const [cut, body, head] of [
    [title, whole, whole],
    [title, `${whole} There are four.`, whole],
    [title, `**${whole}**\n\nThere are four.`, whole],
    [title.replace("?", ""), `${whole} There are four.`, whole],
    [title, "Should I take the damaged tools out of the list on the next page? Then again: and delete their bookings?", "Should I take the damaged tools out of the list on the next page?"],
    [title, "It deletes their bookings too.", title], // the sentence isn't there: the title as it came, the text whole
    ["Which theme?", "Which theme? Light reads better.", "Which theme?"],
  ]) {
    const q = { title: cut, body };
    assert.equal(wholeTitle(q), head, body);
    assert.equal(questionHeading(q), head, "the window's title is the same");
    const seen = words(`${head} ${textUnderTitle(cut, body)}`);
    for (const w of words(body)) assert.ok(seen.includes(w), `"${w}" is on the card: ${body}`);
  }
  // the message is left out only when the card says all of it
  assert.equal(onlyAsks(`A question for you: ${title}`, { title, body: whole }), true);
  assert.equal(onlyAsks(whole, { title, body: whole }), true);
  assert.equal(onlyAsks(`A question for you: ${whole}`, { title, body: "There are four." }), false, "it says more than the card");
});

test("the title once: what the text says after it, also for a cut title, and a text in other words whole", () => {
  assert.equal(readFileSync(join(import.meta.dirname, "../web/src/samequestion.ts"), "utf8"), readFileSync(join(import.meta.dirname, "../server/src/samequestion.ts"), "utf8"), "one rule, on both sides");
  for (const file of FILES) {
    const q = fileQuestion(file);
    assert.equal(textUnderTitle(q.title, q.body), "There are none yet.", q.title);
    assert.ok(onlyAsks(`A question for you: ${q.title}`, q));
    assert.ok(onlyAsks(`A question for you: How should I use ${file}?`, q), "the message with the whole name");
  }
  assert.ok(fileQuestion(FILES[1]).title.endsWith("…?"), "the second one is cut");
  for (const [title, body, left] of [
    ["Which theme?", "Which theme?", ""],
    ["Which theme?", "**Which theme?** Light reads better.", "Light reads better."],
    ["Which theme?", "Which theme?\n\nLight reads better.\n\nDark saves power.", "Light reads better.\n\nDark saves power."],
    ["The brief of Week plan", "The brief of Week plan. It has five pages.", "It has five pages."],
    ["Which theme", "Which theme should the page use?", "Which theme should the page use?"],
    ["Which theme?", "Light or dark: which theme?", "Light or dark: which theme?"],
    ["Which theme?", "**Which theme? Light reads better.**", "**Which theme? Light reads better.**"],
    ["How should I use example…?", "How should I change example one? It is new.", "How should I change example one? It is new."],
    ["", "Which theme?", "Which theme?"],
  ] as const)
    assert.equal(textUnderTitle(title, body), left, body);
  for (const { sameQuestion } of [webWords, serverWords]) {
    assert.ok(sameQuestion("How should I use example_one.txt?", "How should I use **example_one.txt**?"));
    assert.ok(!sameQuestion("How should I use example_one.txt?", "How should I use example_two.txt?"));
    assert.ok(!sameQuestion("Which…?", "Which theme?"), "too short to tell");
  }
});

test("the line after the answer: the choice's words and who chose it, nothing else", () => {
  const line = (over: Partial<TaskComment>) => chosenLine(answerParts(question(over))!, "Person A");
  assert.equal(line({ choices: USES, answer: { by: personA, choice: "read", at: 1 } }), "Just read it, chosen by Person A");
  assert.equal(line({ choices: [{ value: "yes", label: "Yes.", decided: "The design starts." }], answer: { by: personA, choice: "yes", at: 1 } }), "Yes, chosen by Person A");
  assert.equal(line({ choices: [{ value: "none", label: "No header", menu: "Header" }], answer: { by: personA, choice: "none", at: 1 } }), "Header: No header, chosen by Person A");
  assert.equal(line({ answer: { by: personA, choice: "own", text: "Only on Mondays.", at: 1 } }), '"Only on Mondays.", written by Person A');
  assert.equal(line({ answer: { by: personA, choice: "own", text: "x".repeat(81), at: 1 } }), "Own answer, written by Person A");
});

test("no task list for a question: only while the chat shows the question, and never for a list with work in it", () => {
  const list = (id: string, steps: unknown[]) => ({ id, kind: "plan", meta: { planId: id, steps } });
  const said = (taskId: string) => ({ id: `m_${taskId}`, kind: "text", meta: { question: { taskId, title: "" } } });
  const q = (id: string, more = {}) => ({ id, asks: true, ...more });
  assert.deepEqual([...questionLists([list("p1", [q("t1")]), said("t1")])], ["p1"]);
  assert.deepEqual([...questionLists([list("p1", [q("t1")])])], [], "no message shows it: the list stays");
  assert.deepEqual([...questionLists([list("p1", [q("t1"), { id: "t2" }]), said("t1"), said("t2")])], [], "work beside it");
  assert.deepEqual([...questionLists([list("p1", [q("t1", { stopped: { summary: "" } })]), said("t1")])], [], "a stop has its button there");
  assert.deepEqual([...questionLists([list("p1", []), { id: "m", kind: "plan" }])], []);
});

test("the question's window: for a question alone before and after its answer, for work only while its question waits", () => {
  const q = question();
  const done = question({ answer: { by: personA, choice: "no", at: 1 } });
  const w = (over: Partial<Task>) => ({ status: "needs_you", ...over }) as Task;
  assert.equal(questionWindow(w({ asks: true }), null), "loading");
  assert.deepEqual(questionWindow(w({ asks: true }), [q]), { q, note: false });
  for (const status of ["working", "done", "cancelled"] as const) assert.deepEqual(questionWindow(w({ asks: true, status }), [done]), { q: done, note: false }, status);
  assert.deepEqual(questionWindow(w({}), [q]), { q, note: false });
  assert.equal(questionWindow(w({ status: "working" }), [done]), null, "the work goes on: the task's window");
  assert.equal(questionWindow(w({}), []), null, "nothing asked on a card: the Answer box");
  assert.equal(questionWindow(w({}), [done, comment()]), null, "an open question after the answer");
  assert.equal(questionWindow(w({ asks: true, stopped: { summary: "", reason: "", retry: true, at: 1, retried: null } }), [q]), null, "a stop goes first");
  const change = question({ choices: APPROVE, answer: { by: personA, choice: "change", at: 1 } });
  assert.deepEqual(questionWindow(w({}), [change]), { q: change, note: true });
});

test("the title of a question's window, its line after the answer, and no task list named on its card", () => {
  assert.equal(questionHeading({ title: START, body: "x" }), START);
  assert.equal(questionHeading({ body: "**Which theme?**\n\nLight reads better." }), "Which theme?");
  assert.equal(questionHeading({ body: "Two lines\nof one paragraph" }), "");
  assert.equal(questionHeading({ body: "x".repeat(201) }), "");
  const line = (over: Partial<TaskComment>) => shortLead(answerParts(question(over))!, "Person A");
  assert.equal(line({ answer: { by: personA, choice: "no", at: 1 } }), "No. Person A chose this");
  assert.equal(line({ answer: { by: personA, choice: "own", text: "Later.", at: 1 } }), 'Person A answered in their own words: "Later."');
  assert.equal(line({ choices: [{ value: "yes", label: "Yes", decided: "The design starts." }], answer: { by: personA, choice: "yes", at: 1 } }), "The design starts. Person A chose this");
  assert.equal(cardPlan({ planId: "p1", asks: true }, [], { p1: START }), null);
  assert.equal(cardPlan({ planId: "p1" }, [], { p1: "Week plan" })?.name, "Week plan");
});
