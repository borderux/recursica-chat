// SPDX-License-Identifier: AGPL-3.0-only
// A stopped task that needs an agent who isn't in its chat (server/src/missingagent.ts): the service
// names the agent by its key, the card says its name, and one button adds it and goes on. Try again
// isn't offered while it can only fail. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, Client, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { cantAdd, parseNeeded, summaryWith, type MissingAgent } from "../server/src/missingagent.ts";
import { addLabel, addsInChat, cantAdd as webCantAdd } from "../web/src/missingagent.ts";

const STOP = { summary: "{agent} isn't in this chat, so I can't ask for the review.", retry: "build landing-page", missing: { agent: "example-reviewer", job: "the reviewer" } };

async function person(h: Harness, owner: Client, name: string, email: string): Promise<{ c: Client; id: string }> {
  const r = await owner.post("/api/users", { email, name, password: "example-password-1", role: "member" });
  assert.equal(r.status, 200);
  const c = new Client(h.url);
  assert.equal((await c.post("/api/login", { email, password: "example-password-1" })).status, 200);
  return { c, id: r.json.user.id };
}

async function seed(h: Harness, o: { reviewer?: boolean } = {}) {
  const owner = await setupOwner(h);
  const a = await person(h, owner, "Person A", "person-a@example.com");
  const b = await person(h, owner, "Person B", "person-b@example.com");
  const outsider = await person(h, owner, "Person C", "person-c@example.com");
  const designer = await mockAgent(owner, "designer");
  const reviewer = o.reviewer === false ? undefined : await mockAgent(owner, "wren");
  const db = h.app.db;
  if (reviewer) db.prepare("INSERT INTO agent_keys(agent_id, key, set_at) VALUES(?,?,?)").run(reviewer.id, "example-reviewer", 1);
  serviceCommand(db, "service-create", ["example-service"]);
  serviceCommand(db, "service-drive", ["example-service", "designer"]);
  const token = serviceCommand(db, "service-token", ["example-service"]).stdout ?? "";
  const service = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  const chat = (await a.c.post("/api/chats", { name: "acme launch", users: [b.id], agents: [designer.id] })).json.chat;
  const task = h.app.svc.createTask({ chatId: chat.id, title: "Review the prototype", assigneeType: "agent", assigneeId: designer.id, createdBy: a.id });
  h.app.svc.updateTask(task.id, { status: "working" });
  const stop = (body: unknown = STOP) => service("PUT", `/api/service/tasks/${task.id}/stopped`, body);
  return { owner, a, b, outsider, designer, reviewer: reviewer!, name: reviewer ? (h.app.svc.agent(reviewer.id) as any).name : "", service, chat, task, stop };
}

