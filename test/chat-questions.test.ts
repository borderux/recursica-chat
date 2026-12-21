// SPDX-License-Identifier: AGPL-3.0-only
// A question in the chat (server/src/chatquestions.ts, web/src/chatquestion.ts): an agent's message may
// carry the question it asked on a task, people answer it there as on the card, and the first answer
// counts in both places. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, Client, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { cardLinkText, chatQuestionView, questionOf } from "../web/src/chatquestion.ts";
import type { TaskComment } from "../web/src/api.ts";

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

const CHOICES = [
  { value: "approve", label: "Approve" },
  { value: "change", label: "Ask for a change", note: true },
];

/** Two people in a chat with an agent a service drives and another agent; a task of the agent's in Needs you, with its question. */
async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const ownerId = (await owner.get("/api/me")).json.user.id;
  const a = await person(h, owner, "Person A", "person-a@example.com");
  const b = await person(h, owner, "Person B", "person-b@example.com");
  const designer = await mockAgent(owner, "designer");
  const writer = await mockAgent(owner, "writer");
  const db = h.app.db;
  serviceCommand(db, "service-create", ["example-service"]);
  serviceCommand(db, "service-drive", ["example-service", "designer"]);
  serviceCommand(db, "service-drive", ["example-service", "writer"]);
  const token = serviceCommand(db, "service-token", ["example-service"]).stdout ?? "";
  const service = svcCall(h, token);
  const chat = (await a.c.post("/api/chats", { name: "acme launch", users: [b.id, ownerId], agents: [designer.id, writer.id] })).json.chat;
  const other = (await a.c.post("/api/chats", { name: "elsewhere", agents: [designer.id] })).json.chat;
  const task = h.app.svc.createTask({ chatId: chat.id, title: "Approve the brief of Week plan", assigneeType: "agent", assigneeId: designer.id, createdBy: a.id });
  h.app.svc.updateTask(task.id, { status: "needs_you" });
  const q = (await service("POST", `/api/service/tasks/${task.id}/comments`, { body: "**The brief of Week plan, for approval.** Approve it, or ask for a change.", choices: CHOICES })).json.comment;
  const say = (b: unknown, cid = chat.id) => service("POST", `/api/service/chats/${cid}/agent-messages`, b);
  return { owner, a, b, designer, writer, service, chat, other, task, q, say };
}

const messageOf = async (c: Client, chatId: string, id: string) => (await c.get(`/api/chats/${chatId}/messages`)).json.messages.find((m: any) => m.id === id);

test("an agent's message carries its question; an answer in the chat is the card's answer, the first counts, and the task moves on", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const r = await s.say({ agent: "designer", text: 'I need you on the card "Approve the brief of Week plan".', question: { taskId: s.task.id, commentId: s.q.id } });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const m = await messageOf(s.a.c, s.chat.id, r.json.messageId);
    assert.deepEqual(m.meta.question, { taskId: s.task.id, commentId: s.q.id, title: "Approve the brief of Week plan" });
    assert.deepEqual(questionOf(m.meta), { taskId: s.task.id, commentId: s.q.id, title: "Approve the brief of Week plan" });

    // the chat's button answers through the task's own route: Person A first
    const first = await s.a.c.post(`/api/tasks/${s.task.id}/comments/${s.q.id}/answer`, { choice: "approve" });
    assert.equal(first.status, 201, JSON.stringify(first.json));
    assert.equal(h.app.svc.task(s.task.id).status, "working", "the task leaves Needs you at once");
    // Person B, on the card or in the chat, a moment later: refused, and the first answer stands
    const second = await s.b.c.post(`/api/tasks/${s.task.id}/comments/${s.q.id}/answer`, { choice: "change" });
    assert.equal(second.status, 409);
    assert.match(second.json.error, /answered already by/);
    const list: TaskComment[] = (await s.b.c.get(`/api/tasks/${s.task.id}/comments`)).json.comments;
    assert.equal(list.find((c) => c.id === s.q.id)!.answer!.choice, "approve");
    // what the chat shows, from the same comments: the question, answered
    const view = chatQuestionView(questionOf(m.meta)!, list, "working");
    assert.equal(view.kind, "question");
    assert.equal(view.kind === "question" && view.q.answer?.choice, "approve");

    // a message without a question carries none
    const plain = await s.say({ agent: "designer", text: "Starting the map." });
    assert.equal((await messageOf(s.a.c, s.chat.id, plain.json.messageId)).meta.question, undefined);
  } finally {
    await h.close();
  }
});

