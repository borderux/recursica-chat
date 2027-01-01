// SPDX-License-Identifier: AGPL-3.0-only
// An approval its agent asks anew (server/src/questionreplaced.ts): never ended without a new card, never replaced once
// a person gave it, never by a question that asks for less or lets more people approve; and the old card is neither a
// yes nor a no. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, Client, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { parseWorkRoles, setRolesOfPerson, useWorkRoles } from "../server/src/workroles.ts";
import { taskCommentTools } from "../server/src/taskcomments.ts";
import { countAgain, AGAIN_AFTER_MS } from "../server/src/takesagain.ts";
import { closedInChat, closedLead, closedWords } from "../web/src/questionclosed.ts";

const APPROVE = { value: "approve", label: "Accept layout" };
const LEFT = { value: "left", label: "On the left" };
const CHANGE = { value: "change", label: "Ask for a change", note: true };
const CARD = [APPROVE, LEFT, CHANGE];

async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const [designer, writer] = [await mockAgent(owner, "designer"), await mockAgent(owner, "writer")];
  const db = h.app.db;
  serviceCommand(db, "service-create", ["example-service"]);
  for (const a of ["designer", "writer"]) serviceCommand(db, "service-drive", ["example-service", a]);
  const token = serviceCommand(db, "service-token", ["example-service"]).stdout ?? "";
  const service = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  const chat = (await owner.post("/api/chats", { name: "acme launch", agents: [designer.id, writer.id] })).json.chat;
  const make = (title: string, agent = designer.id) => h.app.svc.createTask({ chatId: chat.id, title, assigneeType: "agent", assigneeId: agent, createdBy: agent }).id as string;
  const task = make("Wireframe the layouts");
  h.app.svc.updateTask(task, { status: "working" });
  const ask = (more: Record<string, unknown> = {}, on = task) => service("POST", `/api/service/tasks/${on}/comments`, { body: "Is this layout right?", title: "Is this layout right?", choices: CARD, ...more });
  const asked = async (more: Record<string, unknown> = {}, on = task) => {
    const r = await ask(more, on);
    assert.equal(r.status, 201, JSON.stringify(r.json));
    return r.json.comment.id as string;
  };
  const close = (id: string, body: unknown = {}) => service("POST", `/api/service/tasks/${task}/comments/${id}/close`, body);
  const answer = (id: string, body: unknown, who: Client = owner) => who.post(`/api/tasks/${task}/comments/${id}/answer`, body);
  const list = async () => (await service("GET", `/api/service/tasks/${task}/comments`)).json.comments as any[];
  const read = async (id: string) => (await list()).find((c) => c.id === id);
  const open = async () => (await list()).filter((c) => c.choices && !c.answer && !c.closed).map((c) => c.id);
  return { h, db, owner, designer, writer, service, chat, make, task, ask, asked, close, answer, list, read, open };
}
const withApp = async (f: (s: Awaited<ReturnType<typeof seed>>) => Promise<void>) => {
  const h = await startApp();
  try {
    await f(await seed(h));
  } finally {
    await h.close();
  }
};

test("an agent can't end an approval, only ask it anew: one card is open at any time", () =>
  withApp(async (s) => {
    assert.equal((await s.service("GET", "/api/service/features")).json.approvalReplaces, true);
    for (const label of ["Accept layout", "Accept design"]) {
      const old = await s.asked({ choices: [{ ...APPROVE, label }, CHANGE] });
      for (const body of [{}, { choice: "approve" }, { took: { text: "Accepted." } }, { over: true }, { over: true, by: old }, { by: old }]) assert.equal((await s.close(old, body)).status, 403, `${label}: ${JSON.stringify(body)}`);
      assert.deepEqual(await s.open(), [old], "it still waits");
      const next = await s.asked({ replaces: old, choices: [{ ...APPROVE, label }, CHANGE] });
      assert.deepEqual(await s.open(), [next]);
      assert.deepEqual([s.h.app.svc.task(s.task).status, s.h.app.svc.task(s.task).openApprovals], ["needs_you", 1]);
      assert.equal((await s.answer(next, { choice: "approve" })).status, 201);
    }
  }));