test("the card says the missing agent by name, and offers no Try again; the button adds it once and goes on", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const r = await s.stop();
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const stopped = r.json.task.stopped;
    assert.equal(stopped.summary, `${s.name} isn't in this chat, so I can't ask for the review.`);
    assert.equal(stopped.reason, "");
    assert.equal(stopped.retry, false, "it could only fail");
    assert.deepEqual(stopped.missing, { id: s.reviewer.id, key: "example-reviewer", handle: "wren", name: s.name, group: true, people: [{ id: s.a.id, name: "Person A" }, { id: s.b.id, name: "Person B" }] });
    const early = await s.a.c.post(`/api/tasks/${s.task.id}/retry`, {});
    assert.equal(early.status, 409);
    assert.match(early.json.error, new RegExp(`^${s.name} still isn't in this chat`));

    // a person who doesn't see the task, then an admin who sees it from outside the chat: told who can
    assert.equal((await s.outsider.c.post(`/api/tasks/${s.task.id}/add-agent`, {})).status, 404);
    const no = await s.owner.post(`/api/tasks/${s.task.id}/add-agent`, {});
    assert.equal(no.status, 403);
    assert.equal(no.json.error, `Only someone in this chat can add ${s.name}: Person A or Person B.`);
    assert.equal(h.app.svc.isMember(s.chat.id, "agent", s.reviewer.id), false, "nothing was added");
    assert.ok(h.app.svc.task(s.task.id).stopped.missing, "and the button is still there");

    const yes = await s.b.c.post(`/api/tasks/${s.task.id}/add-agent`, {});
    assert.equal(yes.status, 200, JSON.stringify(yes.json));
    assert.equal(h.app.svc.isMember(s.chat.id, "agent", s.reviewer.id), true);
    assert.equal(yes.json.message.body, `Person B added ${s.name}.`);
    assert.equal(yes.json.message.authorType, "system");
    const written = h.app.svc.messages(s.chat.id);
    assert.equal(written.filter((m: any) => m.authorType === "user").length, 0, "nothing in anyone's name");
    assert.ok(!written.some((m: any) => /build landing-page/.test(m.body)), "and no command");
    assert.equal(yes.json.task.stopped, null);
    assert.equal(yes.json.task.retrying.by.id, s.b.id);
    assert.equal(yes.json.task.retrying.added, s.name, "the card says they added it, not that they asked to try again");
    assert.equal(yes.json.task.status, "todo", "it waits for its agent now");
    assert.equal((await s.a.c.post(`/api/tasks/${s.task.id}/add-agent`, {})).status, 409, "the first click counts");
    const asked = (await s.service("GET", "/api/service/requests")).json.requests.filter((x: any) => x.text === "@designer build landing-page");
    assert.equal(asked.length, 1, "asked once");

    // a later stop for another reason names no agent
    assert.equal((await s.stop({ summary: "The checks failed three times.", retry: "build landing-page" })).status, 200);
    const later = h.app.svc.task(s.task.id).stopped;
    assert.equal(later.missing, undefined);
    assert.equal(later.retry, true);
    assert.equal((await s.a.c.post(`/api/tasks/${s.task.id}/add-agent`, {})).status, 409);
  } finally {
    await h.close();
  }
});

test("added, removed or renamed some other way: the open card changes at once", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    await s.stop();
    const events: any[] = [];
    h.app.svc.bus.onEvent((e: any) => e.type === "task" && e.task.id === s.task.id && events.push(e.task.stopped));
    assert.equal((await s.a.c.post(`/api/chats/${s.chat.id}/members`, { type: "agent", id: s.reviewer.id })).status, 200);
    assert.equal(events.at(-1).missing, undefined);
    assert.equal(events.at(-1).retry, true, "Try again is back");
    assert.equal(events.at(-1).summary, `${s.name} is in this chat now, so the work can go on.`);
    await s.a.c.post(`/api/chats/${s.chat.id}/members`, { type: "agent", id: s.reviewer.id, remove: true });
    assert.equal(events.at(-1).retry, false);
    assert.equal(events.at(-1).missing.id, s.reviewer.id);
    h.app.db.prepare("UPDATE agents SET name = ?, handle = ? WHERE id = ?").run("Robin", "robin", s.reviewer.id);
    h.app.svc.bus.emitEvent({ type: "agent_renamed", agentId: s.reviewer.id, name: "Robin", handle: "robin" });
    assert.equal(events.at(-1).summary, "Robin isn't in this chat, so I can't ask for the review.");
    // added by hand, then Try again: as before
    await s.a.c.post(`/api/chats/${s.chat.id}/members`, { type: "agent", id: s.reviewer.id });
    const again = await s.a.c.post(`/api/tasks/${s.task.id}/retry`, {});
    assert.equal(again.status, 200);
    assert.equal(again.json.task.retrying.added, undefined);
  } finally {
    await h.close();
  }
});

