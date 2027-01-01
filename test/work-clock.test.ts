// SPDX-License-Identifier: AGPL-3.0-only
// The clock of an agent's work (server/src/workclock.ts), and where its work stands in the chat: it counts
// only while the agent works, survives a repeat and a restart, ends when nothing is heard from the agent's
// program, and never ends because a step takes long. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { startApp, setupOwner, mockAgent, Client, waitFor, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { PARK_MS, SILENT_MS, turned, upgradeClocks } from "../server/src/workclock.ts";
import { clockText, serverNow, setServerTime, withoutMinutes, workedFor } from "../web/src/workclock.ts";
import { inOrder, withMessage } from "../web/src/worklast.ts";
import { agentNow, changeNow, windsDown } from "../web/src/agentsnow.ts";
import { chatQuestionView, staysFor } from "../web/src/chatquestion.ts";
import { postOpenQuestions } from "../server/src/questionsinchat.ts";
import { GOES_ON, helperStateLabel, nextStep, setAgentVoice, statusView, stopPlace, STOPPING, stopping } from "../web/src/agentvoice.ts";
import { NOTE_AFTER_MS } from "../server/src/drivenagents.ts";
import { STOP_WORDS } from "../server/src/agentvoice.ts";
import { stopCommand } from "../server/src/agentstop.ts";

const MIN = 60_000;

async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const designer = await mockAgent(owner, "designer");
  const writer = await mockAgent(owner, "writer");
  const { db, svc } = h.app;
  const start = (name: string, agent: string) => {
    serviceCommand(db, "service-create", [name]);
    serviceCommand(db, "service-drive", [name, agent]);
    return serviceCommand(db, "service-token", [name]).stdout ?? "";
  };
  const token = start("example-design", "designer");
  const other = start("example-writing", "writer");
  const caller = (t: string) => async (method: string, path: string, body?: unknown) => {
    const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${t}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  const chat = (await owner.post("/api/chats", { name: "acme page", agents: [designer.id, writer.id] })).json.chat.id as string;
  const me = (await owner.get("/api/me")).json.user.id as string;
  const task = (title = "Design pages", who = designer.id) => svc.createTask({ chatId: chat, title, assigneeType: "agent", assigneeId: who, createdBy: who }).id as string;
  return { owner, me, designer, writer, chat, task, service: caller(token), writing: caller(other), token, clocks: h.app.driven.clocks };
}
const shown = async (c: Client, chat: string) => (await c.get(`/api/chats/${chat}/messages`)).json.messages as any[];

test("a clock turns on once, and off with the time it had", () => {
  const on = turned(undefined, true, 1000);
  assert.deepEqual(on, { worked: 0, since: 1000 });
  assert.equal(turned(on, true, 5000), on, "the same again changes nothing");
  assert.deepEqual(turned(on, false, 4000), { worked: 3000, since: null });
  assert.deepEqual(turned({ worked: 3000, since: null }, true, 9000), { worked: 3000, since: 9000 });
});

test("a task's clock: working runs, waiting pauses, done ends it, and a repeat never starts it anew", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const { db, svc } = h.app;
    const t = s.task();
    const set = (status: string) => s.service("PATCH", `/api/service/tasks/${t}`, { status });
    const back = (ms: number) => db.prepare("UPDATE work_clock SET since = since - ? WHERE task_id = ?").run(ms, t);
    assert.equal(svc.task(t).work, undefined, "nothing before it begins");
    await set("working");
    back(5 * MIN);
    const since = svc.task(t).work.since;
    await set("working");
    await s.service("PATCH", `/api/service/tasks/${t}`, { progress: "Page 2" });
    assert.equal(svc.task(t).work.since, since);
    for (const pause of ["needs_you", "todo"]) {
      await set(pause);
      assert.equal(svc.task(t).work.since, null, pause);
      assert.equal(svc.task(t).work.silent, undefined);
      await set("working");
    }
    back(MIN);
    await set("done");
    const total = svc.task(t).work;
    assert.equal(Math.round(total.worked / MIN), 6);
    assert.equal(total.since, null);
    await set("working");
    assert.equal(svc.task(t).work.worked, 0, "worked on again after it was done: a new time");
    // a person's own task has none
    const mine = svc.createTask({ chatId: s.chat, title: "Mine", assigneeType: "user", assigneeId: s.me, createdBy: s.me }).id;
    svc.updateTask(mine, { status: "working" });
    assert.equal(svc.task(mine).work, undefined);
  } finally {
    await h.close();
  }
});

test("a step that several cards work on shows the time of all of them, also once its work starts again and a card that was done is done again at once", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const { svc, db } = h.app;
    const [a, b] = [s.task(), s.task()];
    const set = (t: string, status: string) => s.service("PATCH", `/api/service/tasks/${t}`, { status });
    const row = (state: string, taskId: string) => s.service("PATCH", `/api/service/status/${id}`, { helpers: [{ id: "flows", name: "Map user flows", line: "", state, taskId }] });
    const back = (t: string, min: number) => db.prepare("UPDATE work_clock SET since = since - ? WHERE task_id = ?").run(min * MIN, t);
    const shown = () => Math.round(svc.message(id)!.meta.helpers[0].clock.worked / MIN);
    await set(a, "working");
    const id = (await s.service("POST", `/api/service/chats/${s.chat}/status`, { agent: "designer", line: "I'm designing it.", helpers: [{ id: "flows", name: "Map user flows", line: "", state: "running", taskId: a }] })).json.messageId;
    back(a, 2);
    await set(a, "done");
    await set(b, "working");
    await row("running", b);
    assert.equal(shown(), 2, "the second card goes on from the first one's time");
    back(b, 4);
    await set(b, "done");
    await row("done", b);
    assert.equal(shown(), 6);
    // the work starts again after an answer: what is there already is only passed through
    for (const t of [a, b]) {
      await set(t, "working");
      await row("running", t);
      await set(t, "done");
    }
    await row("done", b);
    assert.equal(shown(), 6, "nothing of it is lost");
    assert.equal(Math.round(svc.task(b).work.worked / MIN), 0, "the card itself counts its new time");
    // other work on the same card, later and in a bubble of its own, counts its own time only
    await set(a, "working");
    await set(a, "done");
    await set(a, "working");
    const other = (await s.service("POST", `/api/service/chats/${s.chat}/status`, { agent: "designer", line: "I'm changing it.", helpers: [{ id: "change", name: "Change it", line: "", state: "running", taskId: a }] })).json.messageId;
    back(a, 1);
    await set(a, "done");
    assert.equal(Math.round(svc.message(other)!.meta.helpers[0].clock.worked / MIN), 1);
    // and it stands once the whole work is over, whatever becomes of its cards
    await s.service("PATCH", `/api/service/status/${id}`, { done: true });
    await set(b, "working");
    assert.equal(shown(), 6);
    const sent = (await s.service("GET", `/api/service/status/${id}`)).json.helpers[0];
    assert.deepEqual(Object.keys(sent).sort(), ["id", "line", "name", "state", "taskId"], "the service reads back what it sent");
  } finally {
    await h.close();
  }
});

