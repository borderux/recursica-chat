// SPDX-License-Identifier: AGPL-3.0-only
// A task that waits on a person's answer is at Needs you (server/src/taskwaiting.ts): an agent or a
// service that sets an open status on it stores needs_you instead; a question moves it there; the pass at
// server start fixes tasks stored at another open status; finished tasks and people's moves are left
// alone; and an answer still moves it on, the same way taskanswered.ts does. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, Client, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { holdWaitingTasks, waitsOnPerson } from "../server/src/taskwaiting.ts";
import { holdStoppedTasks } from "../server/src/taskstopped.ts";

const svcCall = (h: Harness, t: string) => async (method: string, path: string, body?: unknown) => {
  const r = await fetch(h.url + path, {
    method,
    headers: { authorization: `Bearer ${t}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json().catch(() => null)) as any };
};

const PICK = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];
const APPROVAL = [
  { value: "approve", label: "Approve" },
  { value: "change", label: "Ask for a change", note: true },
];

async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const r = await owner.post("/api/users", { email: "person-a@example.com", name: "Person A", password: "example-password-1", role: "member" });
  const a = new Client(h.url);
  assert.equal((await a.post("/api/login", { email: "person-a@example.com", password: "example-password-1" })).status, 200);
  const aid = r.json.user.id as string;
  const designer = await mockAgent(owner, "designer");
  const db = h.app.db;
  serviceCommand(db, "service-create", ["example-service"]);
  serviceCommand(db, "service-drive", ["example-service", "designer"]);
  const service = svcCall(h, serviceCommand(db, "service-token", ["example-service"]).stdout ?? "");
  const chat = (await a.post("/api/chats", { name: "acme launch", agents: [designer.id] })).json.chat;
  const newTask = (title: string, planId?: string) => h.app.svc.createTask({ chatId: chat.id, title, assigneeType: "agent", assigneeId: designer.id, planId, createdBy: aid });
  const task = newTask("Draft the landing page");
  const set = async (status: string, tid = task.id) => {
    const p = await service("PATCH", `/api/service/tasks/${tid}`, { status });
    assert.equal(p.status, 200, JSON.stringify(p.json));
    return p.json.task;
  };
  const ask = async (body: string, choices: unknown = PICK, tid = task.id) => {
    const q = await service("POST", `/api/service/tasks/${tid}/comments`, { body, choices });
    assert.equal(q.status, 201, JSON.stringify(q.json));
    return q.json.comment;
  };
  const answer = (qid: string, choice: string, tid = task.id) => a.post(`/api/tasks/${tid}/comments/${qid}/answer`, { choice });
  const t = (tid = task.id) => h.app.svc.task(tid);
  return { owner, a, aid, designer, service, chat, task, newTask, set, ask, answer, t };
}

test("after a restart, the program's Working on a task whose question waits stays at Needs you, and the answer still moves it on", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    await s.set("needs_you");
    const q = await s.ask("Which theme?");
    assert.equal(s.t().status, "needs_you");
    // the program restarts: it picks the stage up and sets the task to Working, its question already asked
    const back = await s.set("working");
    assert.equal(back.status, "needs_you", "the route answers the stored task");
    assert.equal(s.t().status, "needs_you");
    assert.equal((await s.set("todo")).status, "needs_you");
    assert.equal((await s.set("checking")).status, "needs_you");
    // a person answers: Working at once, and the program's next Working stays Working
    assert.equal((await s.answer(q.id, "dark")).status, 201);
    assert.equal(s.t().status, "working");
    assert.equal(s.t().answered?.label, "Dark");
    assert.equal((await s.set("working")).status, "working");
    assert.equal(s.t().answered?.label, "Dark", "the move still stands");
    assert.equal((await s.set("checking")).status, "checking");
  } finally {
    await h.close();
  }
});

test("a note choice holds the task at Needs you until the person's comment comes, then it goes on", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const q = await s.ask("Approve the draft?", APPROVAL);
    await s.answer(q.id, "change");
    assert.equal(s.t().status, "needs_you", "it waits for the note");
    assert.equal(s.t().openQuestions, 0);
    assert.equal(waitsOnPerson(h.app.db, s.task.id), true);
    // the program restarts before the note comes
    assert.equal((await s.set("working")).status, "needs_you");
    // the agent's own comment isn't the note
    assert.equal((await s.service("POST", `/api/service/tasks/${s.task.id}/comments`, { body: "Waiting for what to change." })).status, 201);
    assert.equal((await s.set("working")).status, "needs_you");
    // the note: Working, and nothing puts it back
    assert.equal((await s.a.post(`/api/tasks/${s.task.id}/comments`, { body: "Make the header shorter." })).status, 201);
    assert.equal(s.t().status, "working");
    assert.equal(s.t().answered?.label, "Ask for a change");
    assert.equal(waitsOnPerson(h.app.db, s.task.id), false);
    assert.equal((await s.set("working")).status, "working");
  } finally {
    await h.close();
  }
});

test("a note still to come on the latest question keeps the task at Needs you when an older question is answered", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const q1 = await s.ask("Which theme?");
    const q2 = await s.ask("Approve the draft?", APPROVAL);
    await s.answer(q2.id, "change");
    await s.answer(q1.id, "light");
    assert.equal(s.t().status, "needs_you", "the answer doesn't move it while the note waits");
    assert.equal((await s.set("working")).status, "needs_you");
    await s.a.post(`/api/tasks/${s.task.id}/comments`, { body: "Shorten the title." });
    assert.equal(s.t().status, "working");
    assert.equal((await s.set("working")).status, "working");
  } finally {
    await h.close();
  }
});

test("done and cancelled pass through; a cancelled task with an old question is never reopened", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    await s.ask("Which theme?");
    assert.equal((await s.set("done")).status, "done");
    assert.equal(s.t().status, "done");
    const other = s.newTask("Draft the copy");
    await s.ask("Which tone?", PICK, other.id);
    assert.equal((await s.set("cancelled", other.id)).status, "cancelled");
    // a question on a finished task changes no status
    await s.ask("One more?", PICK, other.id);
    assert.equal(s.t(other.id).status, "cancelled");
    // nor does the start pass
    assert.equal(holdWaitingTasks(h.app), 0);
    assert.equal(s.t().status, "done");
    assert.equal(s.t(other.id).status, "cancelled");
  } finally {
    await h.close();
  }
});

test("a question on a task at To do, Working or Checking moves it to Needs you, with the task event and its plan card", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const planId = "plan_example";
    const steps = ["Draft the landing page", "Draft the screens", "Check the screens"].map((x) => s.newTask(x, planId));
    const card = h.app.svc.insertMessage({ chatId: s.chat.id, authorType: "agent", authorId: s.designer.id, kind: "plan", body: "Example plan", meta: { planId, steps } });
    const stepsOnCard = () => (h.app.db.prepare("SELECT meta FROM messages WHERE id = ?").get(card.id) as any).meta;
    for (const [i, status] of ["todo", "working", "checking"].entries()) {
      const tid = steps[i].id;
      if (status !== "todo") await s.set(status, tid);
      const events: any[] = [];
      const off = h.app.svc.bus.onEvent((e: any) => events.push(e));
      await s.ask("Which theme?", PICK, tid);
      off();
      assert.equal(s.t(tid).status, "needs_you", `from ${status}`);
      assert.equal(events.filter((e) => e.type === "task").at(-1)?.task.status, "needs_you", "the task event carries the move");
      assert.equal(JSON.parse(stepsOnCard()).steps[i].status, "needs_you", "the plan card shows it");
    }
    // a comment without choices moves nothing
    const plain = s.newTask("Write the notes");
    await s.set("working", plain.id);
    assert.equal((await s.service("POST", `/api/service/tasks/${plain.id}/comments`, { body: "Started." })).status, 201);
    assert.equal(s.t(plain.id).status, "working");
  } finally {
    await h.close();
  }
});

test("the agent's task_update tool follows the same rule", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const ctx = { agent: h.app.svc.agent(s.designer.id)!, chatId: s.chat.id, requester: { type: "user" as const, id: s.aid } };
    const q = await s.ask("Which theme?");
    const r = await h.app.gateway.call("task_update", { id: s.task.id, status: "working" }, ctx);
    assert.equal(r.isError, false);
    assert.match(r.text, /is now needs_you/);
    assert.equal(s.t().status, "needs_you");
    await s.answer(q.id, "light");
    assert.equal(s.t().status, "working");
    assert.match((await h.app.gateway.call("task_update", { id: s.task.id, status: "working" }, ctx)).text, /is now working/);
    await s.ask("Which font?");
    assert.match((await h.app.gateway.call("task_update", { id: s.task.id, status: "cancelled" }, ctx)).text, /is now cancelled/);
    assert.equal(s.t().status, "cancelled");
  } finally {
    await h.close();
  }
});

test("the start pass moves open tasks whose question waits to Needs you, and leaves finished, archived and stopped ones", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const db = h.app.db;
    const setRaw = (tid: string, status: string) => db.prepare("UPDATE tasks SET status = ? WHERE id = ?").run(status, tid);
    const asked = async (title: string, status: string) => {
      const t = s.newTask(title);
      await s.ask("Which theme?", PICK, t.id);
      setRaw(t.id, status); // as stored before the rule, or in a restored save
      return t.id;
    };
    const working = await asked("Draft the landing page again", "working");
    const todo = await asked("Draft the screens", "todo");
    const checking = await asked("Check the screens", "checking");
    const done = await asked("Ship the screens", "done");
    const cancelled = await asked("Drop the screens", "cancelled");
    const archived = await asked("Old screens", "working");
    db.prepare("UPDATE tasks SET archived_at = ? WHERE id = ?").run(Date.now(), archived);
    const otherChat = (await s.a.post("/api/chats", { name: "example-app", agents: [s.designer.id] })).json.chat;
    const inArchivedChat = h.app.svc.createTask({ chatId: otherChat.id, title: "Archived chat's task", assigneeType: "agent", assigneeId: s.designer.id, createdBy: s.aid });
    await s.ask("Which theme?", PICK, inArchivedChat.id);
    setRaw(inArchivedChat.id, "working");
    db.prepare("UPDATE chats SET archived_at = ? WHERE id = ?").run(Date.now(), otherChat.id);
    const stopped = await asked("Stopped screens", "working");
    assert.equal((await s.service("PUT", `/api/service/tasks/${stopped}/stopped`, { summary: "The build failed.", retry: "build the screens" })).status, 200);
    assert.equal(s.t(stopped).status, "needs_you");
    const quiet = s.newTask("No question here");
    setRaw(quiet.id, "working");

    assert.equal(holdWaitingTasks(h.app), 3);
    for (const tid of [working, todo, checking]) assert.equal(s.t(tid).status, "needs_you");
    assert.equal(s.t(done).status, "done");
    assert.equal(s.t(cancelled).status, "cancelled");
    assert.equal(s.t(archived).status, "working");
    assert.equal(s.t(inArchivedChat.id).status, "working");
    assert.ok(s.t(stopped).stopped, "the stop still stands");
    // an answer to a question it had doesn't start it: a person clicks Try again for that
    const open = (await s.a.get(`/api/tasks/${stopped}/comments`)).json.comments.find((c: any) => c.choices);
    assert.equal((await s.a.post(`/api/tasks/${stopped}/comments/${open.id}/answer`, { choice: open.choices[0].value })).status, 201);
    assert.equal(s.t(stopped).status, "needs_you");
    assert.ok(s.t(stopped).stopped, "still stopped");
    // a stop kept from when stops stood in To do moves at the start, once; one someone clicked stays
    db.prepare("UPDATE task_stopped SET status = 'todo' WHERE task_id = ?").run(stopped);
    setRaw(stopped, "todo");
    assert.equal(holdStoppedTasks(h.app), 1);
    assert.equal(s.t(stopped).status, "needs_you");
    assert.ok(s.t(stopped).stopped, "the same stop");
    assert.equal(holdStoppedTasks(h.app), 0);
    assert.equal((await s.a.post(`/api/tasks/${stopped}/retry`, {})).status, 200);
    assert.equal(holdStoppedTasks(h.app), 0);
    assert.equal(s.t(stopped).status, "todo", "it waits for its agent");
    // a stop its task had left long before is removed, so it can't stand again
    const left = s.newTask("Left behind").id;
    assert.equal((await s.service("PUT", `/api/service/tasks/${left}/stopped`, { summary: "The build failed." })).status, 200);
    db.prepare("UPDATE task_stopped SET status = 'todo' WHERE task_id = ?").run(left);
    setRaw(left, "working");
    assert.equal(holdStoppedTasks(h.app), 0);
    setRaw(left, "todo");
    assert.equal(s.t(left).stopped, null);
    assert.equal(s.t(quiet.id).status, "working");
    assert.equal(holdWaitingTasks(h.app), 0, "a second pass finds nothing");
  } finally {
    await h.close();
  }
});

test("people's own status moves don't come through the rule", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    // a person's task, with a question an agent asked on it
    const mine = h.app.svc.createTask({ chatId: s.chat.id, title: "Pick the colors", createdBy: s.aid });
    h.app.svc.updateTask(mine.id, { assigneeType: "user", assigneeId: s.aid });
    const { addComment } = await import("../server/src/taskcomments.ts");
    addComment(h.app, mine.id, { type: "agent", id: s.designer.id }, "Which theme?", Date.now(), PICK);
    assert.equal(s.t(mine.id).status, "needs_you");
    const r = await s.a.patch(`/api/tasks/${mine.id}`, { status: "working" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(s.t(mine.id).status, "working", "a person's move stands");
  } finally {
    await h.close();
  }
});
