// SPDX-License-Identifier: AGPL-3.0-only
// A question and its answer stand together in the chat: open, it is down at the work; answered, it is directly
// above the person's answer (server/src/answerbubble.ts, web/src/worklast.ts). Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { inOrder } from "../web/src/worklast.ts";
import { agentNow, waitsForPerson } from "../web/src/agentsnow.ts";
import { setAgentVoice, stoppedWords } from "../web/src/agentvoice.ts";
import { askedWords } from "../web/src/questionsaid.ts";

const CHOICES = [
  { value: "approve", label: "Looks right" },
  { value: "change", label: "Ask for a change", note: true },
];

test("two open questions both stay last; each moves above its answer, for everybody after a reload, and isn't unread again", async () => {
  const h = await startApp();
  try {
    setAgentVoice(true);
    const owner = await setupOwner(h);
    const designer = await mockAgent(owner, "designer");
    const { svc, db } = h.app;
    serviceCommand(db, "service-create", ["example-service"]);
    serviceCommand(db, "service-drive", ["example-service", "designer"]);
    const token = serviceCommand(db, "service-token", ["example-service"]).stdout ?? "";
    const call = async (path: string, body: object) => {
      const r = await fetch(h.url + path, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
      const json: any = await r.json();
      assert.ok(r.status < 300, JSON.stringify(json));
      return json;
    };
    const chat = (await owner.post("/api/chats", { name: "acme launch", agents: [designer.id] })).json.chat.id as string;
    const tasks = (await call(`/api/service/chats/${chat}/plans`, { agent: "designer", title: "The plan", steps: ["Brief", "Theme"] })).tasks;
    const say = async (text: string, question?: object) => (await call(`/api/service/chats/${chat}/agent-messages`, { agent: "designer", text, ...(question ? { question } : {}) })).messageId as string;
    const ask = async (t: string, title: string) => {
      const id = (await call(`/api/service/tasks/${t}/comments`, { body: title, title, choices: CHOICES })).comment.id as string;
      return { t, id, mid: await say(title, { taskId: t, commentId: id }) };
    };
    const brief = await ask(tasks[0].id, "Is this brief right?");
    const theme = await ask(tasks[1].id, "Which theme should I use?");
    const news = await say("The words are ready.");
    const shown = () => inOrder(svc.messages(chat) as any[], svc.tasks(chat)).list.filter((m: any) => m.kind === "text");
    assert.deepEqual(shown().map((m: any) => m.id), [news, brief.mid, theme.mid]);

    const reader = (db.prepare("SELECT id FROM users LIMIT 1").get() as any).id as string;
    const answer = (q: { t: string; id: string }, body: object) => owner.post(`/api/tasks/${q.t}/comments/${q.id}/answer`, body);
    const before = svc.message(brief.mid)!.ts;
    assert.equal((await answer(theme, { choice: "approve" })).status, 201);
    assert.equal((await answer(brief, { choice: "approve" })).status, 201);
    const list = svc.messages(chat).filter((m) => m.kind === "text");
    assert.deepEqual(list.map((m) => m.meta.answers?.commentId ?? m.id), [news, theme.mid, theme.id, brief.mid, brief.id], "stored so, and each above its answer");
    assert.deepEqual(shown().map((m: any) => m.id), list.map((m) => m.id));
    assert.equal(svc.message(brief.mid)!.meta.askedAt, before);
    assert.deepEqual(svc.message(brief.mid)!.meta.question.commentId, brief.id, "nothing of it is lost");

    // read up to just before the answers: only the news since then counts, not a question that moved
    const unread = () => svc.chatsForUser(reader).find((c) => c.id === chat)!.unread;
    db.prepare("UPDATE chat_reads SET ts = ? WHERE chat_id = ? AND user_id = ?").run(svc.message(news)!.ts, chat, reader);
    assert.equal(unread(), 0);
    db.prepare("UPDATE chat_reads SET ts = ? WHERE chat_id = ? AND user_id = ?").run(before - 1, chat, reader);
    assert.equal(unread(), 3, "never read: both questions and the news");
  } finally {
    await h.close();
  }
});

test("an answered question is its one line, and its text opens from it", () => {
  assert.deepEqual(askedWords({ title: "Is this brief right?", body: "Is this brief right?\n\nA garden website for neighbors." }), { heading: "Is this brief right?", text: "A garden website for neighbors." });
  assert.deepEqual(askedWords({ title: "Is this brief right?", body: "Is this brief right?" }), { heading: "Is this brief right?", text: "" });
  assert.deepEqual(askedWords({ title: null, body: "Which one?\n\nThe light or the dark one." } as any), { heading: "Which one?", text: "The light or the dark one." });
});

test("after a stop nothing is said to be worked on, also with its card left at Working; the next work is", () => {
  setAgentVoice(true);
  const m = (id: string, ts: number, meta: object) => ({ id, ts, kind: "status" as any, authorType: "agent" as const, authorId: "a1", meta });
  const card = (since: number | null, silent?: number) => ({ id: "t", archivedAt: null, openQuestion: null, title: "Write brief", assigneeType: "agent", assigneeId: "a1", status: "working", work: { worked: 0, since, ...(silent ? { silent } : {}) } }) as any;
  const stopped = m("w1", 50, { line: "Stopped", done: true, stopped: true, clock: { worked: 6, since: null } });
  assert.equal(agentNow("a1", [stopped], [card(20)], false), undefined, "its clock began before the stop");
  assert.equal(agentNow("a1", [stopped], [card(null, 30)], false), undefined, "nor is it missed");
  assert.equal(agentNow("a1", [stopped], [card(80)], false)?.on, "Write brief");
  assert.equal(agentNow("a1", [m("w1", 50, { line: "Done.", done: true })], [card(20)], false)?.on, "Write brief", "work that ended without a stop changes nothing");
  const next = m("w2", 90, { line: "I'm designing it.", clock: { worked: 0, since: 90 } });
  assert.equal(agentNow("a1", [stopped, next], [card(20)], false)?.on, "I'm designing it");
});

test("while an agent waits for an answer nothing says that it works; what somebody writes brings the sign back, and so does the answer", () => {
  setAgentVoice(true);
  const text = (ts: number, authorType: "user" | "agent", meta: object = {}) => ({ id: "m" + ts, ts, kind: "text" as const, authorType, authorId: authorType === "agent" ? "a1" : "u1", meta });
  const card = (over: object = {}) => ({ id: "t", archivedAt: null, openQuestion: { id: "q", roles: [] }, title: "Wireframe the layouts", assigneeType: "agent", assigneeId: "a1", status: "needs_you", work: { worked: 9, since: null }, ...over }) as any;
  const bubble = { id: "w", ts: 1, kind: "status" as any, authorType: "agent" as const, authorId: "a1", meta: { line: "I'm designing it.", helpers: [{ id: "a", name: "Wireframe the layouts", line: "", state: "waiting", taskId: "t", clock: { worked: 9, since: null } }], clock: { worked: 9, since: null } } };
  const asked = [bubble, text(2, "user"), text(3, "agent")];
  assert.equal(agentNow("a1", asked, [card()], true), undefined, "a sign from before the question counts for nothing");
  assert.equal(waitsForPerson("a1", asked, [card()]), true);
  assert.equal(waitsForPerson("a2", asked, [card()]), false);
  assert.equal(waitsForPerson("a1", [...asked, text(4, "user", { answers: { commentId: "other" } })], [card()]), true, "an answer to another card");
  assert.deepEqual(agentNow("a1", [...asked, text(4, "user")], [card()], true), { kind: "working", on: "" }, "it reads what somebody wrote");
  const goes = { worked: 9, since: 5 };
  assert.deepEqual(agentNow("a1", asked, [card({ status: "working", openQuestion: null, work: goes })], false), { kind: "working", on: "Wireframe the layouts", clock: goes });
});

test("\"Stopped\" stands once in a bubble", () => {
  assert.deepEqual(stoppedWords("Stopped", false), { line: "Stopped", mark: "" });
  assert.deepEqual(stoppedWords("Stopped.", true), { line: "Stopping…", mark: "" });
  assert.deepEqual(stoppedWords("Design stopped", false), { line: "Design stopped", mark: "" }, "the word isn't said twice");
  assert.deepEqual(stoppedWords("Design stopped", true), { line: "Design", mark: "Stopping…" });
  assert.deepEqual(stoppedWords("I'm designing it.", false), { line: "I'm designing it.", mark: "Stopped" });
});

test("a question nobody has to answer waits for nobody, and can be answered as long as it's there", async () => {
  const h = await startApp();
  try {
    setAgentVoice(true);
    const owner = await setupOwner(h);
    const designer = await mockAgent(owner, "designer");
    const { svc, db } = h.app;
    serviceCommand(db, "service-create", ["example-service"]);
    serviceCommand(db, "service-drive", ["example-service", "designer"]);
    const token = serviceCommand(db, "service-token", ["example-service"]).stdout ?? "";
    const send = async (method: string, path: string, body: object) => {
      const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: r.status, json: (await r.json()) as any };
    };
    const chat = (await owner.post("/api/chats", { name: "acme launch", agents: [designer.id] })).json.chat.id as string;
    const t = (await send("POST", `/api/service/chats/${chat}/plans`, { agent: "designer", title: "The plan", steps: ["Brief"] })).json.tasks[0].id as string;
    await send("PATCH", `/api/service/tasks/${t}`, { status: "working" });
    const ask = (optional: unknown) => send("POST", `/api/service/tasks/${t}/comments`, { body: "The brief", title: "The brief", choices: CHOICES, optional });
    assert.equal((await ask("yes")).status, 400);
    const q = (await ask(true)).json.comment;
    assert.equal(q.optional, true);
    const mid = (await send("POST", `/api/service/chats/${chat}/agent-messages`, { agent: "designer", text: "The brief", question: { taskId: t, commentId: q.id } })).json.messageId;
    const task = () => svc.task(t);
    assert.deepEqual([task().status, task().openQuestions, task().openApprovals, task().openQuestion], ["working", 0, 0, null]);
    await send("POST", `/api/service/chats/${chat}/agent-messages`, { agent: "designer", text: "The words are ready." });
    assert.notEqual(inOrder(svc.messages(chat) as any[], svc.tasks(chat)).list.at(-1)!.id, mid, "it stands where it was said");
    assert.equal((await send("PATCH", `/api/service/tasks/${t}`, { status: "done" })).status, 200);
    assert.equal((await owner.post(`/api/tasks/${t}/comments/${q.id}/answer`, { choice: "approve" })).status, 201);
    assert.equal(task().status, "done");
    assert.equal(svc.messages(chat).at(-2)!.id, mid);
  } finally {
    await h.close();
  }
});