test("a server from before keeps its cards' times, and its steps count on from there", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const { svc, db } = h.app;
    const t = s.task();
    // the table and its rule as they were
    db.exec(`DROP TRIGGER work_clock_runs; ALTER TABLE work_clock DROP COLUMN earlier;
      CREATE TRIGGER work_clock_runs AFTER UPDATE OF status ON tasks WHEN NEW.status = 'working' AND NEW.assignee_type = 'agent' BEGIN
        INSERT OR IGNORE INTO work_clock(task_id) VALUES (NEW.id);
        UPDATE work_clock SET worked = 0 WHERE task_id = NEW.id AND OLD.status IN ('done', 'cancelled');
        UPDATE work_clock SET since = 1 WHERE task_id = NEW.id AND since IS NULL AND held IS NULL;
      END;`);
    db.prepare("INSERT INTO work_clock(task_id, worked) VALUES (?, ?)").run(t, 3 * MIN);
    upgradeClocks(db);
    upgradeClocks(db);
    assert.equal(svc.task(t).work.worked, 3 * MIN);
    for (const status of ["done", "working"]) await s.service("PATCH", `/api/service/tasks/${t}`, { status });
    assert.equal(svc.task(t).work.worked, 0);
    assert.equal((db.prepare("SELECT earlier FROM work_clock WHERE task_id = ?").get(t) as any).earlier, 3 * MIN);
  } finally {
    await h.close();
  }
});

test("a long step is never silent; a lost sign isn't either; a program that's gone is, and comes back to the same bubble within 10 minutes, or to a new one", async () => {
  for (const away of [1, 9, 11, 0]) {
    const h = await startApp();
    try {
      const s = await seed(h);
      const { svc, db } = h.app;
      const t = s.task();
      await s.service("PATCH", `/api/service/tasks/${t}`, { status: "working" });
      const id = (await s.service("POST", `/api/service/chats/${s.chat}/status`, { agent: "designer", line: "I'm designing the pages.", helpers: [{ id: "pages", name: "Design pages", line: "", state: "running", taskId: t }] })).json.messageId;
      const service = (db.prepare("SELECT service_id FROM service_agents WHERE agent_id = ?").get(s.designer.id) as any).service_id;
      let at = Date.now();
      s.clocks.alive(service, [t, id], at);
      // 20 minutes with signs and no other news
      for (let k = 0; k < 60; k++) s.clocks.alive(service, [t, id], (at += 20_000));
      assert.ok(svc.task(t).work.since, "20 minutes in one step");
      assert.ok(svc.message(id)!.meta.clock.since);
      // two signs lost
      s.clocks.look(at + 50_000);
      s.clocks.alive(service, [t, id], (at += 59_000));
      assert.ok(svc.task(t).work.since);
      // gone
      const last = at;
      s.clocks.look(last + SILENT_MS + 1000);
      const quiet = svc.task(t).work;
      assert.equal(quiet.since, null);
      assert.equal(quiet.silent, last, "it stands at the last sign");
      assert.equal(svc.message(id)!.meta.clock.silent, last);
      assert.equal(svc.message(id)!.meta.parked, undefined);
      const hello = svc.insertMessage({ chatId: s.chat, authorType: "user", authorId: s.me, kind: "text", body: "Are you there?", meta: {} });
      if (away) s.clocks.look(last + Math.min(away, 10) * MIN);
      if (!away || away > 10) s.clocks.look(last + PARK_MS + 1);
      const m = svc.message(id)!;
      assert.equal(!!m.meta.parked, !away || away > 10);
      if (m.meta.parked) assert.ok(m.ts > hello.ts, "it stands where the chat ended when it stopped");
      if (!away) continue;
      s.clocks.alive(service, [t, id], last + away * MIN + 2000);
      const again = svc.message(id)!;
      assert.ok(again.meta.clock.since, `on again after ${away} minutes`);
      assert.equal(again.meta.clock.silent, undefined);
      assert.equal(again.meta.parked, undefined);
      assert.ok(svc.task(t).work.worked >= quiet.worked, "with the time counted so far");
      const works = svc.messages(s.chat).filter((x: any) => x.kind === "status");
      assert.equal(works.length, away > 10 ? 2 : 1, `${away} minutes`);
      if (away > 10) {
        assert.equal(works[0].ts, m.ts, "the old one kept its place");
        assert.equal(works[0].meta.done, true);
        assert.equal(works[1].id, id, "and the work goes on at the end");
        assert.equal((await s.service("PATCH", `/api/service/status/${id}`, { done: true })).status, 200, "under the id its service knows");
      }
    } finally {
      await h.close();
    }
  }
});

test("a step missing from the signs waits for its turn, and is silent only with its service; an older service is heard by its socket; a restart of the server silences nobody", async () => {
  const h = await startApp();
  let ws: WebSocket | undefined;
  try {
    const s = await seed(h);
    const { svc } = h.app;
    const [lost, kept, theirs] = [s.task("Lost"), s.task("Kept"), s.task("Theirs", s.writer.id)];
    for (const t of [lost, kept]) await s.service("PATCH", `/api/service/tasks/${t}`, { status: "working" });
    await s.writing("PATCH", `/api/service/tasks/${theirs}`, { status: "working" });
    // no sign and no socket since the start: a minute's time first
    s.clocks.look(Date.now() + SILENT_MS / 2);
    for (const t of [lost, kept, theirs]) assert.ok(svc.task(t).work.since);
    ws = new WebSocket(h.url.replace("http", "ws") + "/ws/service", { headers: { authorization: `Bearer ${s.token}` } });
    await new Promise((r, j) => (ws!.on("open", r), ws!.on("error", j)));
    s.clocks.look(Date.now() + 5 * MIN);
    assert.ok(svc.task(lost).work.since, "its socket is open");
    assert.ok(svc.task(theirs).work.silent, "nobody is there for this one");
    // the service signs, for one of its two tasks, and for one that isn't its own
    assert.deepEqual(await s.service("POST", "/api/service/alive", { tasks: [kept, theirs], statuses: [] }), { status: 200, json: { ok: true } });
    s.clocks.look(Date.now() + SILENT_MS - 5000);
    assert.ok(svc.task(lost).work.since);
    const service = (h.app.db.prepare("SELECT service_id FROM service_agents WHERE agent_id = ?").get(s.designer.id) as any).service_id;
    s.clocks.alive(service, [kept], Date.now() + SILENT_MS + 5000);
    const waits = svc.task(lost).work;
    assert.deepEqual([waits.since, waits.silent, waits.turn], [null, undefined, true], "its service is there and works on the other one");
    assert.ok(svc.task(kept).work.since, "the other one goes on");
    assert.ok(svc.task(theirs).work.silent);
    // the message that shows both goes on, and isn't put away as stopped after ten minutes; one that shows only this one neither
    const say = async (...ids: string[]) => (await s.service("POST", `/api/service/chats/${s.chat}/status`, { agent: "designer", line: "I'm designing it.", helpers: ids.map((x) => ({ id: x, name: x === kept ? "Kept" : "Lost", line: "", state: "running", taskId: x })) })).json.messageId as string;
    const [both, one] = [await say(kept, lost), await say(lost)];
    const at = Date.now() + SILENT_MS + 5000;
    for (let m = 1; m <= 12; m++) s.clocks.alive(service, [kept], at + m * MIN - 30_000), s.clocks.alive(service, [kept], at + m * MIN);
    assert.ok(svc.message(both)!.meta.clock.since);
    assert.deepEqual([svc.message(one)!.meta.clock.since, svc.message(one)!.meta.clock.silent, svc.message(one)!.meta.parked], [null, undefined, undefined]);
    assert.equal(svc.message(one)!.meta.helpers[0].clock.turn, true);
    // named again, it goes on; its service falls silent, and so does everything of it
    s.clocks.alive(service, [], at + 14 * MIN);
    assert.equal(svc.task(kept).work.turn, true);
    s.clocks.alive(service, [lost], at + 14 * MIN + 1000);
    assert.deepEqual([svc.task(lost).work.since, svc.task(lost).work.turn], [at + 14 * MIN + 1000, undefined]);
    s.clocks.look(at + 16 * MIN);
    assert.equal(svc.task(lost).work.silent, at + 14 * MIN + 1000);
    assert.equal(svc.task(kept).work.silent, at + 14 * MIN + 1000);
    s.clocks.alive(service, [kept], at + 17 * MIN);
    assert.ok(svc.task(kept).work.since && svc.task(lost).work.turn, "it's back");
    for (const bad of [null, { tasks: "x" }, { statuses: [1] }]) assert.equal((await s.service("POST", "/api/service/alive", bad)).status, 400);
    // out of the chat: not heard
    svc.removeMember(s.chat, "agent", s.designer.id);
    s.clocks.look();
    assert.ok(svc.task(kept).work.silent);
  } finally {
    ws?.terminate();
    await h.close();
  }
});