test("no such agent on the server, or a chat no one can be added to: no button, and what to do instead", async () => {
  const h = await startApp();
  try {
    const s = await seed(h, { reviewer: false });
    await s.stop();
    const t = h.app.svc.task(s.task.id).stopped;
    assert.equal(t.summary, "The reviewer isn't in this chat, so I can't ask for the review.");
    assert.equal(t.missing.id, "");
    const r = await s.a.c.post(`/api/tasks/${s.task.id}/add-agent`, {});
    assert.equal(r.status, 409);
    assert.equal(r.json.error, "This server has no agent for this job yet: the reviewer. An admin can add one.");
  } finally {
    await h.close();
  }
});

test("what a service may send, and the same words on the server and in the browser", () => {
  const ok = { agent: "example-reviewer", job: "the reviewer" };
  assert.deepEqual(parseNeeded(ok, STOP.summary), ok);
  assert.equal(parseNeeded(undefined, "The checks failed."), undefined);
  for (const [raw, summary] of [
    [undefined, STOP.summary],
    [ok, "The reviewer isn't in this chat."],
    [{ agent: "", job: "x" }, STOP.summary],
    [{ agent: "a", job: "" }, STOP.summary],
    [{ ...ok, other: 1 }, STOP.summary],
    ["example-reviewer", STOP.summary],
  ] as const)
    assert.ok("problem" in (parseNeeded(raw, summary) as object), JSON.stringify([raw, summary]));

  const m: MissingAgent = { id: "a_1", key: "example-reviewer", handle: "wren", name: "Wren", group: true, people: [{ id: "u_1", name: "Person A" }] };
  assert.equal(addLabel(m), "Add Wren to this chat");
  assert.equal(summaryWith(STOP.summary, { here: false, agent: m }), "Wren isn't in this chat, so I can't ask for the review.");
  const four = ["Person A", "Person B", "Person C", "Person D"].map((name, i) => ({ id: `u_${i + 1}`, name }));
  for (const [x, who, says] of [
    [m, "u_1", ""],
    [m, "u_2", "Only someone in this chat can add Wren: Person A."],
    [{ ...m, people: four }, "u_9", "Only someone in this chat can add Wren: Person A, Person B or 2 others."],
    [{ ...m, people: four.slice(0, 3) }, "u_9", "Only someone in this chat can add Wren: Person A, Person B or Person C."],
    [{ ...m, people: [] }, "u_1", "Only someone in this chat can add Wren, and no person is in it."],
    [{ ...m, group: false, people: [] }, "u_1", "No one can be added to this chat. Ask for this again in a group chat with Wren in it."],
    [{ ...m, id: "", name: "the reviewer" }, "u_1", "This server has no agent for this job yet: the reviewer. An admin can add one."],
  ] as const) {
    assert.equal(cantAdd(x as MissingAgent, who), says);
    assert.equal(webCantAdd(x as MissingAgent, who), says);
  }
});

test("in the chat: the button once for each agent needed, under the latest words of the agent that stopped", () => {
  const missing: MissingAgent = { id: "a_9", key: "", handle: "wren", name: "Wren", group: true, people: [] };
  const msg = (id: string, authorType: string, authorId: string, kind = "text") => ({ id, authorType, authorId, kind });
  const msgs = [msg("m1", "user", "u_1"), msg("m2", "agent", "a_1"), msg("m3", "agent", "a_1", "plan"), msg("m4", "user", "u_1")];
  const task = (id: string, at: number, m: MissingAgent | undefined = missing, assigneeId = "a_1") => ({ id, assigneeId, stopped: { at, missing: m } });
  assert.deepEqual(addsInChat([task("t2", 2), task("t1", 1)], msgs), [{ messageId: "m2", taskId: "t2", missing }]);
  assert.deepEqual(addsInChat([task("t1", 1, missing, "a_2")], msgs), [{ messageId: "m4", taskId: "t1", missing }], "an agent that wrote nothing shown: under the last message");
  assert.equal(addsInChat([{ id: "t1", assigneeId: "a_1", stopped: { at: 1 } }, { id: "t2", assigneeId: "a_1", stopped: null }], msgs).length, 0);
  assert.deepEqual(addsInChat([task("t1", 1)], []), []);
});
