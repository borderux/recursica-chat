// SPDX-License-Identifier: AGPL-3.0-only
// A task its agent stopped on a failure (server/src/taskstopped.ts): the service marks it stopped with one
// plain sentence, the full reason and what "Try again" asks; it waits in Needs you; a person's
// "Try again" asks the agent, once, and the chat says who asked; the agent moving it on clears the stop.
// Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, Client, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { parseStop } from "../server/src/taskstopped.ts";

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

async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const ownerId = (await owner.get("/api/me")).json.user.id;
  const a = await person(h, owner, "Person A", "person-a@example.com");
  const b = await person(h, owner, "Person B", "person-b@example.com");
  const outsider = await person(h, owner, "Person C", "person-c@example.com");
  const designer = await mockAgent(owner, "designer");
  const db = h.app.db;
  serviceCommand(db, "service-create", ["example-service"]);
  serviceCommand(db, "service-drive", ["example-service", "designer"]);
  const token = serviceCommand(db, "service-token", ["example-service"]).stdout ?? "";
  const service = svcCall(h, token);
  const chat = (await a.c.post("/api/chats", { name: "acme launch", users: [b.id, ownerId], agents: [designer.id] })).json.chat;
  const task = h.app.svc.createTask({ chatId: chat.id, title: "Approve the frame of Week plan", assigneeType: "agent", assigneeId: designer.id, createdBy: a.id });
  h.app.svc.updateTask(task.id, { status: "working" });
  h.app.svc.setTaskProgress(task.id, "Building the frame");
  return { a, b, outsider, designer, service, chat, task };
}

const STOP = { summary: "The frame couldn't be built: its check failed three times.", reason: "frame check: 3 of 3 runs failed (type error in Header.tsx)", retry: "map week-plan-20261206" };

test("a service stops a task: Needs you, since a person goes first; one sentence, the full reason; the progress line cleared", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const r = await s.service("PUT", `/api/service/tasks/${s.task.id}/stopped`, STOP);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.task.status, "needs_you");
    assert.equal(r.json.task.progress, "");
    assert.deepEqual(r.json.task.stopped, { summary: STOP.summary, reason: STOP.reason, retry: true, at: r.json.task.stopped.at, retried: null });
    const seen = (await s.a.c.get("/api/tasks")).json.tasks.find((t: any) => t.id === s.task.id);
    assert.equal(seen.stopped.summary, STOP.summary, "people see it");
    assert.equal(seen.openQuestions, 0);

    // the agent moving it on clears it
    h.app.svc.updateTask(s.task.id, { status: "working" });
    assert.equal(h.app.svc.task(s.task.id).stopped, null);

    // checks
    for (const [why, body] of [
      ["no summary", { reason: "x" }],
      ["a summary on two lines", { summary: "one\ntwo" }],
      ["a summary too long", { summary: "s".repeat(201) }],
      ["a reason too long", { summary: "s", reason: "r".repeat(2001) }],
      ["a retry on two lines", { summary: "s", retry: "map\nx" }],
      ["an unknown field", { summary: "s", status: "done" }],
    ] as const)
      assert.equal((await s.service("PUT", `/api/service/tasks/${s.task.id}/stopped`, body)).status, 400, why);
    assert.throws(() => parseStop(null));
    h.app.svc.updateTask(s.task.id, { status: "done" });
    assert.equal((await s.service("PUT", `/api/service/tasks/${s.task.id}/stopped`, STOP)).status, 409, "a finished task doesn't stop");
    assert.equal((await s.service("PUT", `/api/service/tasks/t_none/stopped`, STOP)).status, 404);
  } finally {
    await h.close();
  }
});