test("a message's own clock: rows without a card, waiting for a person, and the end, which keeps its place for everybody", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const { svc } = h.app;
    const post = async (body: object) => (await s.service("POST", `/api/service/chats/${s.chat}/status`, { agent: "designer", ...body })).json.messageId as string;
    const say = (body: string) => svc.insertMessage({ chatId: s.chat, authorType: "user", authorId: s.me, kind: "text", body, meta: {} });
    const id = await post({ line: "I'm reading the files.", helpers: [{ id: "a", name: "First", line: "", state: "running" }, { id: "b", name: "Second", line: "", state: "waiting" }] });
    const clock = () => svc.message(id)!.meta;
    assert.ok(clock().clock.since && clock().helpers[0].clock.since);
    assert.equal(clock().helpers[1].clock, undefined);
    const since = clock().helpers[0].clock.since;
    await s.service("PATCH", `/api/service/status/${id}`, { line: "Still reading.", helpers: [{ id: "a", name: "First", line: "Page 3", state: "running" }] });
    assert.equal(clock().helpers[0].clock.since, since, "a new line doesn't start it anew");
    await s.service("PATCH", `/api/service/status/${id}`, { waiting: true });
    assert.equal(clock().clock.since, null);
    assert.equal((await s.service("PATCH", `/api/service/status/${id}`, { waiting: "yes" })).status, 400);
    await s.service("PATCH", `/api/service/status/${id}`, { waiting: false });
    assert.ok(clock().clock.since);
    const during = say("One more thing");
    assert.ok(svc.message(id)!.ts < during.ts);
    // work older than the page of messages comes along
    assert.deepEqual((await s.owner.get(`/api/chats/${s.chat}/messages?limit=1`)).json.work.map((m: any) => m.id), [id]);
    await s.service("PATCH", `/api/service/status/${id}`, { helpers: [{ id: "a", name: "First", line: "", state: "done" }], done: true });
    const end = svc.message(id)!;
    assert.ok(end.ts > during.ts, "it stands where the chat ended");
    assert.ok(end.meta.startedAt < during.ts);
    assert.equal(end.meta.clock.since, null);
    assert.equal(end.meta.helpers[0].clock.since, null);
    say("Thanks");
    assert.deepEqual((await shown(s.owner, s.chat)).map((m) => m.body).slice(-3), ["One more thing", "Still reading.", "Thanks"]);
    // an answer in place of the line stands at the end too
    const answer = await post({ line: "I'm counting." });
    say("Hurry");
    await s.service("PATCH", `/api/service/status/${answer}`, { agent: "designer", text: "There are three." });
    assert.equal((await shown(s.owner, s.chat)).at(-1).body, "There are three.");
  } finally {
    await h.close();
  }
});

test("every end stops the clock: a message that's done though its card isn't, a card that's canceled, and one that's deleted", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const { svc } = h.app;
    const post = async (taskId: string) => (await s.service("POST", `/api/service/chats/${s.chat}/status`, { agent: "designer", line: "Working.", helpers: [{ id: "a", name: "A", line: "", state: "running", taskId }] })).json.messageId as string;
    const running = (id: string) => [svc.message(id)!.meta.clock.since, svc.message(id)!.meta.helpers[0].clock?.since].map((x) => !!x);
    const [a, b, c] = [s.task("A"), s.task("B"), s.task("C")];
    for (const t of [a, b, c]) svc.updateTask(t, { status: "working" });
    const [ma, mb, mc] = [await post(a), await post(b), await post(c)];
    for (const m of [ma, mb, mc]) assert.deepEqual(running(m), [true, true]);
    await s.service("PATCH", `/api/service/status/${ma}`, { done: true });
    assert.deepEqual(running(ma), [false, false]);
    svc.updateTask(b, { status: "cancelled" });
    assert.deepEqual(running(mb), [false, false]);
    svc.deleteTask(c);
    assert.deepEqual(running(mc), [false, false]);
  } finally {
    await h.close();
  }
});

