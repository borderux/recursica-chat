// SPDX-License-Identifier: AGPL-3.0-only
// A question and its answer stand together in the chat: open, it is down at the work; answered, it is directly
// above the person's answer (server/src/answerbubble.ts, web/src/worklast.ts). Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { inOrder } from "../web/src/worklast.ts";
import { agentNow } from "../web/src/agentsnow.ts";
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

test("\"Stopped\" stands once in a bubble", () => {
  assert.deepEqual(stoppedWords("Stopped", false), { line: "Stopped", mark: "" });
  assert.deepEqual(stoppedWords("Stopped.", true), { line: "Stopping…", mark: "" });
  assert.deepEqual(stoppedWords("I'm designing it.", false), { line: "I'm designing it.", mark: "Stopped" });
});