test("Try again says in the chat who asked, never in the person's name, once, and the service gets the request; the stop clears at once, it waits for its agent, then In progress or Stopped again", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    assert.equal((await s.a.c.post(`/api/tasks/${s.task.id}/retry`, {})).status, 409, "not stopped: nothing to try");
    assert.equal((await s.service("PUT", `/api/service/tasks/${s.task.id}/stopped`, STOP)).status, 200);
    assert.equal((await s.outsider.c.post(`/api/tasks/${s.task.id}/retry`, {})).status, 404, "someone outside the chat");
    const r = await s.b.c.post(`/api/tasks/${s.task.id}/retry`, {});
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const agent = h.app.svc.agent(s.designer.id)!.name;
    assert.equal(r.json.message.body, `Person B asked ${agent} to try again.`);
    assert.deepEqual([r.json.message.authorType, r.json.message.kind], ["system", "system"], "a small line, not the person's message");
    assert.equal(h.app.svc.messages(s.chat.id).filter((m: any) => m.authorType === "user").length, 0, "nothing in anyone's name");
    // the click clears the stop at once: no "Stopped", no sentence, no reason; it waits for its agent, in To do
    assert.equal(r.json.task.stopped, null, "the stop is gone");
    assert.equal(r.json.task.status, "todo");
    assert.deepEqual(r.json.task.retrying, { by: { type: "user", id: s.b.id, name: "Person B" }, at: r.json.task.retrying.at, waiting: true });
    const again = await s.a.c.post(`/api/tasks/${s.task.id}/retry`, {});
    assert.equal(again.status, 409, "the first click counts");
    assert.equal(again.json.error, "Someone asked to try again already.");
    const req = await s.service("GET", "/api/service/requests");
    const got = req.json.requests.filter((x: any) => x.agent === "designer" && x.text === "@designer map week-plan-20261206");
    assert.equal(got.length, 1, "the service gets it as a request, once");
    assert.deepEqual([got[0].from.type, got[0].messageId], ["user", ""], "from the person, with no message of theirs");

    // the agent starts: In progress, no longer waiting; the line saying who asked stays
    h.app.svc.updateTask(s.task.id, { status: "working" });
    assert.equal(h.app.svc.task(s.task.id).stopped, null);
    assert.equal(h.app.svc.task(s.task.id).retrying.waiting, false);
    assert.equal(h.app.svc.task(s.task.id).retrying.by.id, s.b.id);
    // it can't go on: it stops again, with its reason, and the card is Stopped again with Try again
    assert.equal((await s.service("PUT", `/api/service/tasks/${s.task.id}/stopped`, { ...STOP, summary: "I couldn't start: the analysis is already running." })).status, 200);
    assert.equal(h.app.svc.task(s.task.id).stopped.summary, "I couldn't start: the analysis is already running.");
    assert.equal(h.app.svc.task(s.task.id).retrying, null, "the last click is cleared");
    assert.equal((await s.a.c.post(`/api/tasks/${s.task.id}/retry`, {})).status, 200, "Try again works again");
    // done: nothing more to say
    h.app.svc.updateTask(s.task.id, { status: "done" });
    assert.equal(h.app.svc.task(s.task.id).retrying, null);
    h.app.svc.updateTask(s.task.id, { status: "todo" });

    // a stop with no retry has no button, and the route says so
    assert.equal((await s.service("PUT", `/api/service/tasks/${s.task.id}/stopped`, { summary: "The research isn't reviewed yet." })).status, 200);
    assert.equal(h.app.svc.task(s.task.id).stopped.retry, false);
    assert.equal((await s.a.c.post(`/api/tasks/${s.task.id}/retry`, {})).status, 409);
  } finally {
    await h.close();
  }
});

const CHOICES = [{ value: "light", label: "Light" }, { value: "dark", label: "Dark" }];

test("a stop its agent went on from never comes back: working, a question, its answer", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const id = s.task.id;
    const now = () => h.app.svc.task(id);
    const ask = async () => {
      const r = await s.service("POST", `/api/service/tasks/${id}/comments`, { body: "Light or dark?", choices: CHOICES });
      assert.equal(r.status, 201, JSON.stringify(r.json));
      return r.json.comment.id as string;
    };
    const stop = async () => {
      assert.equal((await s.service("PUT", `/api/service/tasks/${id}/stopped`, STOP)).status, 200);
      assert.ok(now().stopped);
    };
    const answered = async (q: string) => {
      assert.deepEqual([now().status, now().stopped], ["needs_you", null], "the question waits, not the stop");
      assert.equal((await s.a.c.post(`/api/tasks/${id}/retry`, {})).status, 409, "the old button is gone");
      assert.equal((await s.a.c.post(`/api/tasks/${id}/comments/${q}/answer`, { choice: "light" })).status, 201);
      assert.deepEqual([now().status, now().stopped], ["working", null], "the answer moves it on");
    };
    // its agent goes on by itself, then asks
    await stop();
    assert.equal((await s.service("PATCH", `/api/service/tasks/${id}`, { status: "working" })).status, 200);
    await answered(await ask());
    // it asks straight after the stop
    await stop();
    await answered(await ask());
    // a question from before the stop stays behind it, until the agent goes on
    const before = await ask();
    await stop();
    assert.equal((await s.service("PATCH", `/api/service/tasks/${id}`, { title: "Approve the frame" })).status, 200);
    assert.ok(now().stopped, "a new title ends nothing");
    await s.service("PATCH", `/api/service/tasks/${id}`, { status: "working" });
    await answered(before);
    // the agent's own tool does the same
    const old = await ask();
    await stop();
    await h.app.gateway.call("task_update", { id, status: "working" }, { agent: h.app.svc.agent(s.designer.id)!, chatId: s.chat.id, requester: { type: "user" as const, id: s.a.id } });
    await answered(old);
    // and a new stop stands as ever
    await stop();
    assert.equal(now().stopped.summary, STOP.summary);
  } finally {
    await h.close();
  }
});