test("one stop for the whole work: told to a service that takes it, else said to its agent in the person's name", async () => {
  const h = await startApp();
  let ws: WebSocket | undefined;
  try {
    const s = await seed(h);
    const { svc } = h.app;
    const got: any[] = [];
    ws = new WebSocket(h.url.replace("http", "ws") + "/ws/service", { headers: { authorization: `Bearer ${s.token}` } });
    ws.on("message", (d) => got.push(JSON.parse(String(d))));
    await new Promise((r, j) => (ws!.on("open", r), ws!.on("error", j)));
    const [a, b, c] = [s.task("A"), s.task("B"), s.task("C")];
    for (const t of [a, b]) svc.updateTask(t, { status: "working" });
    const rows = [
      { id: "a", name: "A", line: "", state: "running", taskId: a },
      { id: "b", name: "B", line: "", state: "running", taskId: b },
      { id: "c", name: "C", line: "", state: "waiting", taskId: c },
    ];
    const post = async (more: object) => (await s.service("POST", `/api/service/chats/${s.chat}/status`, { agent: "designer", line: "Working.", helpers: rows, ...more })).json.messageId as string;
    const whole = await post({ wholeStop: true });
    assert.equal((await s.owner.post(`/api/status/${whole}/stop`, {})).status, 200);
    assert.equal((await s.owner.post(`/api/status/${whole}/stop`, {})).status, 200, "a second press changes nothing");
    await waitFor(() => got.some((e) => e.type === "status_stop"), "the service hears of it");
    const stops = got.filter((e) => e.type === "status_stop");
    assert.equal(stops.length, 1);
    assert.equal(stops[0].messageId, whole);
    assert.equal(stops[0].byId, s.me);
    assert.equal((await s.service("GET", `/api/service/status/${whole}`)).json.stop.byId, s.me);
    assert.deepEqual([a, b, c].map((t) => svc.task(t).status), ["working", "working", "todo"], "nothing is canceled for it");
    const each = await post({});
    assert.equal((await s.owner.post(`/api/status/${each}/stop`, {})).status, 200);
    assert.deepEqual([a, b, c].map((t) => svc.task(t).status), ["working", "working", "todo"], "the agent does it");
    const said = () => svc.messages(s.chat).filter((m: any) => m.authorType === "user").map((m: any) => [m.authorId, m.body]);
    assert.deepEqual(said().at(-1), [s.me, 'Please stop "A" for now.'], "with two works here it names the one it is for");
    await waitFor(() => got.some((e) => JSON.stringify(e).includes("for now.")), "its service hears the message as a typed one");
    const count = said().length;
    await s.owner.post(`/api/status/${each}/stop`, {});
    assert.equal(said().length, count, "a second press says nothing new");
    const place = () => stopPlace(svc.message(each)!.meta);
    assert.equal(place(), "sent", "nothing says that it stopped before the agent does");
    // the agent can't read messages now: the button is back, and says it again
    await s.service("POST", `/api/service/chats/${s.chat}/agent-messages`, { agent: "designer", text: "I can't read messages right now." });
    assert.equal(place(), "button");
    assert.equal((await s.owner.post(`/api/status/${each}/stop`, { end: true })).status, 409, "stop alone would end the other work too");
    await s.owner.post(`/api/status/${each}/stop`, {});
    assert.equal(said().length, count + 1);
    // it paused, and asks on a card of its own whether to go on: the work stands still, whatever its steps say
    const card = s.task("Go on with it?");
    const q = (await s.service("POST", `/api/service/tasks/${card}/comments`, { body: "Go on with it?", title: "Go on with it?", choices: [{ value: "on", label: "Go on" }, { value: "end", label: "End it" }] })).json.comment.id;
    await s.service("POST", `/api/service/chats/${s.chat}/agent-messages`, { agent: "designer", text: "I paused it. Shall I go on?", question: { taskId: card, commentId: q } });
    const runs = () => [svc.message(each)!.meta.clock.since, svc.task(a).work!.since, svc.task(b).work!.since].map((x) => !!x);
    assert.deepEqual(runs(), [false, false, false]);
    await s.service("PATCH", `/api/service/status/${each}`, { line: "Still writing." });
    assert.deepEqual(runs(), [false, false, false]);
    assert.equal(place(), "menu");
    h.app.driven.clocks.look(Date.now() + 60 * 60_000);
    assert.equal(svc.message(each)!.meta.clock.silent, undefined, "nobody calls it silent");
    await s.owner.post(`/api/tasks/${card}/comments/${q}/answer`, { choice: "on" });
    assert.deepEqual(runs(), [true, true, true], "it goes on, on the same message");
    assert.equal(place(), "button");
    await s.service("PATCH", `/api/service/status/${whole}`, { done: true });
    await s.owner.post(`/api/status/${each}/stop`, { end: true });
    assert.deepEqual(said().slice(-1), [[s.me, "stop"]]);
    // with more agents in the chat it goes to its own agent alone, with no @mention to read
    const other = (await s.owner.post("/api/agents", { name: "Reviewer", handle: "reviewer", engine: "mock", sandbox: "local" })).json.agent.id;
    svc.addMember(s.chat, "agent", other);
    const again = await post({});
    await s.owner.post(`/api/status/${again}/stop`, {});
    const sent = svc.messages(s.chat).at(-1) as any;
    assert.match(sent.body, /^Please stop "A"/);
    // the agent reads who is meant, also when it reads the request again: with more people here it may be for nobody
    const asked = (await s.service("GET", "/api/service/requests")).json.requests;
    assert.equal(asked.find((r: any) => r.messageId === sent.id)?.text, `@designer ${sent.body}`);
    const ended = asked.filter((r: any) => / stop$/.test(r.text)).map((r: any) => r.text);
    assert.deepEqual(ended, ["@designer stop"]);
    const one = asked.find((r: any) => r.messageId === sent.id);
    assert.equal((await s.service("GET", `/api/service/requests/${one.id}`)).json.request.text, one.text);
    assert.deepEqual(h.app.db.prepare("SELECT agent_id FROM service_requests WHERE message_id = ?").all(sent.id).map((r: any) => r.agent_id), [svc.message(again)!.authorId]);
    await s.service("PATCH", `/api/service/status/${again}`, { done: true });
    // work that is named is never "stop" alone, for that ends all of it
    for (const words of [STOP_WORDS.pauseOne("Example app"), STOP_WORDS.pauseOne("")]) assert.ok(words.split(" ").length > 3 && !/^\W*stop\W*$/i.test(words), words);
    // an agent without a way to stop shows none
    assert.equal(stopCommand(h.app.db, ["designer", "--off"]), "@designer shows no Stop now.");
    const none = await post({});
    assert.equal(stopPlace(svc.message(none)!.meta), null);
    assert.equal((await s.owner.post(`/api/status/${none}/stop`, {})).status, 409);
    assert.equal(stopPlace(svc.message(await post({ wholeStop: true }))!.meta), "button");
    stopCommand(h.app.db, ["designer", "--on"]);
    const outsider = await s.owner.post("/api/users", { email: "person-b@example.com", name: "Person B", password: "example-password-1", role: "member" });
    assert.equal(outsider.status, 200);
    const pb = new Client(h.url);
    await pb.post("/api/login", { email: "person-b@example.com", password: "example-password-1" });
    assert.equal((await pb.post(`/api/status/${whole}/stop`, {})).status, 404);
    assert.equal((await s.owner.post(`/api/status/${whole}/stop`, {})).status, 409);
  } finally {
    ws?.terminate();
    await h.close();
  }
});

