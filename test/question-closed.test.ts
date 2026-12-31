// SPDX-License-Identifier: AGPL-3.0-only
// A question its agent closes because nobody answered in time (server/src/questionclosed.ts,
// web/src/questionclosed.ts): it waits for nobody any more, it names no person, whichever of an answer and
// a closing comes first counts, an approval is never closed, and only the service that asked may close it.
// Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { commentsOf, taskCommentTools } from "../server/src/taskcomments.ts";
import { CLOSED_TEXT } from "../server/src/questionclosed.ts";
import { postOpenQuestions } from "../server/src/questionsinchat.ts";
import { closedInChat, newerBelow, closedLead, closedLine, closedWords } from "../web/src/questionclosed.ts";
import { needsYouBox, openQuestion } from "../web/src/needsyou.ts";
import { shownInPlace } from "../web/src/questionseries.ts";

const CHOICES = [
  { value: "toast", label: "Show a toast", decided: "The order is saved in a toast.", recommended: true, reason: "It keeps people on the page." },
  { value: "page", label: "Open a page" },
  { value: "open", label: "Leave it open" },
];

async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const designer = await mockAgent(owner, "designer");
  const writer = await mockAgent(owner, "writer");
  const db = h.app.db;
  const service = (name: string, handle: string) => {
    serviceCommand(db, "service-create", [name]);
    serviceCommand(db, "service-drive", [name, handle]);
    const token = serviceCommand(db, "service-token", [name]).stdout ?? "";
    return async (method: string, path: string, body?: unknown) => {
      const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, json: (await r.json()) as any };
    };
  };
  const mine = service("example-service", "designer");
  const other = service("other-service", "writer");
  const chat = (await owner.post("/api/chats", { name: "acme launch", agents: [designer.id, writer.id] })).json.chat;
  const task = h.app.svc.createTask({ chatId: chat.id, title: "Design the order page", assigneeType: "agent", assigneeId: designer.id, createdBy: designer.id });
  h.app.svc.updateTask(task.id, { status: "working" });
  const at = `/api/service/tasks/${task.id}/comments`;
  const ask = async (extra: Record<string, unknown> = {}) => {
    const r = await mine("POST", at, { body: "Save the order how?", title: "Save the order how?", choices: CHOICES, ...extra });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    return r.json.comment.id as string;
  };
  const close = (id: string, body: unknown = {}, by = mine) => by("POST", `${at}/${id}/close`, body);
  const answer = (id: string, body: unknown) => owner.post(`/api/tasks/${task.id}/comments/${id}/answer`, body);
  const read = async (id: string) => ((await mine("GET", at)).json.comments as any[]).find((c) => c.id === id);
  const now = () => h.app.svc.task(task.id);
  return { h, owner, designer, mine, other, chat, task, ask, close, answer, read, now };
}
const withApp = async (f: (s: Awaited<ReturnType<typeof seed>>) => Promise<void>) => {
  const h = await startApp();
  try {
    await f(await seed(h));
  } finally {
    await h.close();
  }
};

