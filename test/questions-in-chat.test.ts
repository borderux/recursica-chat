// SPDX-License-Identifier: AGPL-3.0-only
// Every question an agent asks on a task reaches the chat too (server/src/questionsinchat.ts): when no
// message in the task's chat carries it after a grace, the server posts one as the agent, carrying it.
// The CLI's post-open-questions does the same for every open question, however old, once.
// Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { startApp, setupOwner, mockAgent, type Harness } from "./helpers.ts";
import { App } from "../server/src/app.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { MAX_LEAD, QUESTION_GRACE_MS, QUESTION_IN_CHAT, START_BACK_MS, QuestionsInChat, postOpenQuestionsNow, questionLead } from "../server/src/questionsinchat.ts";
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

/** Moves a question back in time, as in a database put back from a save made long ago. */
const askedAt = (h: Harness, commentId: string, at: number) => h.app.db.prepare("UPDATE task_comments SET created_at = ? WHERE id = ?").run(at, commentId);

test("post-open-questions posts every open question the chat lacks, however old, once; a second run posts nothing new", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const long = Date.now() - 24 * 60 * 60_000;
    // two open questions from long ago, beyond the server's look-back: the sweep never posts them
    const first = await s.ask("Which design should I build?", { title: "Which design should I build?" });
    askedAt(h, first.id, long);
    const second = await s.ask("**Approve the brief?** Read it first.");
    askedAt(h, second.id, long + 1000);
    assert.equal(h.app.driven.questions.look(), 0, "older than the look-back: the sweep leaves them");
    // one its service said in the chat already
    const said = await s.ask("Said in the chat?");
    askedAt(h, said.id, long + 2000);
    assert.equal((await s.service("POST", `/api/service/chats/${s.chat.id}/agent-messages`, { agent: "designer", text: "I need you on the card.", question: { taskId: s.task.id, commentId: said.id } })).status, 201);
    // one answered, one on a done task
    const answered = await s.ask("Answered already?");
    askedAt(h, answered.id, long + 3000);
    assert.equal((await s.owner.post(`/api/tasks/${s.task.id}/comments/${answered.id}/answer`, { choice: "approve" })).status, 201);
    const other = h.app.svc.createTask({ chatId: s.chat.id, title: "Done already", assigneeType: "agent", assigneeId: s.designer.id, createdBy: s.designer.id });
    const done = await s.ask("On a done task?", {}, other.id);
    askedAt(h, done.id, long + 4000);
    h.app.svc.updateTask(other.id, { status: "done" });
    // one asked just now: the sweep's, once it is past the grace
    await s.ask("Asked just now?");

    assert.equal(
      postOpenQuestionsNow(h.app),
      "posted 2; skipped 4: 1 already in the chat, 1 answered, 1 on a task done, canceled or archived, 0 in an archived chat, 0 whose agent left the chat, 1 asked in the last 30 seconds",
    );
    const posted = s.posted();
    assert.deepEqual(
      posted.map((m) => [m.author_id, m.body, m.meta.question.commentId]),
      [
        [s.designer.id, "A question for you: Which design should I build?", first.id],
        [s.designer.id, "A question for you: Approve the brief? Read it first.", second.id],
      ],
    );
    assert.deepEqual(posted[0].meta.question, { taskId: s.task.id, commentId: first.id, title: "Which design should I build?" });

    assert.equal(
      postOpenQuestionsNow(h.app),
      "posted 0; skipped 6: 3 already in the chat, 1 answered, 1 on a task done, canceled or archived, 0 in an archived chat, 0 whose agent left the chat, 1 asked in the last 30 seconds",
      "a second run posts nothing new",
    );
    assert.equal(s.posted().length, 2);
  } finally {
    await h.close();
  }
});

test("post-open-questions from a process of its own and the server's sweep never post one question twice", async () => {
  const h = await startApp();
  // the CLI's own connection to the same database, as cli.ts opens it beside the running server
  const cli = new App({ dataDir: h.dir, masterKey: (h.app.cfg as any).masterKey });
  try {
    const s = await seed(h);
    const q = await s.ask("Which one?");
    const later = q.createdAt + QUESTION_GRACE_MS + 1000;
    assert.match(postOpenQuestionsNow(cli, later), /^posted 1; /);
    assert.equal(h.app.driven.questions.look(later), 0, "the sweep finds the CLI's message");
    assert.match(postOpenQuestionsNow(cli, later), /^posted 0; skipped 1: 1 already in the chat, /);
    assert.equal(s.posted().length, 1);

    // the other way round, on a server just started: the sweep first, then the CLI
    const again = await s.ask("Which other one?");
    const after = again.createdAt + QUESTION_GRACE_MS + 1000;
    assert.equal(new QuestionsInChat(h.app, again.createdAt).look(after), 1);
    assert.match(postOpenQuestionsNow(cli, after), /^posted 0; skipped 2: 2 already in the chat, /);
    assert.equal(s.posted().length, 2);
  } finally {
    cli.db.close();
    await h.close();
  }
});

test("post-open-questions with agent voice off posts nothing, and says so", async () => {
  const h = await startApp();
  const before = process.env.CIRCLECHAT_AGENT_VOICE;
  try {
    const s = await seed(h);
    const q = await s.ask("Which one?");
    askedAt(h, q.id, q.createdAt - 60 * 60_000);
    process.env.CIRCLECHAT_AGENT_VOICE = "off";
    assert.equal(postOpenQuestionsNow(h.app), "posted 0; agent voice is off, so questions stay on the Board only");
    assert.equal(s.posted().length, 0);
  } finally {
    if (before === undefined) delete process.env.CIRCLECHAT_AGENT_VOICE;
    else process.env.CIRCLECHAT_AGENT_VOICE = before;
    await h.close();
  }
});

test(
  "cli post-open-questions: refused for anyone but root, with nothing on stdout and nothing posted",
  { skip: process.getuid?.() === 0 ? "running as root" : false },
  async () => {
    const h = await startApp();
    try {
      const s = await seed(h);
      const q = await s.ask("Which one?");
      askedAt(h, q.id, q.createdAt - 60 * 60_000);
      const cli = join(import.meta.dirname, "..", "server", "src", "cli.ts");
      const env = { ...process.env, CIRCLECHAT_DATA: h.dir, CIRCLECHAT_MASTER_KEY: (h.app.cfg as any).masterKey };
      const r = spawnSync(process.execPath, [cli, "post-open-questions"], { env, encoding: "utf8" });
      assert.equal(r.status, 2);
      assert.equal(r.stdout, "");
      assert.match(r.stderr, /only root may run this: use sudo/);
      assert.equal(s.posted().length, 0);
    } finally {
      await h.close();
    }
  },
);

test("a server that has shown no task yet: the look runs without an error, and so does post-open-questions", async () => {
  const h = await startApp();
  try {
    const columns = () => (h.app.db.prepare("SELECT name FROM pragma_table_info('task_comments')").all() as { name: string }[]).map((c) => c.name);
    assert.ok(!columns().includes("title"), "a new database: the columns of questions come later");
    assert.equal(new QuestionsInChat(h.app).look(), 0);
    assert.ok(columns().includes("title"), "the look added them");
  } finally {
    await h.close();
  }
  const other = await startApp();
  try {
    assert.match(postOpenQuestionsNow(other.app), /^posted 0; skipped 0: /);
  } finally {
    await other.close();
  }
});
