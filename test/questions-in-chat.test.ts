// SPDX-License-Identifier: AGPL-3.0-only
// Every question an agent asks on a task reaches the chat too (server/src/questionsinchat.ts): when no
// message in the task's chat carries it after a grace, the server posts one as the agent, carrying it.
// Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { MAX_LEAD, QUESTION_GRACE_MS, QUESTION_IN_CHAT, START_BACK_MS, questionLead } from "../server/src/questionsinchat.ts";
import { questionOf } from "../web/src/chatquestion.ts";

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

const CHOICES = [
  { value: "approve", label: "Approve" },
  { value: "change", label: "Ask for a change", note: true },
];

/** A chat with an agent a service drives, and a one-task plan of the agent's, as a service posts one for a question of its own. */
async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const designer = await mockAgent(owner, "designer");
  const db = h.app.db;
  serviceCommand(db, "service-create", ["example-service"]);
  serviceCommand(db, "service-drive", ["example-service", "designer"]);
  const token = serviceCommand(db, "service-token", ["example-service"]).stdout ?? "";
  const service = svcCall(h, token);
  const chat = (await owner.post("/api/chats", { name: "acme launch", agents: [designer.id] })).json.chat;
  const plan = await service("POST", `/api/service/chats/${chat.id}/plans`, { agent: "designer", title: "Which design should I build?", steps: ["Which design should I build?"] });
  assert.equal(plan.status, 201, JSON.stringify(plan.json));
  const task = plan.json.tasks[0];
  const ask = async (body: string, extra: Record<string, unknown> = {}, taskId = task.id) => {
    const r = await service("POST", `/api/service/tasks/${taskId}/comments`, { body, choices: CHOICES, ...extra });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    return r.json.comment as { id: string; createdAt: number };
  };
  const posted = () => (db.prepare("SELECT * FROM messages WHERE chat_id = ? ORDER BY ts").all(chat.id) as any[]).map((m) => ({ ...m, meta: JSON.parse(m.meta) })).filter((m) => m.meta.reason === QUESTION_IN_CHAT);
  return { owner, designer, service, chat, task, ask, posted };
}

test("a question no message carries reaches the chat after the grace, once, as the agent, carrying it", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const q = await s.ask("**Which design should I build?** Pick one.", { title: "Which design should I build?" });
    assert.equal(h.app.driven.questions.look(q.createdAt + 1000), 0, "within the grace: nothing yet");
    assert.equal(s.posted().length, 0);

    assert.equal(h.app.driven.questions.look(q.createdAt + QUESTION_GRACE_MS + 1000), 1);
    const [m] = s.posted();
    assert.equal(m.author_type, "agent");
    assert.equal(m.author_id, s.designer.id);
    assert.equal(m.kind, "text");
    assert.equal(m.body, "A question for you: Which design should I build?");
    assert.deepEqual(m.meta.question, { taskId: s.task.id, commentId: q.id, title: "Which design should I build?" });
    // the web app shows it as a question in the chat, answered through the card's own route
    assert.deepEqual(questionOf(m.meta), { taskId: s.task.id, commentId: q.id, title: "Which design should I build?" });

    assert.equal(h.app.driven.questions.look(q.createdAt + QUESTION_GRACE_MS + 60_000), 0, "only once");
    assert.equal(s.posted().length, 1);
  } finally {
    await h.close();
  }
});

test("a question its service said in the chat already gets no second message", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const q = await s.ask("Approve the brief?");
    const said = await s.service("POST", `/api/service/chats/${s.chat.id}/agent-messages`, { agent: "designer", text: "I need you on the card.", question: { taskId: s.task.id, commentId: q.id } });
    assert.equal(said.status, 201, JSON.stringify(said.json));
    assert.equal(h.app.driven.questions.look(q.createdAt + QUESTION_GRACE_MS + 1000), 0);
    assert.equal(s.posted().length, 0);

    // the same card asked again, with no message of its own: the new question reaches the chat
    const again = await s.ask("Approve the rewritten brief?");
    // asked a minute later, after the first look
    const later = q.createdAt + 60_000;
    h.app.db.prepare("UPDATE task_comments SET created_at = ? WHERE id = ?").run(later, again.id);
    assert.equal(h.app.driven.questions.look(later + QUESTION_GRACE_MS + 1000), 1);
    assert.equal(s.posted()[0].meta.question.commentId, again.id);
    assert.equal(s.posted()[0].body, "A question for you: Approve the rewritten brief?");
  } finally {
    await h.close();
  }
});

test("an answered question, a finished task, an agent gone from the chat and an old question get no message", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const answered = await s.ask("Answered already?");
    assert.equal((await s.owner.post(`/api/tasks/${s.task.id}/comments/${answered.id}/answer`, { choice: "approve" })).status, 201);
    const other = h.app.svc.createTask({ chatId: s.chat.id, title: "Done already", assigneeType: "agent", assigneeId: s.designer.id, createdBy: s.designer.id });
    await s.ask("On a done task?", {}, other.id);
    h.app.svc.updateTask(other.id, { status: "done" });
    // asked before the server's look-back: never posted late
    const old = await s.ask("From long ago?");
    h.app.db.prepare("UPDATE task_comments SET created_at = ? WHERE id = ?").run(old.createdAt - START_BACK_MS - 60 * 60_000, old.id);
    const gone = await s.ask("The agent left?");
    h.app.db.prepare("DELETE FROM chat_members WHERE chat_id = ? AND member_type = 'agent' AND member_id = ?").run(s.chat.id, s.designer.id);
    assert.equal(h.app.driven.questions.look(gone.createdAt + QUESTION_GRACE_MS + 1000), 0);
    assert.equal(s.posted().length, 0);
  } finally {
    await h.close();
  }
});

test("with agent voice off, nothing is posted", async () => {
  const h = await startApp();
  const before = process.env.CIRCLECHAT_AGENT_VOICE;
  try {
    const s = await seed(h);
    const q = await s.ask("Which one?");
    process.env.CIRCLECHAT_AGENT_VOICE = "off";
    assert.equal(h.app.driven.questions.look(q.createdAt + QUESTION_GRACE_MS + 1000), 0);
    assert.equal(s.posted().length, 0);
  } finally {
    if (before === undefined) delete process.env.CIRCLECHAT_AGENT_VOICE;
    else process.env.CIRCLECHAT_AGENT_VOICE = before;
    await h.close();
  }
});

test("the message's words: the title, else the first line without bold marks, cut at a word", () => {
  assert.equal(questionLead("Approve the map?", "**Long text** more"), "A question for you: Approve the map?");
  assert.equal(questionLead(null, "\n**Approve the brief of Week plan?** Read it first.\nMore."), "A question for you: Approve the brief of Week plan? Read it first.");
  const long = questionLead(undefined, "word ".repeat(200));
  assert.ok(long.endsWith("…"));
  assert.ok(long.length <= "A question for you: ".length + MAX_LEAD);
});