test("a person's answer with a button is their own message, and no service reads it as one", async () => {
  const h = await startApp();
  let ws: WebSocket | undefined;
  try {
    const s = await seed(h);
    const { svc } = h.app;
    const got: any[] = [];
    ws = new WebSocket(h.url.replace("http", "ws") + "/ws/service", { headers: { authorization: `Bearer ${s.token}` } });
    ws.on("message", (d) => got.push(JSON.parse(String(d))));
    await new Promise((r, j) => (ws!.on("open", r), ws!.on("error", j)));
    const t = s.task("Wireframe the layouts");
    const ask = async (title: string, more: object = {}) => (await s.service("POST", `/api/service/tasks/${t}/comments`, { body: title, title, choices: [{ value: "yes", label: "Looks right" }, { value: "change", label: "Change it", note: true }], ...more })).json.comment.id as string;
    const carry = (commentId: string, text: string) => s.service("POST", `/api/service/chats/${s.chat}/agent-messages`, { agent: "designer", text, question: { taskId: t, commentId } });
    const answer = (q: string, body: object) => s.owner.post(`/api/tasks/${t}/comments/${q}/answer`, body);
    const mine = async () => (await shown(s.owner, s.chat)).filter((m) => m.authorType === "user");
    const q1 = await ask("Is the menu on the left right?");
    await carry(q1, "Is the menu on the left right?");
    assert.equal((await answer(q1, { choice: "yes" })).status, 201);
    const [one] = await mine();
    assert.equal(one.body, "Looks right");
    assert.equal(one.authorId, s.me);
    assert.deepEqual(one.meta.answers, { taskId: t, commentId: q1 });
    // with words, together or after
    const q2 = await ask("And the list?");
    await carry(q2, "And the list?");
    await answer(q2, { choice: "change", note: "Shorter rows" });
    assert.equal((await mine())[1].body, "Shorter rows", "their words alone, as if typed");
    const q3 = await ask("And the form?", { ownAnswer: true });
    await carry(q3, "And the form?");
    await answer(q3, { text: "One column, please" });
    assert.equal((await mine())[2].body, "One column, please");
    const q4 = await ask("And the colors?");
    await carry(q4, "And the colors?");
    await answer(q4, { choice: "change" });
    await s.owner.post(`/api/tasks/${t}/comments`, { body: "Calmer" });
    await s.owner.post(`/api/tasks/${t}/comments`, { body: "Only a comment" });
    assert.deepEqual((await mine()).slice(3).map((m) => m.body), ["Change it", "Calmer"]);
    // a question no message carries: no bubble without what it answers
    await answer(await ask("Only on the Board?"), { choice: "yes" });
    assert.equal((await mine()).length, 5);
    // a button under a message
    const page = (await s.service("POST", `/api/service/chats/${s.chat}/agent-messages`, { agent: "designer", text: "The page is ready.", buttons: [{ value: "undo", label: "Undo" }] })).json.messageId;
    assert.equal((await s.owner.post(`/api/messages/${page}/press`, { value: "undo" })).status, 200);
    assert.deepEqual((await mine()).at(-1).meta.answers, { messageId: page });
    await waitFor(() => got.some((e) => e.type === "button_pressed"), "the press");
    assert.ok(got.some((e) => e.type === "task_comment" && e.comment?.answerTo === q1), "the service has each answer at once");
    assert.ok(!got.some((e) => e.type === "message" && e.message.authorType === "user"), "and never as a message");
    assert.ok(!(await s.service("GET", `/api/service/chats/${s.chat}/messages`)).json.messages.some((m: any) => m.authorType === "user"));
    assert.equal((h.app.db.prepare("SELECT COUNT(*) AS n FROM service_requests").get() as any).n, 0, "it starts nothing");
    assert.ok(svc.task(t));
  } finally {
    ws?.terminate();
    await h.close();
  }
});

test("after a person's answer nothing says any more that it waits for one: its steps say so in gray, and its line goes until the agent's next", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const { svc } = h.app;
    const [t, later] = [s.task("Wireframe the layouts"), s.task("Design pages")];
    svc.updateTask(t, { status: "working" });
    const helpers = [{ id: "a", name: "Wireframe the layouts", line: "", state: "running", taskId: t }, { id: "b", name: "Design pages", line: "", state: "waiting", taskId: later }];
    const id = (await s.service("POST", `/api/service/chats/${s.chat}/status`, { agent: "designer", line: "I'm drawing the layout.", helpers })).json.messageId;
    const view = () => statusView(svc.message(id)!.meta);
    const states = () => view().rows.map(helperStateLabel);
    assert.deepEqual(states(), ["working", "next"]);
    const ask = async () => (await s.service("POST", `/api/service/tasks/${t}/comments`, { body: "Is it right?", title: "Is it right?", choices: [{ value: "yes", label: "Looks right" }, { value: "no", label: "No" }] })).json.comment.id;
    const [q1, q2] = [await ask(), await ask()];
    await s.service("PATCH", `/api/service/status/${id}`, { line: "I'm waiting for an answer on the card.", waiting: true });
    assert.deepEqual(states(), ["paused", "next"]);
    await s.owner.post(`/api/tasks/${t}/comments/${q1}/answer`, { choice: "yes" });
    assert.match(view().line, /waiting for an answer/, "another question is open");
    await s.owner.post(`/api/tasks/${t}/comments/${q2}/answer`, { choice: "yes" });
    assert.equal(view().line, GOES_ON);
    assert.ok(svc.message(id)!.meta.clock.since, "and its clock runs");
    assert.deepEqual(states(), ["working", "next"]);
    await s.service("PATCH", `/api/service/status/${id}`, { line: "I'm designing the pages." });
    assert.equal(view().line, "I'm designing the pages.");
  } finally {
    await h.close();
  }
});

test("where Stop is: a button while it runs, the menu while it waits, nothing once it ended", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const { svc } = h.app;
    setAgentVoice(true);
    const [a, b] = [s.task("Wireframe the layouts"), s.task("Design pages")];
    svc.updateTask(a, { status: "working" });
    const rows = (x: string, y: string) => [{ id: "a", name: "Wireframe the layouts", line: "", state: x, taskId: a }, { id: "b", name: "Design pages", line: "", state: y, taskId: b }];
    const post = async (more: object) => (await s.service("POST", `/api/service/chats/${s.chat}/status`, { agent: "designer", line: "Working.", helpers: rows("running", "waiting"), ...more })).json.messageId as string;
    const [whole, each] = [await post({ wholeStop: true }), await post({})];
    const place = (id: string) => stopPlace(svc.message(id)!.meta);
    assert.deepEqual([place(whole), place(each)], ["button", "button"]);
    // the question alone takes the button away, before the agent says that it waits
    const q = (await s.service("POST", `/api/service/tasks/${a}/comments`, { body: "Is it right?", title: "Is it right?", choices: [{ value: "approve", label: "Yes" }, { value: "no", label: "No" }] })).json.comment.id;
    assert.deepEqual([place(whole), place(each)], ["menu", "menu"]);
    // and the answer brings it back
    await s.owner.post(`/api/tasks/${a}/comments/${q}/answer`, { choice: "approve" });
    assert.deepEqual([place(whole), place(each)], ["button", "button"]);
    // while it waits, its menu's entry reaches the agent as the button does
    await s.service("PATCH", `/api/service/status/${whole}`, { waiting: true });
    assert.equal((await s.owner.post(`/api/status/${whole}/stop`, { end: true })).status, 200);
    assert.equal(svc.message(whole)!.meta.stop.end, true);
    assert.equal(place(whole), "asked");
    await s.service("PATCH", `/api/service/status/${whole}`, { done: true });
    assert.equal(place(whole), null);
  } finally {
    await h.close();
  }
});

