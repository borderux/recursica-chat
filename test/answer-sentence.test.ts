// SPDX-License-Identifier: AGPL-3.0-only
// An answered question as one sentence that stands alone (server/src/answersentence.ts and
// web/src/answersentence.ts): a choice's `decided`, its checks and its round trip; the sentence for a
// choice with decided, without it, and in the person's own words; the server and the web app say the
// same; the task's `answered` and the agent's task_comments line carry it, naming the person by name.
// Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, Client, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { MAX_DECIDED, parseChoices } from "../server/src/taskcomments.ts";
import * as server from "../server/src/answersentence.ts";
import * as web from "../web/src/answersentence.ts";

const DECIDED = "Save order shows that the order was saved in a toast.";
const CHOICES = [
  { value: "toast", label: "Toast", decided: `  Save order shows that\n the order was   saved in a toast.  ` },
  { value: "banner", label: "Banner" },
];

test("decided: one line of text, at most MAX_DECIDED characters, absent when not given", () => {
  assert.equal(MAX_DECIDED, 300);
  const [a, b] = parseChoices(CHOICES);
  assert.equal(a.decided, DECIDED, "trimmed, whitespace collapsed to one line");
  assert.equal("decided" in b, false, "absent when not given");
  assert.equal("decided" in parseChoices([{ value: "a", label: "A", decided: "   " }, CHOICES[1]])[0], false, "blank: absent");
  assert.equal(parseChoices([{ value: "a", label: "A", decided: "d".repeat(300) }, CHOICES[1]])[0].decided?.length, 300);
  assert.throws(() => parseChoices([{ value: "a", label: "A", decided: "d".repeat(301) }, CHOICES[1]]), /choice 1's decided is 301 characters, over 300/);
  assert.throws(() => parseChoices([CHOICES[1], { value: "a", label: "A", decided: 7 }]), /choice 2's decided must be text/);
});

test("the sentence: decided, then the question and label, then the person's own words; server and web the same", () => {
  const cases: [web.AnswerParts, string][] = [
    [{ question: "How should Save order confirm?", label: "Toast", decided: DECIDED }, `${DECIDED} Person A chose this`],
    [{ question: "How should Save order confirm?", label: "Toast", decided: "The order is saved in a toast" }, "The order is saved in a toast. Person A chose this"],
    [{ question: "How should Save order confirm?", label: "Toast" }, "How should Save order confirm? Toast. Person A chose this"],
    [{ question: "The brief of order-save, for approval.", label: "Approve" }, "The brief of order-save, for approval: Approve. Person A chose this"],
    [{ question: "", label: "Approve" }, "Approve. Person A chose this"],
    [{ question: "How should Save order confirm?", label: "", own: true, text: "Only for large orders." }, 'Person A answered "How should Save order confirm?" in their own words: "Only for large orders."'],
  ];
  for (const [p, want] of cases) {
    assert.equal(server.answeredLead(p, "Person A"), want);
    assert.equal(web.answeredLead(p, "Person A"), want, "the web app says the same");
  }
  assert.equal(web.questionLine({ body: "**The brief of order-save.**\nMore." }), "The brief of order-save.");
  assert.equal(server.questionLine({ title: "Save order", body: "x" }), "Save order");
  assert.equal(server.personName({ name: "", handle: "person-a" }), "@person-a", "the username only when there's no name");
  assert.equal(server.personName({ name: "Person A", handle: "person-a" }), "Person A");
});

const svcCall = (h: Harness, t: string) => async (method: string, path: string, body?: unknown) => {
  const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${t}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as any };
};

test("a decided choice round-trips, and the answered line says it with the person's name", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const r = await owner.post("/api/users", { email: "person-a@example.com", name: "Person A", password: "example-password-1", role: "member" });
    const aid = r.json.user.id as string;
    const a = new Client(h.url);
    assert.equal((await a.post("/api/login", { email: "person-a@example.com", password: "example-password-1" })).status, 200);
    const designer = await mockAgent(owner, "designer");
    const db = h.app.db;
    serviceCommand(db, "service-create", ["example-service"]);
    serviceCommand(db, "service-drive", ["example-service", "designer"]);
    const service = svcCall(h, serviceCommand(db, "service-token", ["example-service"]).stdout ?? "");
    const chat = (await a.post("/api/chats", { name: "acme orders", agents: [designer.id] })).json.chat;
    const task = h.app.svc.createTask({ chatId: chat.id, title: "Design Save order", assigneeType: "agent", assigneeId: designer.id, createdBy: aid });
    h.app.svc.updateTask(task.id, { status: "needs_you" });

    const long = await service("POST", `/api/service/tasks/${task.id}/comments`, { body: "How should Save order confirm?", choices: [{ value: "a", label: "A", decided: "d".repeat(301) }, CHOICES[1]] });
    assert.equal(long.status, 400);
    assert.equal(long.json.error, "choice 1's decided is 301 characters, over 300");

    const q = await service("POST", `/api/service/tasks/${task.id}/comments`, { body: "How should Save order confirm?", title: "How should Save order confirm?", choices: CHOICES });
    assert.equal(q.status, 201, JSON.stringify(q.json));
    assert.deepEqual(q.json.comment.choices, [{ value: "toast", label: "Toast", decided: DECIDED }, { value: "banner", label: "Banner" }]);
    const read = async () => (await service("GET", `/api/service/tasks/${task.id}/comments`)).json.comments.find((c: any) => c.id === q.json.comment.id);
    assert.equal((await read()).choices[0].decided, DECIDED, "the service reads it back");
    assert.equal((await a.get(`/api/tasks/${task.id}/comments`)).json.comments.find((c: any) => c.id === q.json.comment.id).choices[0].decided, DECIDED, "and so do people");

    const ans = await a.post(`/api/tasks/${task.id}/comments/${q.json.comment.id}/answer`, { choice: "toast" });
    assert.equal(ans.status, 201);
    const at = ans.json.comment.createdAt as number;
    assert.deepEqual(h.app.svc.task(task.id).answered, { by: { type: "user", id: aid, name: "Person A" }, label: "Toast", at, question: "How should Save order confirm?", decided: DECIDED });
    assert.equal(server.answeredLine(await read(), "Person A", "<when>"), `${DECIDED} Person A chose this, <when>.`);

    const ctx = { agent: h.app.svc.agent(designer.id)!, chatId: chat.id, requester: { type: "user" as const, id: aid } };
    const lines = (await h.app.gateway.call("task_comments", { task_id: task.id }, ctx)).text;
    assert.ok(lines.includes(`[question: choices toast (Toast), banner (Banner)] Answered: ${DECIDED} Person A chose this, ${new Date(at).toISOString()}.`), lines);
  } finally {
    await h.close();
  }
});
