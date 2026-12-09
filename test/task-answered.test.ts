// SPDX-License-Identifier: AGPL-3.0-only
// A task leaves Needs you as soon as a person answers it (server/src/taskanswered.ts): the answer moves
// it to Working, clears its stale progress line and sets `answered`; a second question that still waits
// keeps it there; a choice marked `note: true` waits for the person's next comment; a new question puts
// it back. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, Client, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { parseChoices } from "../server/src/taskcomments.ts";

const svcCall = (h: Harness, t: string) => async (method: string, path: string, body?: unknown) => {
  const r = await fetch(h.url + path, {
    method,
    headers: { authorization: `Bearer ${t}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json().catch(() => null)) as any };
};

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
  const task = h.app.svc.createTask({ chatId: chat.id, title: "Draft the landing page", assigneeType: "agent", assigneeId: designer.id, createdBy: aid });
  const ask = async (body: string, choices: unknown = APPROVAL) => {
    // as a program does: the card at Needs you, then the question
    assert.equal((await service("PATCH", `/api/service/tasks/${task.id}`, { status: "needs_you", progress: "Waiting for your review" })).status, 200);
    const q = await service("POST", `/api/service/tasks/${task.id}/comments`, { body, choices });
    assert.equal(q.status, 201, JSON.stringify(q.json));
    return q.json.comment;
  };
  const answer = (qid: string, choice: string) => a.post(`/api/tasks/${task.id}/comments/${qid}/answer`, { choice });
  const t = () => h.app.svc.task(task.id);
  return { a, aid, designer, service, task, ask, answer, t };
}

test("an answer moves the task to Working at once, clears the waiting progress line, and says who answered what", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const q = await s.ask("Approve the brief?");
    assert.equal(s.t().status, "needs_you");
    assert.equal(s.t().answered, null);
    const events: any[] = [];
    const off = h.app.svc.bus.onEvent((e: any) => events.push(e));
    const r = await s.answer(q.id, "approve");
    assert.equal(r.status, 201);
    const t = s.t();
    assert.equal(t.status, "working");
    assert.equal(t.progress, "", "the line written while it waited is gone");
    assert.deepEqual(t.answered, { by: { type: "user", id: s.aid, name: "Person A" }, label: "Approve", at: r.json.comment.createdAt, question: "Approve the brief?" });
    assert.equal(t.statusBy, null, "a person's answer isn't a person's status change");
    const last = events.filter((e) => e.type === "task").at(-1);
    assert.equal(events.filter((e) => e.type === "task").length, 1, "one task event, after the comments");
    assert.equal(last?.task.status, "working", "the task event carries the move, so the board updates at once");
    assert.deepEqual(last?.task.answered, t.answered);
    off();
    // the program reads the answer as before, and setting Working again changes nothing
    assert.equal((await s.service("PATCH", `/api/service/tasks/${s.task.id}`, { status: "working", progress: "Making the change" })).status, 200);
    assert.deepEqual(s.t().answered, t.answered, "still set while the move stands");
    // a new question: back to Needs you, and the old answer no longer shows
    await s.ask("Approve the map?");
    assert.equal(s.t().status, "needs_you");
    assert.equal(s.t().answered, null);
    // done: no longer shown either
    const q2 = (await s.service("GET", `/api/service/tasks/${s.task.id}/comments`)).json.comments.at(-1);
    await s.answer(q2.id, "approve");
    assert.equal(s.t().status, "working");
    assert.equal(s.t().answered?.label, "Approve");
    assert.equal((await s.service("PATCH", `/api/service/tasks/${s.task.id}`, { status: "done" })).status, 200);
    assert.equal(s.t().answered, null);
  } finally {
    await h.close();
  }
});

test("while another question still waits, the task stays at Needs you; the last answer moves it", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const q1 = await s.ask("Approve the brief?");
    const q2 = (await s.service("POST", `/api/service/tasks/${s.task.id}/comments`, { body: "Keep the pricing section?", choices: [{ value: "keep", label: "Keep it" }, { value: "drop", label: "Drop it" }] })).json.comment;
    await s.answer(q1.id, "approve");
    assert.equal(s.t().status, "needs_you");
    assert.equal(s.t().answered, null);
    await s.answer(q2.id, "drop");
    assert.equal(s.t().status, "working");
    assert.equal(s.t().answered?.label, "Drop it");
  } finally {
    await h.close();
  }
});

test("a choice marked note waits for the person's next comment, then the task goes on", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const q = await s.ask("Approve the brief?");
    assert.deepEqual(q.choices, APPROVAL, "the note mark is kept and shown");
    await s.answer(q.id, "change");
    assert.equal(s.t().status, "needs_you", "it waits for the note");
    assert.equal(s.t().answered, null);
    // the agent's own comment isn't the note
    assert.equal((await s.service("POST", `/api/service/tasks/${s.task.id}/comments`, { body: "Noted, waiting for what to change." })).status, 201);
    assert.equal(s.t().status, "needs_you");
    const note = await s.a.post(`/api/tasks/${s.task.id}/comments`, { body: "Make the header shorter." });
    assert.equal(note.status, 201);
    const t = s.t();
    assert.equal(t.status, "working");
    assert.equal(t.progress, "");
    assert.equal(t.answered?.label, "Ask for a change");
    // a later comment changes nothing more
    assert.equal((await s.service("PATCH", `/api/service/tasks/${s.task.id}`, { status: "needs_you" })).status, 200);
    await s.a.post(`/api/tasks/${s.task.id}/comments`, { body: "One more thing." });
    assert.equal(s.t().status, "needs_you", "only the first comment after the answer is the note");
  } finally {
    await h.close();
  }
});

test("an answer on a task that isn't at Needs you leaves its status alone", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const q = await s.ask("Approve the brief?");
    // a finished task keeps its status while the question waits (taskwaiting.ts)
    assert.equal((await s.service("PATCH", `/api/service/tasks/${s.task.id}`, { status: "done" })).status, 200);
    await s.answer(q.id, "approve");
    assert.equal(s.t().status, "done");
    assert.equal(s.t().answered, null);
  } finally {
    await h.close();
  }
});

test("a choice's note is true or false; false or absent is an ordinary choice", () => {
  assert.deepEqual(parseChoices([{ value: "a", label: "A", note: true }, { value: "b", label: "B", note: false }, { value: "c", label: "C" }]), [{ value: "a", label: "A", note: true }, { value: "b", label: "B" }, { value: "c", label: "C" }]);
  assert.throws(() => parseChoices([{ value: "a", label: "A", note: "yes" }, { value: "b", label: "B" }]), /choice 1's note must be true or false/);
});