test("a note choice in the chat waits for the person's note, then the task moves on", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const r = await s.say({ agent: "designer", text: "I need you on the card.", question: { taskId: s.task.id, commentId: s.q.id } });
    const ref = questionOf((await messageOf(s.a.c, s.chat.id, r.json.messageId)).meta)!;
    assert.equal((await s.a.c.post(`/api/tasks/${s.task.id}/comments/${s.q.id}/answer`, { choice: "change" })).status, 201);
    assert.equal(h.app.svc.task(s.task.id).status, "needs_you", "a note choice waits for the note");
    let list: TaskComment[] = (await s.a.c.get(`/api/tasks/${s.task.id}/comments`)).json.comments;
    assert.equal(chatQuestionView(ref, list, "needs_you").kind, "note");
    assert.equal((await s.a.c.post(`/api/tasks/${s.task.id}/comments`, { body: "Move the week switcher into the header." })).status, 201);
    assert.equal(h.app.svc.task(s.task.id).status, "working");
    list = (await s.a.c.get(`/api/tasks/${s.task.id}/comments`)).json.comments;
    assert.equal(chatQuestionView(ref, list, "working").kind, "question", "the note is in: the answered question shows, no note box");
  } finally {
    await h.close();
  }
});

test("a message's question must be the agent's own, on a task in that chat; anything else is 400 and stores nothing", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const count = () => (h.app.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE chat_id = ?").get(s.chat.id) as any).n;
    const before = count();
    const elsewhere = h.app.svc.createTask({ chatId: s.other.id, title: "Elsewhere", assigneeType: "agent", assigneeId: s.designer.id, createdBy: s.a.id });
    const byPerson = (await s.a.c.post(`/api/tasks/${s.task.id}/comments`, { body: "A person's comment." })).json.comment;
    const writers = h.app.svc.createTask({ chatId: s.chat.id, title: "Writer's task", assigneeType: "agent", assigneeId: s.writer.id, createdBy: s.a.id });
    const byWriter = (await s.service("POST", `/api/service/tasks/${writers.id}/comments`, { body: "Which tone?", choices: CHOICES })).json.comment;
    const refused: [unknown, RegExp][] = [
      ["t_1", /question must be/],
      [[s.task.id], /question must be/],
      [{ taskId: s.task.id, commentId: s.q.id, extra: 1 }, /taskId and commentId only/],
      [{}, /taskId must be/],
      [{ taskId: "t_none" }, /isn't a task in this chat/],
      [{ taskId: elsewhere.id }, /isn't a task in this chat/],
      [{ taskId: s.task.id, commentId: "tcm_none" }, /isn't a question on that task/],
      [{ taskId: s.task.id, commentId: 5 }, /commentId must be/],
      [{ taskId: s.task.id, commentId: byPerson.id }, /isn't the agent's own question/],
      [{ taskId: writers.id, commentId: byWriter.id }, /isn't the agent's own question/],
      [{ taskId: s.task.id, commentId: byWriter.id }, /isn't a question on that task/],
    ];
    for (const [question, why] of refused) {
      const r = await s.say({ agent: "designer", text: "I need you.", question });
      assert.equal(r.status, 400, JSON.stringify(question));
      assert.match(r.json.error, why, JSON.stringify(question));
    }
    assert.equal(count(), before, "nothing stored on a refusal");

    // an open question: on the task in words, no comment named; or an agent's comment without choices
    const open = await s.say({ agent: "designer", text: "What should the empty week say?", question: { taskId: s.task.id } });
    assert.equal(open.status, 201);
    assert.deepEqual((await messageOf(s.a.c, s.chat.id, open.json.messageId)).meta.question, { taskId: s.task.id, title: "Approve the brief of Week plan" });
    const words = (await s.service("POST", `/api/service/tasks/${s.task.id}/comments`, { body: "What should the empty week say?" })).json.comment;
    assert.equal((await s.say({ agent: "designer", text: "I need you.", question: { taskId: s.task.id, commentId: words.id } })).status, 201);

    // an archived task takes no question
    h.app.db.prepare("UPDATE tasks SET archived_at = ? WHERE id = ?").run(Date.now(), s.task.id);
    assert.equal((await s.say({ agent: "designer", text: "I need you.", question: { taskId: s.task.id, commentId: s.q.id } })).status, 400);
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------- the web app's view
const comment = (over: Partial<TaskComment>): TaskComment =>
  ({ id: "tcm_q", taskId: "t_1", author: { type: "agent", id: "a_1", name: "Designer", handle: "designer" }, body: "Approve it?", createdAt: 1, deleted: false, choices: null, answerTo: null, choice: null, answer: null, ...over }) as TaskComment;

test("the web app: what shows under the message, from the task's comments and status", () => {
  assert.equal(questionOf({}), undefined);
  assert.equal(questionOf({ question: { taskId: "" } }), undefined);
  assert.equal(questionOf(null), undefined);
  assert.deepEqual(questionOf({ question: { taskId: "t_1", commentId: 7, title: "Card" } }), { taskId: "t_1", title: "Card" });
  const ref = { taskId: "t_1", commentId: "tcm_q", title: "Card" };
  const q = comment({ choices: [{ value: "approve", label: "Approve" }, { value: "change", label: "Ask for a change", note: true }] });
  assert.equal(chatQuestionView(ref, null, undefined).kind, "loading");
  assert.equal(chatQuestionView(ref, [], "needs_you").kind, "gone");
  assert.equal(chatQuestionView(ref, [{ ...q, deleted: true }], "needs_you").kind, "gone");
  assert.equal(chatQuestionView(ref, [q], "needs_you").kind, "question");
  const by = { type: "user" as const, id: "u_1", name: "Person A", handle: "person-a" };
  const changed = { ...q, answer: { by, choice: "change", at: 2 } };
  const record = comment({ id: "tcm_a", author: by, body: "Ask for a change", answerTo: "tcm_q", choice: "change" });
  assert.equal(chatQuestionView(ref, [changed, record], "needs_you").kind, "note", "the answer's record is no note");
  const note = comment({ id: "tcm_n", author: by, body: "Move the switcher." });
  assert.equal(chatQuestionView(ref, [changed, record, note], "working").kind, "question");
  const approved = { ...q, answer: { by, choice: "approve", at: 2 } };
  assert.equal(chatQuestionView(ref, [approved], "working").kind, "question");
  // an open question: the Answer box while the task needs its person, nothing once it has moved on
  const open = { taskId: "t_1", title: "Card" };
  assert.equal(chatQuestionView(open, null, undefined).kind, "loading");
  assert.equal(chatQuestionView(open, null, "needs_you").kind, "open");
  assert.equal(chatQuestionView(open, null, "working").kind, "none");
  assert.equal(chatQuestionView({ ...open, commentId: "tcm_w" }, [comment({ id: "tcm_w" })], "needs_you").kind, "open");
});

test("the link to the card says the card's own title: the question's, not the task's from when the message was posted", () => {
  const ref = { taskId: "t-1", commentId: "c-1", title: "Approve the analysis of Old study name" };
  const q = { id: "c-1", title: "Approve the analysis of Example study", choices: [{ label: "Approve" }] } as any;
  assert.equal(cardLinkText(ref, { kind: "question", q }), 'Open the card "Approve the analysis of Example study"');
  assert.equal(cardLinkText(ref, { kind: "note", q }), 'Open the card "Approve the analysis of Example study"');
  // not loaded, gone, an open question, or a question with no title: the title the message keeps
  for (const view of [{ kind: "loading" }, { kind: "gone" }, { kind: "open" }, { kind: "question", q: { ...q, title: "  " } }] as const) assert.equal(cardLinkText(ref, view as any), 'Open the card "Approve the analysis of Old study name"', view.kind);
  assert.equal(cardLinkText({ taskId: "t-1", title: "" }, { kind: "open" }), "Open the card");
});