test("closed: no answer and no person, it waits for nobody, and the task goes on", () =>
  withApp(async (s) => {
    assert.equal((await s.mine("GET", "/api/service/features")).json.questionClosing, true);
    const id = await s.ask();
    assert.equal(s.now().status, "needs_you");
    const events: any[] = [];
    s.h.app.svc.bus.onEvent((e: any) => events.push(e));
    const r = await s.close(id, { choice: "toast" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.comment.answer, null);
    assert.equal(r.json.comment.closed.choice, "toast");
    assert.deepEqual(
      events.map((e) => e.type),
      ["task_comment", "task"],
      "open pages hear of the question, then the task, and of no answer",
    );
    assert.equal(events[0].comment.id, id);
    const t = s.now();
    assert.deepEqual([t.status, t.openQuestions, t.openApprovals, t.openQuestion, t.answered], ["working", 0, 0, null, null], "nobody is said to have answered");
    assert.equal(commentsOf(s.h.app.db, s.task.id).length, 1, "no answer was written");
    const text = String(await taskCommentTools(s.h.app).find((x) => x.name === "task_comments")!.run({ task_id: s.task.id }, { agent: { id: s.designer.id } } as any));
    assert.match(text, /\(closed: nobody answered in time, and toast was taken\)/);
  }));

test("a later answer is refused in one plain sentence, in whatever way it comes", () =>
  withApp(async (s) => {
    const id = await s.ask({ ownAnswer: true });
    await s.close(id, { choice: "toast" });
    for (const body of [{ choice: "page" }, { choice: "toast" }, { text: "Only for large orders" }]) {
      const a = await s.answer(id, body);
      assert.deepEqual([a.status, a.json.error], [409, CLOSED_TEXT]);
    }
    assert.equal((await s.read(id)).answer, null);
  }));

test("a person's answer that comes first counts: the closing is told so, and changes nothing", () =>
  withApp(async (s) => {
    const id = await s.ask();
    assert.equal((await s.answer(id, { choice: "page" })).status, 201);
    const r = await s.close(id, { choice: "toast" });
    assert.equal(r.status, 409);
    assert.equal(r.json.answered, true);
    const q = await s.read(id);
    assert.equal(q.answer.choice, "page");
    assert.equal("closed" in q, false);
  }));

test("an answer and a closing sent together: exactly one of them counts", () =>
  withApp(async (s) => {
    for (let n = 0; n < 6; n++) {
      const id = await s.ask();
      const sent = n % 2 ? [s.answer(id, { choice: "page" }), s.close(id, { choice: "toast" })] : [s.close(id, { choice: "toast" }), s.answer(id, { choice: "page" })];
      const ok = (await Promise.all(sent)).filter((r) => r.status < 300).length;
      const q = await s.read(id);
      assert.equal(ok, 1);
      assert.notEqual(!!q.answer, !!q.closed);
    }
  }));

test("closing twice is no error, and the first one stays", () =>
  withApp(async (s) => {
    const id = await s.ask();
    const first = (await s.close(id, { choice: "toast" })).json.comment.closed;
    const again = await s.close(id, { choice: "page" });
    assert.equal(again.status, 200);
    assert.deepEqual(again.json.comment.closed, first);
  }));

test("refused: an approval, another service's question, no question, and a choice the agent can't take by itself", () =>
  withApp(async (s) => {
    const approval = await s.ask({ choices: [{ value: "approve", label: "Approve", recommended: true, reason: "It's ready." }, { value: "change", label: "Ask for a change", note: true }] });
    const no = await s.close(approval, { choice: "approve" });
    assert.deepEqual([no.status, no.json.error], [403, "An approval waits for a person: it can't be closed"]);
    assert.equal((await s.close(approval)).status, 403, "nor without a choice");
    assert.equal(s.now().openApprovals, 1, "it still waits");
    const id = await s.ask({ choices: [...CHOICES, { value: "other", label: "Something else", note: true }] });
    assert.equal((await s.close(id, {}, s.other)).status, 403, "another service in the same chat");
    assert.equal((await s.owner.post(`/api/service/tasks/${s.task.id}/comments/${id}/close`, {})).status, 403, "nor a person");
    const note = (await s.mine("POST", `/api/service/tasks/${s.task.id}/comments`, { body: "A note" })).json.comment.id;
    assert.equal((await s.close(note)).status, 404);
    assert.equal((await s.close("tcm_none")).status, 404);
    for (const body of [{ choice: "nothing" }, { choice: "other" }, { leftOpen: true }, { choice: "open", leftOpen: "yes" }]) assert.equal((await s.close(id, body)).status, 400, JSON.stringify(body));
    assert.equal((await s.read(id)).closed, undefined, "still open after every refusal");
  }));

test("another question still waits: the task stays; the next one of a series may be asked", () =>
  withApp(async (s) => {
    const one = await s.ask({ series: { id: "run", at: 1, of: 2 } });
    const alone = await s.ask({ title: "Which color?", body: "Which color?" });
    await s.close(one, { choice: "toast" });
    assert.equal(s.now().status, "needs_you");
    assert.equal(s.now().openQuestion.id, alone);
    const two = await s.ask({ series: { id: "run", at: 2, of: 2 } });
    const list = commentsOf(s.h.app.db, s.task.id) as any[];
    assert.equal(shownInPlace(list.find((c) => c.id === one), list).id, two, "the open one shows in its place");
  }));

test("a closed question is never posted into the chat afterwards", () =>
  withApp(async (s) => {
    const id = await s.ask();
    await s.close(id);
    assert.equal(postOpenQuestions(s.h.app, 0, Date.now() + 60_000).posted, 0);
  }));

test("the words: what was taken, that nobody answered, and never a person's name", () =>
  withApp(async (s) => {
    const taken = await s.ask();
    await s.close(taken, { choice: "toast" });
    const q = await s.read(taken);
    assert.equal(closedWords(q), "Nobody answered in time, so this was taken. To change it, write it in the chat.");
    assert.equal(closedLead(q), "The order is saved in a toast. Nobody answered in time, so this was taken");
    assert.equal(closedLine(q), "The order is saved in a toast. Nobody answered in time, so this was taken. To change it, write it in the chat.");
    assert.equal(openQuestion([q]), undefined);
    assert.deepEqual(needsYouBox([q]), { question: q }, "the card shows it as it ended, not an Answer box");
    const left = await s.ask();
    await s.close(left, { choice: "open", leftOpen: true });
    assert.equal(closedWords(await s.read(left)), "Nobody answered in time, so this is still open.");
    assert.equal(closedLead(await s.read(left)), "Save the order how? Leave it open. Nobody answered in time");
    assert.equal(closedLine(await s.read(left)), "Save the order how? Leave it open. Nobody answered in time.");
    const bare = await s.ask();
    await s.close(bare);
    assert.equal(closedWords(await s.read(bare)), "Nobody answered in time, so this question is closed.");
    assert.equal(closedLead(await s.read(bare)), "Save the order how? Nobody answered in time");
    const open = await s.ask();
    assert.equal(closedWords(await s.read(open)), "");
  }));

test("a choice that asks for a pick or a name can't be taken without a person", () =>
  withApp(async (s) => {
    const more = { label: "Project", button: "Add it", empty: "Pick a project" };
    const choices = [
      { value: "add", label: "Add to a project", list: { ...more, items: [{ value: "p1", label: "Example project" }] }, said: "Added to {answer}" },
      { value: "new", label: "Start a project", field: more, said: "Started {answer}" },
      { value: "none", label: "Use no project" },
    ];
    const id = await s.ask({ choices });
    for (const choice of ["add", "new"]) assert.equal((await s.close(id, { choice })).status, 400, choice);
    assert.equal((await s.close(id, { choice: "none" })).status, 200);
  }));

test("in the chat, under the whole question: why nobody can answer it any more", () => {
  const q = { title: "Which view?", body: "Which view?", choices: [{ value: "toast", label: "Show a toast" }] } as any;
  assert.equal(closedInChat({ ...q, closed: { at: 1, choice: "toast" } }, false), 'Nobody answered in time, so "Show a toast" was taken. To change it, write it in the chat.');
  assert.equal(closedInChat({ ...q, closed: { at: 1 } }, true), "A newer one is below.");
  assert.equal(closedInChat(q, false), "This question is closed. Nobody answered it.");
  const c = (id: string, createdAt: number, author = "agt_1") => ({ id, createdAt, author: { id: author }, choices: [], deleted: false }) as any;
  const said = (id: string) => ({ meta: { question: { taskId: "t_1", commentId: id, title: "" } } }) as any;
  assert.deepEqual([[said("b")], [], [said("a")]].map((msgs) => newerBelow(c("a", 1), [c("a", 1), c("b", 2)], msgs)), [true, false, false], "only one the chat shows");
  assert.equal(newerBelow(c("b", 2), [c("a", 1), c("b", 2)], [said("a")]), false, "an older one isn't newer");
});
