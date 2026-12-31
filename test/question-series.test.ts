// SPDX-License-Identifier: AGPL-3.0-only
// Questions asked one at a time, and the picture a question is about (server/src/questionseries.ts,
// web/src/questionseries.ts): "2 of 3", the next question in the place of the one answered, the task
// at Needs you until the series ends, one message in the chat for the series, and a spot marked on the
// picture. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { QUESTION_GRACE_MS } from "../server/src/questionsinchat.ts";
import { chatQuestionView } from "../web/src/chatquestion.ts";
import { nextWords, seriesWords, spotBox } from "../web/src/questionseries.ts";

const CHOICES = [
  { value: "fix", label: "Fix it" },
  { value: "fine", label: "It's fine" },
  { value: "rest", label: "Decide the rest for me", ends: true },
];
const SPOT = { x: 0.1, y: 0.2, w: 0.3, h: 0.1 };
/** A PNG's signature and its header: 40 by 20. */
const PNG = Buffer.from("89504e470d0a1a0a0000000d494844520000002800000014080200000000000000", "hex");

async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const reviewer = await mockAgent(owner, "reviewer");
  const db = h.app.db;
  serviceCommand(db, "service-create", ["example-service"]);
  serviceCommand(db, "service-drive", ["example-service", "reviewer"]);
  const token = serviceCommand(db, "service-token", ["example-service"]).stdout ?? "";
  const service = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  const chat = (await owner.post("/api/chats", { name: "acme launch", agents: [reviewer.id] })).json.chat;
  const plan = await service("POST", `/api/service/chats/${chat.id}/plans`, { agent: "reviewer", title: "Review", steps: ["Review the week screen", "Review the day screen"] });
  const [task, other] = plan.json.tasks;
  const ask = (at: number, extra: Record<string, unknown> = {}, taskId = task.id) => service("POST", `/api/service/tasks/${taskId}/comments`, { body: `Question ${at}?`, title: `Question ${at}?`, choices: CHOICES, series: { id: "week", at, of: 3 }, ...extra });
  const answer = (id: string, choice: string) => owner.post(`/api/tasks/${task.id}/comments/${id}/answer`, { choice });
  const status = () => h.app.svc.task(task.id).status;
  const comments = async () => (await owner.get(`/api/tasks/${task.id}/comments`)).json.comments as any[];
  return { owner, service, chat, task, other, ask, answer, status, comments };
}

test("a series is asked one at a time: a second open one is refused, each answer keeps the task at Needs you until the last, and each is kept", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const features = (await s.service("GET", "/api/service/features")).json;
    assert.equal(features.questionSeries, true);
    assert.equal(features.questionPictures, true);
    const one = await s.ask(1);
    assert.equal(one.status, 201, JSON.stringify(one.json));
    assert.deepEqual(one.json.comment.series, { id: "week", at: 1, of: 3 });
    const early = await s.ask(2);
    assert.equal(early.status, 409, "one waits: the next is refused");
    assert.equal((await s.answer(one.json.comment.id, "fix")).status, 201);
    assert.equal(s.status(), "needs_you", "more to come: the box stays");
    const two = await s.ask(2);
    assert.equal(two.status, 201);
    await s.answer(two.json.comment.id, "fine");
    const three = await s.ask(3);
    await s.answer(three.json.comment.id, "fine");
    assert.equal(s.status(), "working", "the last answer moves the task on");
    assert.deepEqual((await s.comments()).filter((c) => c.choices).map((c) => c.answer.choice), ["fix", "fine", "fine"]);
  } finally {
    await h.close();
  }
});

test("a lesser choice is kept as one, so its button is smaller, and it's answered like any other", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const choices = [{ value: "all", label: "Fix it on every screen" }, { value: "here", label: "Only on this screen", small: true }];
    const one = await s.ask(1, { choices });
    assert.equal(one.status, 201, JSON.stringify(one.json));
    const kept = (await s.comments()).find((c) => c.id === one.json.comment.id).choices;
    assert.deepEqual(kept.map((c: any) => [c.label, c.small]), [["Fix it on every screen", undefined], ["Only on this screen", true]]);
    assert.equal((await s.answer(one.json.comment.id, "here")).status, 201);
    assert.equal((await s.ask(2, { choices: [{ ...choices[1], small: "yes" }] })).status, 400);
  } finally {
    await h.close();
  }
});