test("a card stays while its change is made, and changes in place; asked twice it's one question; without a new one in its place it goes", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const { svc } = h.app;
    setAgentVoice(true);
    const t = s.task("Wireframe the layouts");
    svc.updateTask(t, { status: "working" });
    const choices = [{ value: "approve", label: "Go ahead" }, { value: "left", label: "On the left", menu: "Filters" }, { value: "top", label: "On top", menu: "Filters", now: true }];
    const ask = (title: string, more: object = {}) => s.service("POST", `/api/service/tasks/${t}/comments`, { body: title, title, choices, stays: true, ...more });
    assert.equal((await s.service("GET", "/api/service/features")).json.questionStays, true);
    for (const bad of [{ stays: "yes" }, { notice: "" }, { notice: "x".repeat(201) }]) assert.equal((await ask("Is it right?", bad)).status, 400);
    assert.equal((await ask("Is it right?", { replaces: "tcm_none" })).status, 409);
    const q1 = (await ask("Is this layout right?")).json.comment.id;
    const mid = (await s.service("POST", `/api/service/chats/${s.chat}/agent-messages`, { agent: "designer", text: "Is this layout right?", question: { taskId: t, commentId: q1 } })).json.messageId;
    const work = (await s.service("POST", `/api/service/chats/${s.chat}/status`, { agent: "designer", line: "I'm drawing.", helpers: [{ id: "a", name: "Wireframe the layouts", line: "", state: "running", taskId: t }], wholeStop: true })).json.messageId;
    const order = () => inOrder(svc.messages(s.chat) as any[], svc.tasks(s.chat)).list.map((m: any) => m.id);
    assert.deepEqual(order().slice(-2), [work, mid]);
    assert.equal((await s.owner.post(`/api/tasks/${t}/comments/${q1}/answer`, { choice: "left" })).status, 201);
    assert.ok(svc.message(mid)!.meta.changing > 0, "since the answer");
    const note = svc.insertMessage({ chatId: s.chat, authorType: "user", authorId: s.me, kind: "text", body: "Good.", meta: {} }).id;
    assert.deepEqual(order().slice(-2), [note, mid], "the card is last, a new message above it, and no work beside it");
    const list = async () => (await s.owner.get(`/api/tasks/${t}/comments`)).json.comments as any[];
    const ref = () => svc.message(mid)!.meta.question;
    assert.equal(staysFor((await list()).find((c) => c.id === q1), await list(), "working", true), true);
    // the change is made
    const next = await ask("Is this layout right now?", { replaces: q1, notice: "The filters are on the left now." });
    assert.equal(next.status, 201);
    const q2 = next.json.comment.id;
    assert.deepEqual([ref().commentId, svc.message(mid)!.meta.changing, svc.message(mid)!.body], [q2, undefined, "Is this layout right now?"]);
    assert.ok(svc.message(mid)!.ts > svc.message(note)!.ts, "the chat's newest, in the list of chats too");
    const again = await ask("Is this layout right now?", { replaces: q1 });
    assert.deepEqual([again.status, again.json.comment.id], [200, q2], "asked again after a restart");
    const view = chatQuestionView({ taskId: t, commentId: q1, title: "" }, await list(), "needs_you") as any;
    assert.equal(view.q.id, q2, "a page that still has the old one shows the new one");
    assert.equal(view.q.notice, "The filters are on the left now.");
    assert.equal(order().at(-1), mid);
    assert.equal((await s.owner.post(`/api/tasks/${t}/comments/${q1}/answer`, { choice: "approve" })).status, 409, "a press on the old card counts for nothing");
    // nobody answered it, and the change came as a message in the chat
    const q3 = (await ask("Is this one right?", { replaces: q2 })).json.comment.id;
    assert.equal(ref().commentId, q3);
    assert.ok((await list()).find((c) => c.id === q2).closed);
    assert.equal(svc.task(t).openQuestions, 1);
    postOpenQuestions(h.app, 0, Date.now());
    assert.equal(svc.messages(s.chat).filter((m: any) => m.meta.question).length, 1, "no message is added for it");
    // a yes closes the card; another question without its place lets it go
    await s.owner.post(`/api/tasks/${t}/comments/${q3}/answer`, { choice: "approve" });
    assert.equal(svc.message(mid)!.meta.changing, undefined);
    assert.equal(order().at(-1), work);
  } finally {
    await h.close();
  }
});

test("after words of the person's own the old card stays above, and the new one is last, with one open card at a time", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const { svc } = h.app;
    setAgentVoice(true);
    const t = s.task("Wireframe the layouts");
    svc.updateTask(t, { status: "working" });
    const choices = [{ value: "approve", label: "Accept layout" }, { value: "change", label: "Ask for a change", note: true }, { value: "left", label: "On the left" }];
    const ask = async (title: string, more: object = {}) => (await s.service("POST", `/api/service/tasks/${t}/comments`, { body: title, title, choices, stays: true, ...more })).json.comment.id as string;
    const cards = () => (svc.messages(s.chat) as any[]).filter((m) => m.meta.question).map((m) => m.meta.question.commentId);
    const list = async () => (await s.owner.get(`/api/tasks/${t}/comments`)).json.comments as any[];
    const q1 = await ask("Is this layout right?");
    const mid = (await s.service("POST", `/api/service/chats/${s.chat}/agent-messages`, { agent: "designer", text: "Is this layout right?", question: { taskId: t, commentId: q1 } })).json.messageId;
    // sent twice, as by a double click: said once, at once, before its agent does anything
    const twice = await Promise.all([1, 2].map(() => s.owner.post(`/api/tasks/${t}/comments/${q1}/answer`, { choice: "change", note: "Two pages are enough." })));
    assert.deepEqual(twice.map((r) => r.status).sort(), [201, 409]);
    const said = (svc.messages(s.chat) as any[]).filter((m) => m.authorType === "user");
    assert.deepEqual(said.map((m) => [m.body, m.meta.answers.commentId]), [["Two pages are enough.", q1]]);
    assert.equal(svc.message(mid)!.meta.changing, undefined, "no card is held for it");
    assert.equal(staysFor((await list()).find((c) => c.id === q1), await list(), "working", true), false);
    // the new one: a message of its own, below the person's words; the old one stands as it was
    const q2 = await ask("Is this layout right?", { replaces: q1, notice: "2 pages instead of 7" });
    assert.deepEqual(cards(), [q1, q2]);
    assert.equal(await ask("Is this layout right?", { replaces: q1 }), q2, "asked again after a restart");
    assert.deepEqual(cards(), [q1, q2]);
    assert.equal((svc.messages(s.chat) as any[]).at(-1).meta.question.commentId, q2);
    assert.equal((chatQuestionView({ taskId: t, commentId: q1, title: "" }, await list(), "needs_you", new Set(cards())) as any).q.id, q1);
    assert.equal(svc.task(t).openQuestions, 1);
    // said in the chat while the card was open: the same
    svc.insertMessage({ chatId: s.chat, authorType: "user", authorId: s.me, kind: "text", body: "One page, please.", meta: {} });
    const q3 = await ask("Is this layout right?", { replaces: q2 });
    assert.deepEqual(cards(), [q1, q2, q3]);
    assert.ok((await list()).find((c) => c.id === q2).closed);
    // a press changes the card in its place
    await s.owner.post(`/api/tasks/${t}/comments/${q3}/answer`, { choice: "left" });
    const q4 = await ask("Is this layout right?", { replaces: q3 });
    assert.deepEqual(cards(), [q1, q2, q4]);
  } finally {
    await h.close();
  }
});

test("the browser's clock: seconds, minutes and hours, by the server's time", () => {
  assert.deepEqual([0, 7_900, 75_000, 1_214_000, 3_760_000].map(clockText), ["0s", "7s", "1m 15s", "20m 14s", "1h 2m 40s"]);
  assert.equal(clockText(-5), "0s");
  setServerTime(1_000_000, 400_000);
  assert.equal(serverNow(400_500), 1_000_500);
  setServerTime(undefined);
  assert.equal(workedFor({ worked: 5000, since: 10_000 }, 12_000), 7000);
  assert.equal(workedFor({ worked: 5000, since: null }, 99_000), 5000);
  assert.equal(withoutMinutes("Writing the summary, 3 minutes so far"), "Writing the summary");
  for (const t of ["50s", "1m 15s", "1h 0m 5s"]) assert.equal(withoutMinutes(`Writing the summary, ${t} so far`), "Writing the summary");
  assert.equal(withoutMinutes("Page 2 of 3"), "Page 2 of 3");
});