test("the old card is neither a yes nor a no, names nobody, and leads to the new one", () =>
  withApp(async (s) => {
    const logs: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => void logs.push(a.join(" "));
    let old = "", next = "";
    try {
      old = await s.asked();
      next = await s.asked({ replaces: old });
    } finally {
      console.log = log;
    }
    const q = await s.read(old);
    assert.equal(q.answer, null);
    assert.deepEqual(Object.keys(q.closed).sort(), ["at", "by"]);
    assert.equal(q.closed.by, next);
    assert.equal(closedWords(q), "A newer version took its place.");
    assert.equal(closedLead(q), "Is this layout right? A newer version took its place");
    assert.equal(closedInChat(q, false), "A newer version took its place.");
    assert.equal(closedInChat(q, true), "A newer one is below.");
    const text = String(await taskCommentTools(s.h.app).find((x) => x.name === "task_comments")!.run({ task_id: s.task }, { agent: { id: s.designer.id } } as any));
    assert.match(text, new RegExp(`\\(over: a newer question, ${next}, took its place\\. Nobody answered this one, and nothing was approved\\)`));
    assert.deepEqual(logs.filter((l) => l.includes(old)), [`Question ${old} was replaced by ${next}, asked by agent ${s.designer.id}.`], "one line, with no text of the card");
  }));

test("a person's yes stands: just before the new card it refuses that card, just after it it's refused itself", () =>
  withApp(async (s) => {
    const first = await s.asked();
    assert.equal((await s.answer(first, { choice: "approve" })).status, 201);
    const no = await s.ask({ replaces: first });
    assert.deepEqual([no.status, no.json.answered], [409, true]);
    assert.deepEqual([await s.open(), (await s.read(first)).answer.choice, (await s.list()).filter((c) => c.choices).length], [[], "approve", 1], "no new card came");

    const old = await s.asked();
    const next = await s.asked({ replaces: old });
    const late = await s.answer(old, { choice: "approve" });
    assert.equal(late.status, 409);
    assert.match(late.json.error, /^A newer version took this question's place, so your answer wasn't taken\./);
    assert.deepEqual([(await s.read(old)).answer, await s.open()], [null, [next]], "nothing was approved");

    // at the same moment: whichever comes first, there's one yes at most, and never a yes with a new card beside it
    for (let i = 0; i < 6; i++) {
      const at = await s.asked({ title: `Round ${i}?`, body: `Round ${i}?` });
      const press = () => s.answer(at, { choice: "approve" });
      const again = () => s.ask({ replaces: at, title: `Round ${i}?`, body: `Round ${i}?` });
      const [p, a] = i % 2 ? await Promise.all([press(), again()]) : (await Promise.all([again(), press()])).reverse();
      assert.deepEqual([p!.status, a!.status].sort(), [201, 409]);
      if (p!.status === 201) assert.equal(a!.json.answered, true);
      else await s.answer(a!.json.comment.id, { choice: "approve" });
    }
  }));

test("a stop between the new card and the old one's end does neither, and the same request then makes one open card", () =>
  withApp(async (s) => {
    const old = await s.asked();
    // the old one's end fails, as when the server stops there
    s.db.exec("CREATE TRIGGER stop_here BEFORE UPDATE OF closed ON task_comments BEGIN SELECT RAISE(ABORT, 'stopped'); END");
    await s.ask({ replaces: old }).catch(() => {});
    assert.deepEqual([await s.open(), (await s.list()).length], [[old], 1], "no second card");
    s.db.exec("DROP TRIGGER stop_here");
    const next = await s.asked({ replaces: old });
    assert.deepEqual(await s.open(), [next]);

    // approved while the server was away: the same request is refused, and the yes stands
    s.db.exec("CREATE TRIGGER stop_here BEFORE UPDATE OF closed ON task_comments BEGIN SELECT RAISE(ABORT, 'stopped'); END");
    await s.ask({ replaces: next }).catch(() => {});
    s.db.exec("DROP TRIGGER stop_here");
    assert.equal((await s.answer(next, { choice: "approve" })).status, 201);
    const no = await s.ask({ replaces: next });
    assert.deepEqual([no.status, no.json.answered, await s.open()], [409, true, []]);
  }));