test("an agent's message can be a picture and nothing else; it stays in its place, between a person's answers", async () => {
  const h = await startApp();
  try {
    setAgentVoice(true);
    const owner = await setupOwner(h);
    const designer = await mockAgent(owner, "designer");
    const { svc, db } = h.app;
    serviceCommand(db, "service-create", ["example-service"]);
    serviceCommand(db, "service-drive", ["example-service", "designer"]);
    const token = serviceCommand(db, "service-token", ["example-service"]).stdout ?? "";
    const post = async (path: string, body: object) => {
      const r = await fetch(h.url + path, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: r.status, json: (await r.json()) as any };
    };
    const chat = (await owner.post("/api/chats", { name: "acme launch", agents: [designer.id] })).json.chat.id as string;
    const other = (await owner.post("/api/chats", { name: "Another", agents: [designer.id] })).json.chat.id as string;
    const plan = async (c: string) => (await post(`/api/service/chats/${c}/plans`, { agent: "designer", title: "The plan", steps: ["Layout"] })).json.tasks[0].id as string;
    const [t, far] = [await plan(chat), await plan(other)];
    const PNG = Buffer.from("89504e470d0a1a0a0000000d494844520000002800000014080200000000000000", "hex");
    const file = (await post(`/api/service/tasks/${t}/files`, { name: "layout.png", data: PNG.toString("base64") })).json.files[0].id as string;
    const say = (more: object) => post(`/api/service/chats/${chat}/agent-messages`, { agent: "designer", ...more });
    const picture = { taskId: t, file, alt: "The layout, with the menu on the left" };
    for (const bad of [{ ...picture, taskId: far }, { ...picture, file: "f_none" }, { ...picture, alt: "" }, { ...picture, spot: { x: 0, y: 0, w: 1, h: 1 } }, "x"]) assert.equal((await say({ picture: bad })).status, 400);
    assert.equal((await say({})).status, 400, "neither words nor a picture");
    assert.equal((await say({ picture })).status, 201);
    assert.equal((await say({ picture, text: "The menu is on the left now." })).status, 201);
    const [alone, both] = (svc.messages(chat) as any[]).slice(-2);
    assert.deepEqual([alone.body, alone.meta.picture], [picture.alt, { file, alt: picture.alt, alone: true }]);
    assert.deepEqual([both.body, both.meta.picture], ["The menu is on the left now.", { file, alt: picture.alt }]);
  } finally {
    await h.close();
  }
});