test("the chat's order: running work last, two in the order they began, a waiting question after them, ended work in its place", () => {
  setAgentVoice(true);
  const text = (id: string, ts: number, meta: object = {}, who = "a1") => ({ id, ts, kind: "text" as const, authorType: "agent" as const, authorId: who, meta });
  const work = (id: string, ts: number, meta: object = {}, who = "a1") => ({ ...text(id, ts, { clock: { worked: 0, since: 1 }, ...meta }, who), kind: "status" as any });
  const card = (id: string, over: object = {}) => ({ id, status: "needs_you" as const, archivedAt: null, stopped: null, openQuestion: { id: "q1", roles: [] }, ...over });
  const ids = (l: any[], t: any[] = []) => inOrder(l, t).list.map((m) => m.id);
  const list = [work("w1", 1), text("m1", 2), work("w2", 3, {}, "a2"), text("m2", 4)];
  assert.deepEqual(ids(list), ["m1", "m2", "w1", "w2"]);
  assert.deepEqual(ids([...list, work("old", 5, { done: true }), work("gone", 6, { parked: true }), work("before", 7, { clock: undefined })]), ["m1", "m2", "old", "gone", "before", "w1", "w2"]);
  const asked = [...list, text("ask", 5, { question: { taskId: "t1", commentId: "q1", title: "" } }), text("m3", 6)];
  assert.deepEqual(ids(asked, [card("t1")]), ["m1", "m2", "m3", "w1", "w2", "ask"]);
  assert.deepEqual(ids(asked, [card("t1", { status: "working" })]), ["m1", "m2", "ask", "m3", "w1", "w2"], "answered: back in its place, and the work is last again");
  assert.deepEqual(withMessage([text("x", 1), text("y", 2)], text("x", 3)).map((m) => m.id), ["y", "x"]);
});

test("the line at the top says what the work bubble says", () => {
  setAgentVoice(true);
  const running = { worked: 0, since: 5 };
  const m = (meta: object) => ({ id: "w", ts: 1, kind: "status" as any, authorType: "agent" as const, authorId: "a1", meta });
  const row = { id: "r", name: "Map user flows", line: "", state: "running", clock: running };
  assert.deepEqual(agentNow("a1", [m({ line: "I'm on it.", helpers: [row], clock: { worked: 9, since: 1 } })], [], false), { kind: "working", on: "Map user flows", clock: running });
  assert.deepEqual(agentNow("a1", [], [], true), { kind: "working", on: "" });
  assert.equal(agentNow("a2", [m({ line: "x", clock: running })], [], false), undefined);
  const quiet = { worked: 9, since: null, silent: 7 };
  assert.deepEqual(agentNow("a1", [m({ line: "x", clock: quiet })], [], false), { kind: "silent", on: "", clock: quiet });
  assert.equal(agentNow("a1", [m({ line: "x", clock: { worked: 9, since: null } })], [], false), undefined, "it waits for a person");
  assert.equal(agentNow("a1", [], [{ id: "t", archivedAt: null, openQuestion: null, title: "Design pages", assigneeType: "agent", assigneeId: "a1", status: "working", work: running }], false)?.on, "Design pages");
});

test("between two steps the chat says what comes next, and a change has one time, from the answer on", () => {
  const still = { worked: 9, since: null };
  const rows = [{ id: "a", name: "Map user flows", line: "", state: "done" }, { id: "b", name: "Design pages", line: "", state: "waiting" }];
  const m = (meta: object) => ({ id: "w", ts: 1, kind: "status" as any, authorType: "agent" as const, authorId: "a1", meta: { line: "Mapping.", helpers: rows, clock: still, ...meta } });
  assert.deepEqual(agentNow("a1", [m({})], [], false), { kind: "next", on: "Next: Design pages", says: true });
  assert.equal(nextStep(m({}).meta, false), "Design pages");
  for (const more of [{ waiting: true }, { done: true }, { held: { taskId: "t" } }, { answered: true }, { helpers: [rows[0]] }, { helpers: [rows[1]] }, { clock: { worked: 1, since: 5 } }]) assert.equal(nextStep(m(more).meta, false), "", JSON.stringify(more));
  assert.equal(nextStep(m({}).meta, true), "", "its card waits for an answer");
  assert.deepEqual(changeNow(100, { title: "Wireframe the layouts", work: { worked: 80, since: 40 } }, m({ line: "Changing the layout." })), { kind: "working", on: "Changing the layout", says: true, clock: { worked: 0, since: 100 } });
  assert.equal(changeNow(100, { title: "Wireframe the layouts", work: { worked: 80, since: 40 } }, m({ line: "The layout is ready for you", waiting: true })).on, "Wireframe the layouts");
});

test("finished work goes on in its own message, last again, with its time, and what was asked of it before is over", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const { svc } = h.app;
    const page = s.task("Order list");
    const rows = (state: string) => [{ id: "pages", name: "Design pages", line: "", state }, { id: "list", name: "Order list", line: "", state, taskId: page, under: "pages" }];
    const id = (await s.service("POST", `/api/service/chats/${s.chat}/status`, { agent: "designer", line: "Designing.", helpers: rows("running"), wholeStop: true })).json.messageId as string;
    const patch = (b: object) => s.service("PATCH", `/api/service/status/${id}`, b);
    assert.deepEqual((await s.service("GET", `/api/service/status/${id}`)).json.helpers.map((x: any) => x.under), [undefined, "pages"]);
    for (const under of ["list", "gone", 3]) assert.equal((await patch({ helpers: [rows("running")[0], { ...rows("running")[1], under }] })).status, 400, String(under));
    await s.owner.post(`/api/status/${id}/stop`, {});
    await patch({ done: true, line: "The design is ready.", helpers: rows("done") });
    const ended = svc.message(id)!;
    await s.service("POST", `/api/service/chats/${s.chat}/agent-messages`, { agent: "designer", text: "The preview is ready." });
    assert.equal((await patch({ line: "Again." })).status, 409, "done stays done");
    const again = await patch({ again: true, line: "Changing the list.", helpers: rows("running") });
    assert.equal(again.status, 200, JSON.stringify(again.json));
    const m = svc.message(id)!;
    assert.deepEqual([m.meta.done, m.body, again.json.stop, m.meta.stop], [false, "Changing the list.", undefined, undefined]);
    assert.ok(m.meta.clock.since && m.meta.clock.worked >= ended.meta.clock.worked);
    assert.equal(m.meta.startedAt, ended.meta.startedAt);
    assert.equal(svc.messages(s.chat).at(-1)!.id, id, "last in the chat");
    assert.equal(stopPlace(m.meta), "button");
    assert.equal((await patch({ again: true })).status, 200, "sent twice, it changes nothing");
    assert.equal((await patch({ done: true })).status, 200);
  } finally {
    await h.close();
  }
});

test("a stopped bubble that is ended for good says so in one event, and never looks at work in between", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const { svc } = h.app;
    const rows = (state: string) => [{ id: "a", name: "Design pages", line: "", state }];
    const id = (await s.service("POST", `/api/service/chats/${s.chat}/status`, { agent: "designer", line: "Designing.", helpers: rows("running") })).json.messageId as string;
    const patch = (b: object) => s.service("PATCH", `/api/service/status/${id}`, b);
    await s.owner.post(`/api/status/${id}/stop`, {});
    await patch({ done: true, line: "Design stopped", helpers: rows("stopped") });
    assert.equal(svc.message(id)!.meta.stopped, true);
    await s.service("POST", `/api/service/chats/${s.chat}/agent-messages`, { agent: "designer", text: "Go on with it?" });
    const events: any[] = [];
    svc.bus.onEvent((e: any) => e.type === "message_updated" && e.message.id === id && events.push(e.message.meta));
    assert.equal((await patch({ again: true, done: true, line: "Design ended" })).status, 200);
    assert.ok(events.length && events.every((m) => m.done && !m.clock.since && m.line === "Design ended"), JSON.stringify(events));
    const m = svc.message(id)!;
    assert.deepEqual([m.body, m.meta.done, m.meta.stopped, svc.messages(s.chat).at(-1)!.id], ["Design ended", true, undefined, id]);
  } finally {
    await h.close();
  }
});

