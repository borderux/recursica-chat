// SPDX-License-Identifier: AGPL-3.0-only
// A person's message in a group that names no one (server/src/whichagent.ts): one service reads it and says
// which agent it's for; a stop never waits; it's answered once. Generic names only.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { WebSocket } from "ws";
import { startApp, setupOwner, mockAgent, waitFor, Client, type Harness } from "./helpers.ts";
import { serviceCommand, serviceForToken } from "../server/src/serviceaccounts.ts";
import { asksWhichAgent, AWAY_MS, GONE_MS, PICK_UP_MS, SAY_MS, UNREAD_LINE, UNREAD_MS, WhichAgent } from "../server/src/whichagent.ts";
import { now } from "../server/src/db.ts";

const KEY = "CIRCLECHAT_ASK_WHICH_AGENT";
const had = process.env[KEY];
before(() => void (process.env[KEY] = "on"));
after(() => void (had === undefined ? delete process.env[KEY] : (process.env[KEY] = had)));

const svcCall = (h: Harness, t: string) => async (method: string, path: string, body?: unknown) => {
  const r = await fetch(h.url + path, {
    method,
    headers: { authorization: `Bearer ${t}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  try {
    return { status: r.status, json: JSON.parse(text) };
  } catch {
    return { status: r.status, json: text as any };
  }
};

/** A service's harness, connected; `reads`: one that says it reads messages that name no one, as each does once it's connected. */
async function connect(h: Harness, s: { token: string; call: ReturnType<typeof svcCall> }, reads = true) {
  const ws = new WebSocket(h.url.replace("http", "ws") + "/ws/service", { headers: { authorization: `Bearer ${s.token}` } });
  let hello = false;
  ws.on("message", (d) => void (hello ||= JSON.parse(String(d)).type === "hello"));
  await waitFor(() => hello, "the service's hello");
  if (reads) await s.call("GET", "/api/service/unnamed");
  return {
    /** Gone, and the server knows it. */
    leave: async () => {
      const open = () => (h.app.driven.which as any).services.get(serviceIdOf(h, s.token))?.open.size ?? 0;
      const before = open();
      ws.close();
      await waitFor(() => open() < before, "the server to see it leave");
    },
  };
}
const serviceIdOf = (h: Harness, token: string) => serviceForToken(h.app.db, token)!.id;

/** Three agents: two services drive a designer and a writer, and one of them a reviewer too. A group with two people. */
async function seed(h: Harness, people = 2, reads: { one?: boolean; two?: boolean } = {}) {
  const owner = await setupOwner(h);
  const designer = await mockAgent(owner, "designer");
  const writer = await mockAgent(owner, "writer");
  const reviewer = await mockAgent(owner, "reviewer");
  const db = h.app.db;
  // a fixed order that no clock tick can change
  [designer, writer, reviewer].forEach((a, i) => db.prepare("UPDATE agents SET created_at = ? WHERE id = ?").run(1000 + i, a.id));
  const service = (name: string, ...agents: string[]) => {
    serviceCommand(db, "service-create", [name]);
    for (const a of agents) serviceCommand(db, "service-drive", [name, a]);
    const token = serviceCommand(db, "service-token", [name]).stdout ?? "";
    return { token, call: svcCall(h, token) };
  };
  const one = service("example-service", "designer", "reviewer");
  const two = service("other-service", "writer");
  const online = { one: await connect(h, one, reads.one ?? true), two: await connect(h, two, reads.two ?? true) };
  const chat = (await owner.post("/api/chats", { name: "acme launch", agents: [designer.id, writer.id, reviewer.id] })).json.chat;
  if (people > 1) {
    const u = (await owner.post("/api/users", { email: "person-a@example.com", name: "Person A", password: "example-password-1", role: "member" })).json.user;
    const id = u?.id ?? (db.prepare("SELECT id FROM users WHERE email = 'person-a@example.com'").get() as any).id;
    db.prepare("INSERT INTO chat_members(chat_id, member_type, member_id) VALUES(?, 'user', ?)").run(chat.id, id);
  }
  const say = async (body: string, c: Client = owner, to = chat.id) => (await c.post(`/api/chats/${to}/messages`, { body })).json.message;
  /** The requests a message became: each agent's handle, and how it came by it. */
  const got = (mid: string) =>
    (db.prepare("SELECT id FROM service_requests WHERE message_id = ? ORDER BY created_at, rowid").all(mid) as any[]).map((r) => h.app.driven.request(r.id)).map((r) => [r.agent, r.unnamed]);
  const spoke = (a: { id: string }) => h.app.svc.insertMessage({ chatId: chat.id, authorType: "agent", authorId: a.id, kind: "text", body: "done", meta: {} });
  const row = (mid: string) => db.prepare("SELECT * FROM unnamed_messages WHERE message_id = ?").get(mid) as any;
  return { owner, designer, writer, reviewer, db, one, two, online, chat, say, got, spoke, row };
}
const using = async (people: number, fn: (s: Awaited<ReturnType<typeof seed>>, h: Harness) => Promise<void>, reads: { one?: boolean; two?: boolean } = {}) => {
  const h = await startApp();
  try {
    await fn(await seed(h, people, reads), h);
  } finally {
    h.app.driven.stop();
    await h.close();
  }
};

test("the setting: off unless it's on, and a typo stops the server", () => {
  assert.deepEqual([asksWhichAgent({}), asksWhichAgent({ [KEY]: "off" }), asksWhichAgent({ [KEY]: " On " })], [false, false, true]);
  assert.throws(() => asksWhichAgent({ [KEY]: "yes" }), /isn't supported/);
});

test("off: the agent that spoke last gets the message, and the routes aren't there", async () => {
  process.env[KEY] = "off";
  try {
    await using(2, async (s) => {
      s.spoke(s.writer);
      const m = await s.say("please plan a page for the launch");
      assert.deepEqual(s.got(m.id), [["writer", undefined]]);
      assert.equal(s.row(m.id), undefined);
      assert.equal((await s.one.call("GET", "/api/service/unnamed")).status, 404);
      assert.equal((await s.one.call("GET", "/api/service/features")).json.whichAgent, false);
    });
  } finally {
    process.env[KEY] = "on";
  }
});

test("one service is asked, and the agent it names gets the stored message, once", async () => {
  await using(2, async (s, h) => {
    const events: any[] = [];
    const ws = new WebSocket(h.url.replace("http", "ws") + "/ws/service", { headers: { authorization: `Bearer ${s.one.token}` } });
    ws.on("message", (d) => events.push(JSON.parse(String(d))));
    await waitFor(() => events.find((e) => e.type === "hello"), "the service's hello");
    const m = await s.say("please write the interview questions");
    const { question } = await waitFor(() => events.find((e) => e.type === "service_unnamed"), "the question");
    ws.close();
    assert.deepEqual(s.got(m.id), [], "no agent has it yet");
    assert.deepEqual([question.messageId, question.text, question.alone, question.last, question.from.type], [m.id, "please write the interview questions", false, "", "user"]);
    assert.deepEqual(question.people.map((p: any) => p.name).includes("Person A"), true, "the people's names, so a message to one of them can be told apart");
    assert.ok(question.people.every((p: any) => p.handle && !p.handle.includes("@")));
    assert.deepEqual(question.agents.map((a: any) => a.handle).sort(), ["designer", "reviewer", "writer"]);
    assert.deepEqual((await s.two.call("GET", "/api/service/unnamed")).json.questions, []);
    const path = `/api/service/unnamed/${m.id}`;
    assert.equal((await s.two.call("PATCH", path, { state: "taken" })).status, 409, "another service isn't asked");
    assert.equal((await s.two.call("PATCH", path, { answer: { kind: "one", agent: "writer" } })).status, 409);
    assert.equal((await s.one.call("PATCH", path, { state: "taken" })).json.question.state, "taken");
    assert.equal((await s.one.call("PATCH", path, { state: "taken" })).status, 200, "again, after a restart");
    assert.equal((await s.one.call("GET", "/api/service/unnamed")).json.questions.length, 1);
    assert.equal((await s.one.call("PATCH", path, { answer: { kind: "one", agent: "nobody-here" } })).status, 409);
    assert.equal((await s.one.call("PATCH", path, { answer: { kind: "two", agents: ["writer", "writer"] } })).status, 400);
    assert.equal((await s.one.call("PATCH", path, { answer: { kind: "maybe" } })).status, 400);
    assert.deepEqual((await s.one.call("PATCH", path, { answer: { kind: "one", agent: "@writer" } })).json, { ok: true, agent: "writer" });
    assert.equal((await s.one.call("PATCH", path, { answer: { kind: "one", agent: "designer" } })).status, 409, "a second answer does nothing");
    assert.deepEqual(s.got(m.id), [["writer", "chosen"]]);
    const kept = s.row(m.id);
    assert.deepEqual([kept.state, kept.answer, kept.text], ["done", "one", "please write the interview questions"]);
    assert.ok(kept.handed_at >= kept.created_at);
  });
});

test("two agents: the first is given it, and told both; nobody: no agent hears of it", async () => {
  await using(2, async (s, h) => {
    const m = await s.say("someone should look at the draft");
    await s.one.call("PATCH", `/api/service/unnamed/${m.id}`, { answer: { kind: "two", agents: ["reviewer", "writer"] } });
    assert.deepEqual(s.got(m.id), [["reviewer", "which"]]);
    const r = s.db.prepare("SELECT id FROM service_requests WHERE message_id = ?").get(m.id) as any;
    assert.deepEqual(h.app.driven.request(r.id).unnamedAgents, ["reviewer", "writer"]);
    const talk = await s.say("lunch at @noon?");
    assert.deepEqual((await s.one.call("PATCH", `/api/service/unnamed/${talk.id}`, { answer: { kind: "nobody" } })).json, { ok: true, agent: "" });
    assert.deepEqual(s.got(talk.id), []);
  });
});

test("not taken in time: the next service is asked, then the first again; one that reads is never hurried", async () => {
  await using(2, async (s, h) => {
    const m = await s.say("please plan a page");
    const which = h.app.driven.which;
    const holder = () => (s.db.prepare("SELECT a.name FROM unnamed_messages u JOIN service_accounts a ON a.id = u.service_id WHERE u.message_id = ?").get(m.id) as any).name;
    assert.equal(holder(), "example-service");
    assert.equal(which.look(now() + PICK_UP_MS - 5000), 0, "not yet");
    assert.equal(which.look(now() + PICK_UP_MS + 1), 1);
    assert.equal(holder(), "other-service");
    assert.equal((await s.one.call("PATCH", `/api/service/unnamed/${m.id}`, { answer: { kind: "one", agent: "writer" } })).status, 409, "too late: another one is asked");
    assert.equal(which.look(now() + PICK_UP_MS + 1), 1);
    assert.equal(holder(), "example-service");
    assert.equal((await s.one.call("PATCH", `/api/service/unnamed/${m.id}`, { state: "taken" })).status, 200);
    assert.equal(which.look(now() + GONE_MS - 5000), 0, "nearly five minutes of reading, with no word");
    assert.equal(holder(), "example-service");
  });
});

test("while work runs, the agent that spoke last gets the message at once; read for the others only once it's not its own", async () => {
  await using(2, async (s, h) => {
    s.spoke(s.designer);
    const task = (await s.owner.post("/api/tasks", { chatId: s.chat.id, title: "Build it" })).json.task;
    assert.equal((await s.one.call("PATCH", `/api/service/tasks/${task.id}`, { status: "working", assignee: "designer" })).status, 200);
    const m = await s.say("no, leave it, I don't want this any more");
    assert.deepEqual(s.got(m.id), [["designer", "first"]]);
    assert.deepEqual((await s.one.call("GET", "/api/service/unnamed")).json.questions, [], "nobody else reads it yet");
    // its service took it: never hurried, and closed without a word it's settled
    const req = (s.db.prepare("SELECT id FROM service_requests WHERE message_id = ?").get(m.id) as any).id;
    await s.one.call("PATCH", `/api/service/requests/${req}`, { state: "taken" });
    assert.equal(h.app.driven.which.look(now() + 60 * 60_000), 0);
    assert.equal(s.row(m.id).state, "first");
    await s.one.call("PATCH", `/api/service/requests/${req}`, { state: "done" });
    assert.equal(h.app.driven.which.look(now() + 60 * 60_000), 0);
    assert.deepEqual([s.row(m.id).state, s.row(m.id).answer, s.row(m.id).text], ["done", "first", ""]);

    const w = await s.say("please write the interview questions");
    const path = `/api/service/unnamed/${w.id}`;
    assert.equal((await s.two.call("PATCH", path, { answer: { kind: "not-mine" } })).status, 409, "only the agent that has it says so");
    assert.equal((await s.one.call("PATCH", path, { answer: { kind: "not-mine" } })).status, 200);
    assert.equal((await s.one.call("PATCH", path, { answer: { kind: "not-mine" } })).status, 409);
    await s.one.call("PATCH", path, { answer: { kind: "one", agent: "writer" } });
    assert.deepEqual(s.got(w.id), [["designer", "first"], ["writer", "chosen"]]);

    // it goes on with the very agent that had let it go: given to it again
    const again = await s.say("and the title?");
    await s.one.call("PATCH", `/api/service/unnamed/${again.id}`, { answer: { kind: "not-mine" } });
    await s.one.call("PATCH", `/api/service/unnamed/${again.id}`, { answer: { kind: "goes-on", agent: "designer" } });
    assert.deepEqual(s.got(again.id), [["designer", "goes-on"], ["designer", "goes-on"]], "it let the message go, so it is given it again");

    // nobody picks it up: read for the others after all
    const lost = await s.say("is anyone there?");
    assert.equal(h.app.driven.which.look(now() + PICK_UP_MS + 1), 1);
    assert.equal(s.row(lost.id).state, "asked");
  });
});

test('a bare "stop" goes to the agent that spoke last at once, with no work running too', async () => {
  await using(2, async (s) => {
    s.spoke(s.writer);
    for (const body of ["stop", "Stop."]) {
      const m = await s.say(body);
      assert.deepEqual(s.got(m.id), [["writer", undefined]]);
      assert.equal(s.row(m.id), undefined);
    }
  });
});

test("one person alone with agents always gets an answer; with one agent it goes there as before", async () => {
  await using(1, async (s) => {
    const m = await s.say("fine by me");
    assert.equal((await s.one.call("GET", "/api/service/unnamed")).json.questions[0].alone, true);
    assert.equal((await s.one.call("PATCH", `/api/service/unnamed/${m.id}`, { answer: { kind: "nobody" } })).status, 409);
    assert.equal((await s.one.call("PATCH", `/api/service/unnamed/${m.id}`, { answer: { kind: "goes-on", agent: "designer" } })).status, 200);
    assert.deepEqual(s.got(m.id), [["designer", "goes-on"]]);
    const small = (await s.owner.post("/api/chats", { name: "Small", agents: [s.writer.id] })).json.chat;
    const w = await s.say("please write the interview questions", s.owner, small.id);
    assert.deepEqual(s.got(w.id), [["writer", undefined]]);
  });
});

test("a message that names someone isn't read: the agents named get it, and one for people reaches no agent", async () => {
  await using(2, async (s) => {
    s.spoke(s.designer);
    const a = await s.say("@writer please write the interview questions");
    assert.deepEqual(s.got(a.id), [["writer", undefined]]);
    const h = (s.db.prepare("SELECT handle FROM user_handles WHERE user_id = (SELECT id FROM users WHERE email = 'person-a@example.com')").get() as any)?.handle ?? "person-a";
    const p = await s.say(`@${h} nice job!`);
    assert.deepEqual(s.got(p.id), []);
    assert.equal(s.row(p.id), undefined);
    // also with one agent in the group, while another person is there
    const small = (await s.owner.post("/api/chats", { name: "Small", agents: [s.writer.id] })).json.chat;
    s.db.prepare("INSERT INTO chat_members(chat_id, member_type, member_id) SELECT ?, 'user', id FROM users WHERE email = 'person-a@example.com'").run(small.id);
    assert.deepEqual(s.got((await s.say(`@${h} nice job!`, s.owner, small.id)).id), []);
  });
});

test("sent on: the next agent gets the same stored message and asks again; each step once", async () => {
  await using(2, async (s) => {
    const m = await s.say("please write the interview questions");
    const path = `/api/service/unnamed/${m.id}`;
    assert.equal((await s.one.call("PATCH", path, { sendTo: "writer" })).status, 409, "it's with no agent yet");
    await s.one.call("PATCH", path, { answer: { kind: "one", agent: "designer" } });
    assert.equal((await s.two.call("PATCH", path, { sendTo: "writer" })).status, 409, "only the agent that has it sends it on");
    assert.equal((await s.one.call("PATCH", path, { sendTo: "designer" })).status, 409);
    assert.equal((await s.one.call("PATCH", path, { sendTo: "nobody-here" })).status, 409);
    assert.deepEqual((await s.one.call("PATCH", path, { sendTo: "@writer" })).json, { ok: true, agent: "writer" });
    assert.equal((await s.one.call("PATCH", path, { sendTo: "reviewer" })).status, 409, "a second press does nothing");
    assert.equal((await s.one.call("PATCH", path, { neither: true })).status, 409);
    assert.deepEqual(s.got(m.id).map((x) => x[0]), ["designer", "writer"]);
    const texts = s.db.prepare("SELECT DISTINCT text, from_id FROM service_requests WHERE message_id = ?").all(m.id) as any[];
    assert.equal(texts.length, 1, "the same words from the same person");
    assert.equal((await s.two.call("PATCH", path, { sendTo: "reviewer" })).status, 200, "and on again");
    assert.deepEqual(s.got(m.id).at(-1), ["reviewer", "chosen"]);
  });
});

test("neither: for no agent, for good, and the next question says which messages were", async () => {
  await using(2, async (s) => {
    const m = await s.say("the launch page needs work");
    const path = `/api/service/unnamed/${m.id}`;
    await s.one.call("PATCH", path, { answer: { kind: "two", agents: ["designer", "writer"] } });
    assert.deepEqual((await s.one.call("PATCH", path, { neither: true })).json, { ok: true, agent: "" });
    assert.equal((await s.one.call("PATCH", path, { sendTo: "writer" })).status, 409);
    assert.deepEqual([s.row(m.id).answer, s.row(m.id).text], ["neither", ""]);
    await s.say("and the colors too");
    assert.deepEqual((await s.one.call("GET", "/api/service/unnamed")).json.questions[0].neither, [m.id]);
  });
});

test("not read in ten minutes: let go, and the chat is told once for each outage", async () => {
  await using(2, async (s, h) => {
    const lines = () => (s.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE chat_id = ? AND body = ?").get(s.chat.id, UNREAD_LINE) as any).n;
    const look = () => h.app.driven.which.look(now() + UNREAD_MS + 1);
    const a = await s.say("please plan a page");
    await s.one.call("PATCH", `/api/service/unnamed/${a.id}`, { state: "taken" });
    h.app.driven.which.look(now() + GONE_MS - 5000);
    assert.equal(lines(), 0);
    look();
    assert.equal(lines(), 1);
    assert.equal((await s.one.call("PATCH", `/api/service/unnamed/${a.id}`, { answer: { kind: "one", agent: "designer" } })).status, 409, "too late: they may have written it again");
    assert.deepEqual(s.got(a.id), []);
    await s.say("is anyone there?");
    look();
    assert.equal(lines(), 1, "the same outage");
    const c = await s.say("please write the interview questions");
    assert.equal((await s.one.call("PATCH", `/api/service/unnamed/${c.id}`, { answer: { kind: "one", agent: "writer" } })).status, 200);
    await s.say("and a title");
    look();
    assert.equal(lines(), 2, "a new outage");
  });
});

test("one person alone is answered when the service that reads stops halfway, and a stop needs no reading", async () => {
  await using(1, async (s, h) => {
    const m = await s.say("please write the interview questions");
    assert.equal((await s.one.call("PATCH", `/api/service/unnamed/${m.id}`, { state: "taken" })).status, 200);
    h.app.driven.which.look(now() + GONE_MS + 1);
    assert.deepEqual((await s.two.call("GET", "/api/service/unnamed")).json.questions.map((q: any) => q.messageId), [m.id], "the next one is asked");
    assert.equal((await s.one.call("PATCH", `/api/service/unnamed/${m.id}`, { answer: { kind: "one", agent: "designer" } })).status, 409, "the first one's answer comes too late");
    assert.equal((await s.two.call("PATCH", `/api/service/unnamed/${m.id}`, { answer: { kind: "one", agent: "writer" } })).status, 200);
    assert.deepEqual(s.got(m.id), [["writer", "chosen"]]);
    // nobody reads anything now: a stop reaches the agent with the work all the same
    const task = (await s.owner.post("/api/tasks", { chatId: s.chat.id, title: "Build it" })).json.task;
    await s.one.call("PATCH", `/api/service/tasks/${task.id}`, { status: "working", assignee: "designer" });
    assert.deepEqual(s.got((await s.say("stop")).id).map((x) => x[0]), ["designer"]);
    s.spoke(s.designer);
    assert.deepEqual(s.got((await s.say("leave it, I don't want this any more")).id), [["designer", "first"]]);
  });
});

test("a service that says it still reads a message keeps it, however long its model is busy", async () => {
  await using(2, async (s, h) => {
    const m = await s.say("please plan a page");
    const take = () => s.one.call("PATCH", `/api/service/unnamed/${m.id}`, { state: "taken" });
    await take();
    s.db.prepare("UPDATE unnamed_messages SET read_from = read_from - ?").run(GONE_MS - 1000);
    assert.equal((await take()).status, 200);
    h.app.driven.which.look(now() + 5000);
    assert.equal(s.row(m.id).state, "taken");
    assert.equal((await s.one.call("PATCH", `/api/service/unnamed/${m.id}`, { answer: { kind: "one", agent: "designer" } })).status, 200);
  });
});

test("a message that may be a stop is never let go without a word, the second one either", async () => {
  await using(2, async (s, h) => {
    const lines = () => (s.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE chat_id = ? AND body = ?").get(s.chat.id, UNREAD_LINE) as any).n;
    const which = h.app.driven.which;
    s.spoke(s.designer);
    const task = (await s.owner.post("/api/tasks", { chatId: s.chat.id, title: "Build it" })).json.task;
    await s.one.call("PATCH", `/api/service/tasks/${task.id}`, { status: "working", assignee: "designer" });
    // nobody picks it up: it stays with the first agent, and each has a line of its own
    const waiting = [await s.say("leave it"), await s.say("leave it")];
    which.look(now() + PICK_UP_MS + 1);
    assert.deepEqual(waiting.map((m) => s.row(m.id).state), ["asked", "asked"]);
    for (let i = 1; i < 4; i++) which.look(now() + i * (UNREAD_MS + PICK_UP_MS));
    assert.equal(lines(), 0);
    assert.equal(h.app.driven.noteWaiting(now() + 60 * 60_000), 2);
    for (const m of waiting) {
      const req = (s.db.prepare("SELECT id, state FROM service_requests WHERE message_id = ?").get(m.id) as any);
      assert.equal(req.state, "pending");
      assert.equal((await s.one.call("PATCH", `/api/service/requests/${req.id}`, { state: "taken" })).status, 200);
      assert.equal(s.row(m.id).state, "first", "back with the agent it may stop");
      await s.one.call("PATCH", `/api/service/requests/${req.id}`, { state: "done" });
    }
    // not that agent's, and nobody reads it for the others: a line for each
    for (const n of [1, 2]) {
      const m = await s.say("leave it");
      const req = (s.db.prepare("SELECT id FROM service_requests WHERE message_id = ?").get(m.id) as any).id;
      await s.one.call("PATCH", `/api/service/requests/${req}`, { state: "taken" });
      assert.equal((await s.one.call("PATCH", `/api/service/unnamed/${m.id}`, { answer: { kind: "not-mine" } })).status, 200);
      which.look(now() + UNREAD_MS + 1);
      assert.equal(lines(), n);
    }
  });
});

test("the first agent's service comes back while the others read: one side wins, and the message is never lost", async () => {
  await using(2, async (s, h) => {
    s.spoke(s.designer);
    const task = (await s.owner.post("/api/tasks", { chatId: s.chat.id, title: "Build it" })).json.task;
    await s.one.call("PATCH", `/api/service/tasks/${task.id}`, { status: "working", assignee: "designer" });
    const late = () => h.app.driven.which.look(now() + PICK_UP_MS + 1);
    const req = (mid: string) => (s.db.prepare("SELECT id, state FROM service_requests WHERE message_id = ? ORDER BY rowid LIMIT 1").get(mid) as any);
    const take = (mid: string) => s.one.call("PATCH", `/api/service/requests/${req(mid).id}`, { state: "taken" });
    const path = (mid: string) => `/api/service/unnamed/${mid}`;

    // it takes its request: the others' answer comes too late, and it may still say it isn't its own
    const a = await s.say("leave it, please");
    late();
    assert.equal(s.row(a.id).state, "asked");
    assert.equal((await take(a.id)).status, 200);
    assert.equal((await s.one.call("PATCH", path(a.id), { answer: { kind: "one", agent: "writer" } })).status, 409);
    assert.deepEqual(s.got(a.id), [["designer", "first"]]);
    assert.equal((await s.one.call("PATCH", path(a.id), { answer: { kind: "not-mine" } })).status, 200);
    assert.equal((await s.one.call("PATCH", `/api/service/requests/${req(a.id).id}`, { state: "done" })).status, 200);
    assert.notEqual(s.row(a.id).state, "first", "closing it after that takes nothing back");

    // another agent was named: its first request is closed
    const b = await s.say("please write the interview questions");
    late();
    const asked = s.row(b.id).service_id;
    const reader = (s.db.prepare("SELECT name FROM service_accounts WHERE id = ?").get(asked) as any).name === "example-service" ? s.one : s.two;
    assert.equal((await reader.call("PATCH", path(b.id), { answer: { kind: "one", agent: "writer" } })).status, 200);
    assert.equal(req(b.id).state, "declined");
    assert.equal((await take(b.id)).status, 409);

    // it goes on with that very agent: its request stays open
    const c = await s.say("and the title?");
    late();
    assert.equal((await s.one.call("PATCH", path(c.id), { answer: { kind: "goes-on", agent: "designer" } })).status, 200);
    assert.equal(req(c.id).state, "pending");
    assert.deepEqual(s.got(c.id), [["designer", "first"]], "it never let the message go, so it isn't given twice");
    assert.equal((await take(c.id)).status, 200);
  });
});

test("work that waits on a person counts as open, and the agent with the work gets the message when none spoke", async () => {
  await using(2, async (s) => {
    const task = (await s.owner.post("/api/tasks", { chatId: s.chat.id, title: "Build it" })).json.task;
    for (const status of ["checking", "needs_you"]) {
      assert.equal((await s.one.call("PATCH", `/api/service/tasks/${task.id}`, { status, assignee: "designer" })).status, 200);
      assert.deepEqual(s.got((await s.say("leave it, I don't want this any more")).id), [["designer", "first"]], status);
      assert.deepEqual(s.got((await s.say("stop")).id), [["designer", undefined]], `${status}: a bare stop`);
    }
    s.spoke(s.writer);
    assert.deepEqual(s.got((await s.say("leave it")).id), [["writer", "first"]], "the agent that spoke last, once there is one");
  });
});

test("a step that fails changes nothing: the message can still be answered", async () => {
  await using(2, async (s, h) => {
    const m = await s.say("please plan a page");
    const deliver = h.app.svc.deliver;
    h.app.svc.deliver = () => {
      throw new Error("no room");
    };
    const path = `/api/service/unnamed/${m.id}`;
    assert.equal((await s.one.call("PATCH", path, { answer: { kind: "one", agent: "designer" } })).status, 500);
    h.app.svc.deliver = deliver;
    assert.equal(s.row(m.id).state, "asked");
    assert.equal((await s.one.call("PATCH", path, { answer: { kind: "one", agent: "designer" } })).status, 200);
    assert.deepEqual(s.got(m.id), [["designer", "chosen"]]);
  });
});

test("an agent no service drives keeps its conversation; switched off, what was being read goes to the agent that spoke last", async () => {
  await using(2, async (s, h) => {
    const m = await s.say("please plan a page");
    s.spoke(s.writer);
    process.env[KEY] = "off";
    try {
      new WhichAgent(h.app, () => {}).start();
    } finally {
      process.env[KEY] = "on";
    }
    assert.deepEqual(s.got(m.id), [["writer", undefined]]);
    assert.deepEqual([s.row(m.id).state, s.row(m.id).answer], ["done", "off"]);
    const plain = await mockAgent(s.owner, "helper");
    h.app.svc.addMember(s.chat.id, "agent", plain.id);
    s.spoke(plain);
    const given: string[] = [];
    h.app.svc.deliver = (d) => (given.push(d.agentId), null);
    const t = await s.say("and the title?");
    assert.equal(s.row(t.id), undefined);
    assert.deepEqual(given, [plain.id]);
  });
});

test('a bare "stop" goes to each agent with open work when the one that spoke last has none', async () => {
  await using(2, async (s) => {
    const open = async (agent: string, svc = s.one) => {
      const task = (await s.owner.post("/api/tasks", { chatId: s.chat.id, title: "Build it" })).json.task;
      assert.equal((await svc.call("PATCH", `/api/service/tasks/${task.id}`, { status: "working", assignee: agent })).status, 200);
    };
    const to = async () => {
      const m = await s.say("stop");
      assert.equal(s.row(m.id), undefined, "nothing to read");
      return s.got(m.id).map((x) => x[0]).sort();
    };
    s.spoke(s.writer);
    await open("designer");
    assert.deepEqual(await to(), ["designer"]);
    await open("reviewer");
    assert.deepEqual(await to(), ["designer", "reviewer"]);
    await open("writer", s.two);
    assert.deepEqual(await to(), ["writer"], "the one that spoke last has work: it's meant");
  });
});

test("one person alone: a person's name in a message is only talked about, and an agent still hears it", async () => {
  await using(1, async (s) => {
    await s.owner.post("/api/users", { email: "person-b@example.com", name: "Person B", password: "example-password-1", role: "member" });
    const h = (s.db.prepare("SELECT handle FROM user_handles WHERE user_id = (SELECT id FROM users WHERE email = 'person-b@example.com')").get() as any)?.handle ?? "person-b";
    const m = await s.say(`@${h} likes it, make it blue`);
    assert.equal((await s.one.call("GET", "/api/service/unnamed")).json.questions[0].messageId, m.id);
    assert.equal((await s.one.call("PATCH", `/api/service/unnamed/${m.id}`, { answer: { kind: "nobody" } })).status, 409);
    const small = (await s.owner.post("/api/chats", { name: "Small", agents: [s.writer.id] })).json.chat;
    assert.deepEqual(s.got((await s.say(`@${h} likes it, make it blue`, s.owner, small.id)).id), [["writer", undefined]]);
  });
});

test("the services of the agents with open work hear of a message at once, without its words, and every one when it's settled", async () => {
  await using(2, async (s, h) => {
    const events: any[] = [];
    const ws = new WebSocket(h.url.replace("http", "ws") + "/ws/service", { headers: { authorization: `Bearer ${s.two.token}` } });
    ws.on("message", (d) => events.push(JSON.parse(String(d))));
    await waitFor(() => events.find((e) => e.type === "hello"), "the service's hello");
    const of = (type: string, mid: string) => events.filter((e) => e.type === type && e.messageId === mid);
    s.spoke(s.designer);
    const task = (await s.owner.post("/api/tasks", { chatId: s.chat.id, title: "Write it" })).json.task;
    await s.two.call("PATCH", `/api/service/tasks/${task.id}`, { status: "working", assignee: "writer" });
    const m = await s.say("leave it, I don't want this any more");
    assert.deepEqual(s.got(m.id), [["designer", "first"]]);
    await waitFor(() => of("service_unnamed_open", m.id).length, "the writer's service hears of it");
    assert.deepEqual(of("service_unnamed_open", m.id), [{ type: "service_unnamed_open", messageId: m.id, chatId: s.chat.id, agents: ["writer"] }]);
    assert.deepEqual((await s.two.call("GET", "/api/service/unnamed")).json.open, [{ messageId: m.id, chatId: s.chat.id }], "after a restart too");
    // closed by the agent that has it: settled at once
    const req = (s.db.prepare("SELECT id FROM service_requests WHERE message_id = ?").get(m.id) as any).id;
    await s.one.call("PATCH", `/api/service/requests/${req}`, { state: "taken" });
    assert.equal(of("service_unnamed_settled", m.id).length, 0);
    await s.one.call("PATCH", `/api/service/requests/${req}`, { state: "done" });
    await waitFor(() => of("service_unnamed_settled", m.id).length, "settled");
    // passed on and answered
    const w = await s.say("please write the interview questions");
    await s.one.call("PATCH", `/api/service/unnamed/${w.id}`, { answer: { kind: "not-mine" } });
    await s.one.call("PATCH", `/api/service/unnamed/${w.id}`, { answer: { kind: "nobody" } });
    await waitFor(() => of("service_unnamed_settled", w.id).length === 1, "settled once");
    assert.deepEqual((await s.two.call("GET", "/api/service/unnamed")).json.open, []);
    ws.close();
  });
});

test("switched off while the first agent still has its request: nobody gets a second one", async () => {
  await using(2, async (s, h) => {
    s.spoke(s.designer);
    const task = (await s.owner.post("/api/tasks", { chatId: s.chat.id, title: "Build it" })).json.task;
    await s.one.call("PATCH", `/api/service/tasks/${task.id}`, { status: "working", assignee: "designer" });
    const m = await s.say("leave it");
    h.app.driven.which.look(now() + PICK_UP_MS + 1);
    assert.equal(s.row(m.id).state, "asked");
    s.spoke(s.writer);
    process.env[KEY] = "off";
    try {
      new WhichAgent(h.app, () => {}).start();
    } finally {
      process.env[KEY] = "on";
    }
    assert.deepEqual(s.got(m.id).map((x) => x[0]), ["designer"]);
  });
});

test('an agent that said "not-mine" gets the message again when the reading says it goes on with it', async () => {
  await using(1, async (s) => {
    s.spoke(s.designer);
    const task = (await s.owner.post("/api/tasks", { chatId: s.chat.id, title: "Build it" })).json.task;
    await s.one.call("PATCH", `/api/service/tasks/${task.id}`, { status: "working", assignee: "designer" });
    const m = await s.say("many thanks");
    const req = (s.db.prepare("SELECT id FROM service_requests WHERE message_id = ?").get(m.id) as any).id;
    await s.one.call("PATCH", `/api/service/requests/${req}`, { state: "taken" });
    assert.equal((await s.one.call("PATCH", `/api/service/unnamed/${m.id}`, { answer: { kind: "not-mine" } })).status, 200);
    await s.one.call("PATCH", `/api/service/requests/${req}`, { state: "done" });
    assert.equal((await s.one.call("PATCH", `/api/service/unnamed/${m.id}`, { answer: { kind: "goes-on", agent: "designer" } })).status, 200);
    assert.deepEqual(s.got(m.id), [["designer", "goes-on"], ["designer", "goes-on"]], "one person alone is never left without an answer");
  });
});

// ---------------------------------------------------------------- services from before this
type Seeded = Awaited<ReturnType<typeof seed>>;
const works = async (s: Seeded, handle: "designer" | "writer") => {
  const task = (await s.owner.post("/api/tasks", { chatId: s.chat.id, title: "Build it" })).json.task;
  const by = handle === "designer" ? s.one : s.two;
  assert.equal((await by.call("PATCH", `/api/service/tasks/${task.id}`, { status: "working", assignee: handle })).status, 200);
  // before anything a test does next
  s.db.prepare("UPDATE tasks SET updated_at = updated_at - 60000 WHERE id = ?").run(task.id);
  return task;
};
const reqOf = (s: Seeded, mid: string) => (s.db.prepare("SELECT id FROM service_requests WHERE message_id = ? ORDER BY created_at DESC, rowid DESC").get(mid) as any).id;
const closes = async (s: Seeded, by: Seeded["one"], mid: string) => {
  for (const state of ["taken", "done"]) assert.equal((await by.call("PATCH", `/api/service/requests/${reqOf(s, mid)}`, { state })).status, 200);
};

test("no service here can read: each message goes to the agent that spoke last, a stop too, for one person and for two", async () => {
  for (const people of [1, 2])
    await using(people, async (s, h) => {
      s.spoke(s.writer);
      for (const body of ["please plan a page", "stop", "leave it, I don't want this any more"]) {
        const m = await s.say(body);
        assert.deepEqual(s.got(m.id), [["writer", undefined]], body);
        assert.equal(s.row(m.id), undefined);
      }
      // one says it reads: from now on it's asked
      await s.one.call("GET", "/api/service/unnamed");
      const m = await s.say("please plan a page");
      assert.deepEqual([s.row(m.id).state, s.row(m.id).service_id], ["asked", serviceIdOf(h, s.one.token)]);
    }, { one: false, two: false });
});

test("only one service reads: it alone is asked, and an agent of the other one gets its message as ever", async () => {
  for (const people of [1, 2])
    await using(people, async (s, h) => {
      const m = await s.say("please write the interview questions");
      assert.deepEqual((await s.one.call("GET", "/api/service/unnamed")).json.questions.map((q: any) => q.messageId), [m.id]);
      h.app.driven.which.look(now() + PICK_UP_MS + 1);
      assert.equal(s.row(m.id).service_id, serviceIdOf(h, s.one.token), "never the one that can't read");
      await s.one.call("PATCH", `/api/service/unnamed/${m.id}`, { answer: { kind: "one", agent: "writer" } });
      assert.deepEqual(s.got(m.id).map((x) => x[0]), ["writer"]);
      await closes(s, s.two, m.id);

      // a stop: to the agent with the work, whichever it is
      await works(s, "writer");
      assert.deepEqual(s.got((await s.say("stop")).id).map((x) => x[0]), ["writer"]);
    }, { two: false });
});

test("an agent whose service can't say it isn't its own: closed with nothing done, the message is read for the others; anything it did keeps it", async () => {
  const did: [string, (s: Seeded, h: Harness, task: any) => unknown][] = [
    ["nothing", () => {}],
    ["a message", (s) => s.spoke(s.writer)],
    ["a card changed", (s, _h, task) => s.two.call("PATCH", `/api/service/tasks/${task.id}`, { status: "needs_you" })],
    ["a comment on a card", (s, _h, task) => s.two.call("POST", `/api/service/tasks/${task.id}/comments`, { body: "Should I stop?" })],
  ];
  for (const [what, act] of did)
    await using(2, async (s, h) => {
      s.spoke(s.writer);
      const task = await works(s, "writer");
      const m = await s.say("please plan a page");
      s.db.prepare("UPDATE messages SET ts = ts - 1000 WHERE id != ?").run(m.id);
      assert.deepEqual(s.got(m.id).map((x) => x[0]), ["writer"], "at once: it may be a stop");
      await s.two.call("PATCH", `/api/service/requests/${reqOf(s, m.id)}`, { state: "taken" });
      await act(s, h, task);
      await s.two.call("PATCH", `/api/service/requests/${reqOf(s, m.id)}`, { state: "done" });
      assert.equal(s.row(m.id).state, "first", `${what}: not settled yet`);
      h.app.driven.which.look(now() + PICK_UP_MS + 1);
      if (what === "nothing") {
        assert.equal(s.row(m.id).state, "asked");
        await s.one.call("PATCH", `/api/service/unnamed/${m.id}`, { answer: { kind: "one", agent: "designer" } });
        assert.deepEqual(s.got(m.id).map((x) => x[0]), ["writer", "designer"]);
      } else assert.deepEqual([s.row(m.id).state, s.row(m.id).answer], ["done", "first"], what);
    }, { two: false });
});

test("a service undone to one from before this while a message waits with it: the next one is asked; with none left, the agent that spoke last answers", async () => {
  await using(2, async (s, h) => {
    const which = h.app.driven.which;
    const m = await s.say("please plan a page");
    assert.equal((await s.one.call("PATCH", `/api/service/unnamed/${m.id}`, { state: "taken" })).status, 200);
    await s.online.one.leave();
    await connect(h, s.one, false);
    which.look(now() + SAY_MS - 5000);
    assert.equal(s.row(m.id).service_id, serviceIdOf(h, s.one.token), "it has a moment to say so");
    which.look(now() + SAY_MS + 1000);
    assert.equal(s.row(m.id).service_id, serviceIdOf(h, s.two.token));
    // a stop needs no reader
    await works(s, "designer");
    assert.deepEqual(s.got((await s.say("stop")).id).map((x) => x[0]), ["designer"]);

    s.spoke(s.writer);
    await s.online.two.leave();
    await connect(h, s.two, false);
    which.look(now() + SAY_MS + 1000);
    assert.deepEqual(s.got(m.id).map((x) => x[0]), ["writer"]);
    assert.deepEqual([s.row(m.id).state, s.row(m.id).text], ["done", ""]);
  });
});

test("a service that is away for ten minutes counts no more, and what waits for it goes to the agent that spoke last", async () => {
  await using(1, async (s, h) => {
    s.spoke(s.writer);
    const m = await s.say("please plan a page");
    await s.online.one.leave();
    h.app.driven.which.look(now() + AWAY_MS - 5000);
    assert.deepEqual(s.got(m.id), []);
    h.app.driven.which.look(now() + AWAY_MS + 1000);
    assert.deepEqual(s.got(m.id).map((x) => x[0]), ["writer"]);
  }, { two: false });
});

test("a service that connects twice for a moment: the old connection's end takes nothing away", async () => {
  await using(2, async (s, h) => {
    await connect(h, s.one);
    await s.online.one.leave();
    const m = await s.say("please plan a page");
    assert.equal(s.row(m.id).service_id, serviceIdOf(h, s.one.token));
    assert.equal((h.app.driven.which as any).mayRead(serviceIdOf(h, s.one.token), now() + AWAY_MS + 1000), true, "the new one is still there");
  }, { two: false });
});

test("after a start, what waits already waits for a service to say it reads", async () => {
  await using(2, async (s, h) => {
    s.spoke(s.writer);
    const m = await s.say("please plan a page");
    const again = new WhichAgent(h.app, () => {});
    again.look(now() + SAY_MS - 5000);
    assert.equal(s.row(m.id).state, "asked");
    again.look(now() + SAY_MS + 1000);
    assert.deepEqual(s.got(m.id).map((x) => x[0]), ["writer"], "none did");
  });
});

test("two agents fit: the one whose service can ask which comes first; with none, the one named first gets the message", async () => {
  await using(2, async (s, h) => {
    const m = await s.say("someone has to look at this");
    await s.one.call("PATCH", `/api/service/unnamed/${m.id}`, { answer: { kind: "two", agents: ["writer", "designer"] } });
    assert.deepEqual(s.got(m.id), [["designer", "which"]]);
    // the reader's own agents aren't among the two
    const other = await mockAgent(s.owner, "helper");
    serviceCommand(s.db, "service-create", ["third-service"]);
    serviceCommand(s.db, "service-drive", ["third-service", "helper"]);
    h.app.svc.addMember(s.chat.id, "agent", other.id);
    const n = await s.say("someone has to look at that");
    await s.one.call("PATCH", `/api/service/unnamed/${n.id}`, { answer: { kind: "two", agents: ["writer", "helper"] } });
    assert.deepEqual(s.got(n.id).at(-1), ["writer", "chosen"]);
  }, { two: false });
});

test("no service that reads is there any more and no agent spoke yet: the chat gets the line, never silence", async () => {
  await using(1, async (s, h) => {
    const m = await s.say("please plan a page");
    await s.online.one.leave();
    h.app.driven.which.look(now() + AWAY_MS + 1000);
    assert.deepEqual([s.got(m.id), s.row(m.id).answer], [[], "unread"]);
    assert.equal((s.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE chat_id = ? AND body = ?").get(s.chat.id, UNREAD_LINE) as any).n, 1);
  }, { two: false });
});