test("an answer that asks for a change still lets the new card come, and the same request twice makes one card", () =>
  withApp(async (s) => {
    const a = await s.asked();
    await s.answer(a, { choice: "left" });
    const b = await s.asked({ replaces: a });
    assert.equal((await s.ask({ replaces: a })).json.comment.id, b);
    await s.answer(b, { choice: "change", note: "Two pages are enough." });
    const c = await s.asked({ replaces: b });
    assert.deepEqual(await s.open(), [c]);
  }));

test("refused, and the approval still waits: a new question without approve, an optional one, another agent's or another task's card", () =>
  withApp(async (s) => {
    const old = await s.asked();
    const no = async (body: Record<string, unknown>) => {
      const r = await s.ask(body);
      return [r.status, r.json.answered];
    };
    for (const more of [{ choices: [LEFT, { value: "top", label: "On top" }] }, { optional: true }]) assert.deepEqual(await no({ replaces: old, ...more }), [409, undefined], JSON.stringify(more));
    const theirs = s.make("Write the summary", s.writer.id);
    assert.equal((await s.ask({ replaces: old }, theirs)).status, 409, "another agent of the same service");
    assert.equal((await s.ask({ replaces: old }, s.make("Design the pages"))).status, 409, "the same agent on another task");
    assert.equal((await s.ask({ replaces: old, body: "" })).status, 400, "a card that says nothing");
    assert.deepEqual(await s.open(), [old]);
  }));

test("nothing brings the old card back, and nothing is taken on it", () =>
  withApp(async (s) => {
    const choices = [{ value: "toast", label: "Show a toast", recommended: true, reason: "It keeps people on the page." }, { value: "page", label: "Open a page" }];
    const old = await s.asked({ choices, takes: { choice: "toast", inMs: 60_000 } });
    assert.equal((await s.owner.post(`/api/tasks/${s.task}/comments/${old}/begin`, {})).status, 200);
    const next = await s.asked({ choices, replaces: old });
    for (const body of [{ choice: "toast" }, { took: { choice: "toast", text: "I took the toast." } }]) {
      const r = await s.close(old, body);
      assert.deepEqual([r.status, r.json.replaced], [409, true], JSON.stringify(body));
    }
    assert.equal((await s.close(old)).status, 200, "a bare closing changes nothing");
    assert.equal((await s.owner.post(`/api/tasks/${s.task}/comments/${old}/change`, {})).status, 409);
    countAgain(s.h.app, Date.now() + AGAIN_AFTER_MS * 2);
    assert.deepEqual([(await s.read(old)).closed.by, await s.open()], [next, [next]]);
  }));

test("the new approval is for the same people or fewer", () =>
  withApp(async (s) => {
    useWorkRoles(s.db, parseWorkRoles({ roles: ["Reviewer", "Approver"] }));
    const r = await s.owner.post("/api/users", { email: "person-a@example.com", name: "person-a", password: "example-password-1", role: "member" });
    setRolesOfPerson(s.db, r.json.user.id, ["Reviewer"]);
    const only = (workRoles?: string[]) => [{ ...APPROVE, ...(workRoles ? { workRoles } : {}) }, CHANGE];
    const old = await s.asked({ choices: only(["Approver"]) });
    for (const more of [{ choices: only() }, { choices: only(["Reviewer", "Approver"]) }, { choices: only(), workRoles: ["Reviewer"] }]) assert.equal((await s.ask({ replaces: old, ...more })).status, 409, JSON.stringify(more));
    const next = await s.asked({ replaces: old, choices: only(), workRoles: ["Approver"] });
    assert.deepEqual(await s.open(), [next]);
    const wide = await s.asked({ title: "Another?", body: "Another?" });
    assert.ok(await s.asked({ replaces: wide, choices: only(["Approver"]) }), "fewer people is fine");
  }));