test("a choice that ends the series moves the task on at once", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const one = await s.ask(1);
    await s.answer(one.json.comment.id, "rest");
    assert.equal(s.status(), "working");
    const q = (await s.comments()).find((c) => c.id === one.json.comment.id);
    assert.equal(nextWords(q), "", "nothing comes next");
  } finally {
    await h.close();
  }
});

test("in the chat each question of a series has a message of its own, below the answer before it; one from before that shows in the first one's place", async () => {
  const h = await startApp();
  const was = process.env.CIRCLECHAT_AGENT_VOICE;
  process.env.CIRCLECHAT_AGENT_VOICE = "on";
  try {
    const s = await seed(h);
    const one = (await s.ask(1)).json.comment;
    const asked = () => (h.app.db.prepare("SELECT meta FROM messages WHERE chat_id = ?").all(s.chat.id) as any[]).map((m) => JSON.parse(m.meta ?? "{}").question?.commentId).filter(Boolean);
    assert.equal(h.app.driven.questions.look(one.createdAt + QUESTION_GRACE_MS + 1000), 1);
    await s.answer(one.id, "fix");
    const ref = { taskId: s.task.id, commentId: one.id, title: "" };
    let view = chatQuestionView(ref, await s.comments(), "needs_you") as any;
    assert.equal(view.q.id, one.id);
    assert.equal(nextWords(view.q), "Your answer is kept. Question 2 of 3 comes here next.");
    const two = (await s.ask(2)).json.comment;
    assert.equal(h.app.driven.questions.look(two.createdAt + 3 * QUESTION_GRACE_MS), 0, "it has its message already");
    assert.deepEqual(asked(), [one.id, two.id]);
    assert.equal((h.app.svc.messages(s.chat.id) as any[]).at(-1).meta.question.commentId, two.id, "last in the chat, at once");
    assert.equal((chatQuestionView(ref, await s.comments(), "needs_you", new Set(asked())) as any).q.id, one.id, "the first one stays with its answer");
    view = chatQuestionView(ref, await s.comments(), "needs_you");
    assert.equal(view.q.id, two.id, "the next question, in the same place");
    assert.equal(seriesWords(view.q), "2 of 3");
  } finally {
    if (was === undefined) delete process.env.CIRCLECHAT_AGENT_VOICE;
    else process.env.CIRCLECHAT_AGENT_VOICE = was;
    await h.close();
  }
});

test("a question carries a picture on its own task, with the spot; anything else is 400 and asks nothing", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const put = async (taskId: string) => {
      const r = await s.service("POST", `/api/service/tasks/${taskId}/files`, { name: "week.png", data: PNG.toString("base64") });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      return r.json.files[0].id as string;
    };
    const file = await put(s.task.id);
    const elsewhere = await put(s.other.id);
    const good = { file, alt: "The week screen, with the Due column marked", spot: SPOT };
    for (const [picture, why] of [
      [{ ...good, file: elsewhere }, /isn't a PNG or JPEG on this task/],
      [{ ...good, alt: "" }, /picture\.alt/],
      [{ ...good, spot: { ...SPOT, x: 0.9 } }, /picture\.spot/],
      [{ ...good, spot: { ...SPOT, w: 0 } }, /picture\.spot/],
      [{ ...good, note: "x" }, /only/],
    ] as const) {
      const r = await s.ask(1, { picture });
      assert.equal(r.status, 400);
      assert.match(r.json.error, why);
    }
    assert.equal((await s.ask(1, { series: { id: "week", at: 4, of: 3 } })).status, 400);
    assert.equal((await s.service("POST", `/api/service/tasks/${s.task.id}/comments`, { body: "A note", series: { id: "week", at: 1, of: 3 } })).status, 400, "a comment that asks nothing has no series");
    assert.equal((await s.comments()).length, 0);
    const q = await s.ask(1, { picture: good });
    assert.equal(q.status, 201, JSON.stringify(q.json));
    assert.deepEqual((await s.comments())[0].picture, good);
  } finally {
    await h.close();
  }
});

test("the web app: a question alone has no step, and a spot stays inside its picture", () => {
  assert.equal(seriesWords({}), "");
  assert.equal(seriesWords({ series: { id: "a", at: 1, of: 1 } }), "");
  assert.deepEqual(spotBox({ x: 0, y: 0.5, w: 1, h: 0.1 }, 0.01), { left: "0%", top: "49%", width: "100%", height: "12%" });
});