test("a press on Stop: no clock counts on, Stopped only once it has ended, and nothing says that the agent isn't there", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const { svc } = h.app;
    const t = s.task("A");
    svc.updateTask(t, { status: "working" });
    const rows = (state: string) => [{ id: "a", name: "A", line: "", state, taskId: t }, { id: "b", name: "B", line: "", state: "waiting" }];
    const post = async (helpers: object[]) => (await s.service("POST", `/api/service/chats/${s.chat}/status`, { agent: "designer", line: "Working.", helpers })).json.messageId as string;
    const id = await post(rows("running"));
    const meta = () => svc.message(id)!.meta;
    const agentId = svc.message(id)!.authorId;
    const top = (typing = true) => agentNow(agentId, svc.messages(s.chat) as any, [svc.task(t)] as any, typing);
    assert.equal(top()!.on, "A");
    await s.owner.post(`/api/status/${id}/stop`, {});
    assert.equal((svc.messages(s.chat) as any[]).filter((m) => m.authorType === "user").at(-1).body, "stop");
    assert.ok(stopping(meta()));
    assert.deepEqual([top()!.on, top()!.clock], [STOPPING, undefined]);
    // it works, so its service is there, however long the message waits
    const waits = Date.now() + NOTE_AFTER_MS + 1000;
    assert.equal(h.app.driven.noteWaiting(waits), 0);
    // its words aren't the end of its work
    await s.service("POST", `/api/service/chats/${s.chat}/agent-messages`, { agent: "designer", text: "I'm stopping it." });
    assert.ok(stopping(meta()));
    assert.equal(meta().stopped, undefined);
    await s.service("POST", `/api/service/chats/${s.chat}/typing`, { agent: "designer", on: true });
    const dots = async () => (await s.owner.get(`/api/chats/${s.chat}/typing`)).json.typing;
    assert.deepEqual(await dots(), [{ agentId }], "a page opened later sees them");
    svc.updateTask(t, { status: "cancelled" });
    await s.service("PATCH", `/api/service/status/${id}`, { done: true, helpers: rows("stopped") });
    assert.equal(meta().stopped, true);
    assert.equal(stopping(meta()), false);
    assert.deepEqual(await dots(), [], "a page loaded after the end shows nobody at work");
    assert.equal(top(false), undefined);
    // its service says that it works on: a page loaded now shows that, and not "Stopped" yet
    await s.service("POST", `/api/service/chats/${s.chat}/typing`, { agent: "designer", on: true });
    assert.equal((await dots()).length, 1);
    assert.equal(top()!.on, STOPPING);
    assert.ok(windsDown(agentId, svc.messages(s.chat) as any, true));
    await s.service("POST", `/api/service/chats/${s.chat}/typing`, { agent: "designer", on: false });
    assert.deepEqual([await dots(), top(false)], [[], undefined]);
    assert.equal(h.app.driven.noteWaiting(waits), 1, "now it does nothing, and the message still waits");
    // a stop that came too late: everything was done
    const late = await post([{ id: "a", name: "A", line: "", state: "running" }]);
    await s.owner.post(`/api/status/${late}/stop`, {});
    await s.service("PATCH", `/api/service/status/${late}`, { done: true, helpers: [{ id: "a", name: "A", line: "", state: "done" }] });
    assert.equal(svc.message(late)!.meta.stopped, undefined);
    // from the first second: work that has named no step yet
    assert.equal(stopPlace(svc.message(await post([]))!.meta), "button");
  } finally {
    await h.close();
  }
});

test("a stop of work that already waits reaches its agent, though the agent writes before it reads", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const { svc } = h.app;
    const rows = [{ id: "a", name: "A", line: "", state: "waiting" }];
    const id = (await s.service("POST", `/api/service/chats/${s.chat}/status`, { agent: "designer", line: "Waiting for you.", helpers: rows, waiting: true, wholeStop: true })).json.messageId as string;
    const url = `/api/service/status/${id}`;
    const patch = async (b: object) => (await s.service("PATCH", url, b)).json;
    await s.owner.post(`/api/status/${id}/stop`, {});
    await patch({ line: "Still waiting for you." });
    assert.deepEqual([svc.message(id)!.meta.stopped, stopping(svc.message(id)!.meta)], [true, false]);
    // an answer on its card lets the work go on: its agent still hears of the stop
    await patch({ waiting: false, helpers: [{ ...rows[0], state: "running" }] });
    const read = (await s.service("GET", url)).json;
    assert.ok(read.stop?.at, JSON.stringify(read));
    // once it has read it, the next work is stopped by a new press only
    assert.equal((await s.service("GET", url)).json.stop, undefined);
    await s.owner.post(`/api/status/${id}/stop`, {});
    assert.ok((await s.service("GET", url)).json.stop?.at);
    await patch({ waiting: true, helpers: rows });
    assert.equal((await s.service("GET", url)).json.stop, undefined);
  } finally {
    await h.close();
  }
});

test("Stopping stays until the service is free of the work; a service that is gone shows as that", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const { svc } = h.app;
    const post = async () => (await s.service("POST", `/api/service/chats/${s.chat}/status`, { agent: "designer", line: "Working.", helpers: [{ id: "a", name: "A", line: "", state: "running" }] })).json.messageId as string;
    const sid = (h.app.db.prepare("SELECT service_id AS x FROM agent_status LIMIT 1").get() as any)?.x ?? (await post(), (h.app.db.prepare("SELECT service_id AS x FROM agent_status LIMIT 1").get() as any).x);
    for (const m of svc.messages(s.chat) as any[]) if (m.kind === "status") await s.service("PATCH", `/api/service/status/${m.id}`, { done: true });
    const gone = s.clocks.socket(sid);
    const one = await post();
    await s.owner.post(`/api/status/${one}/stop`, {});
    const at = Date.now();
    s.clocks.alive(sid, [one], at);
    s.clocks.alive(sid, [one], at + 5 * MIN);
    assert.ok(stopping(svc.message(one)!.meta), "as long as its service works on it");
    s.clocks.alive(sid, [], at + 5 * MIN + SILENT_MS + 1000);
    assert.deepEqual([svc.message(one)!.meta.stopped, svc.message(one)!.meta.clock.silent, stopping(svc.message(one)!.meta)], [true, undefined, false]);
    await s.service("PATCH", `/api/service/status/${one}`, { done: true });
    const two = await post();
    await s.owner.post(`/api/status/${two}/stop`, {});
    gone();
    s.clocks.look(Date.now() + 10 * MIN);
    const meta = svc.message(two)!.meta;
    assert.deepEqual([!!meta.clock.silent, stopping(meta), meta.stopped], [true, false, undefined]);
  } finally {
    await h.close();
  }
});
