// SPDX-License-Identifier: AGPL-3.0-only
// Agent voice (server/src/agentvoice.ts): a service speaks in the chat as the agent it drives. Its
// messages, a status line that changes in place with the helpers under it, a person's Stop and
// Background on a helper, and CIRCLECHAT_AGENT_VOICE=off, which turns the routes off. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, Client, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { agentVoice, nextRequest, parseHelpers, parseText, VOICE_OFF } from "../server/src/agentvoice.ts";

const svcCall = (h: Harness, t: string) => async (method: string, path: string, body?: unknown) => {
  const r = await fetch(h.url + path, {
    method,
    headers: { authorization: `Bearer ${t}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await r.text();
  let json: any = text;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: r.status, json };
};

async function person(h: Harness, owner: Client, name: string, email: string): Promise<{ c: Client; id: string }> {
  const r = await owner.post("/api/users", { email, name, password: "example-password-1", role: "member" });
  assert.equal(r.status, 200);
  const c = new Client(h.url);
  assert.equal((await c.post("/api/login", { email, password: "example-password-1" })).status, 200);
  return { c, id: r.json.user.id };
}

/** A person in a chat with an agent a service drives, another agent, a person outside it, and a plan. */
async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const a = await person(h, owner, "Person A", "person-a@example.com");
  const outsider = await person(h, owner, "Person C", "person-c@example.com");
  const designer = await mockAgent(owner, "designer");
  const writer = await mockAgent(owner, "writer");
  const away = await mockAgent(owner, "away");
  const db = h.app.db;
  serviceCommand(db, "service-create", ["example-service"]);
  serviceCommand(db, "service-drive", ["example-service", "designer"]);
  serviceCommand(db, "service-drive", ["example-service", "away"]);
  const token = serviceCommand(db, "service-token", ["example-service"]).stdout ?? "";
  const service = svcCall(h, token);
  const chat = (await a.c.post("/api/chats", { name: "acme launch", agents: [designer.id, writer.id] })).json.chat;
  const elsewhere = (await owner.post("/api/chats", { name: "Elsewhere", agents: [writer.id] })).json.chat;
  const plan = (await service("POST", `/api/service/chats/${chat.id}/plans`, { agent: "designer", title: "Build example-app's page", steps: ["Draft", "Check"] })).json;
  return { owner, a, outsider, designer, writer, service, token, chat, elsewhere, plan, db };
}

async function withVoice<T>(value: string | undefined, f: () => Promise<T>): Promise<T> {
  const before = process.env.CIRCLECHAT_AGENT_VOICE;
  if (value === undefined) delete process.env.CIRCLECHAT_AGENT_VOICE;
  else process.env.CIRCLECHAT_AGENT_VOICE = value;
  try {
    return await f();
  } finally {
    if (before === undefined) delete process.env.CIRCLECHAT_AGENT_VOICE;
    else process.env.CIRCLECHAT_AGENT_VOICE = before;
  }
}

const count = (h: Harness, table: string) => (h.app.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n;
const helper = (over: Record<string, unknown> = {}) => ({ id: "helper-a", name: "Summary", line: "Reading section 3", state: "running", ...over });

test("the setting: unset or on is on, off is off, anything else fails closed", () => {
  assert.equal(agentVoice({}), true);
  assert.equal(agentVoice({ CIRCLECHAT_AGENT_VOICE: "on" }), true);
  assert.equal(agentVoice({ CIRCLECHAT_AGENT_VOICE: " OFF " }), false);
  for (const v of ["no", "false", "0", "of"]) assert.throws(() => agentVoice({ CIRCLECHAT_AGENT_VOICE: v }), /isn't supported/, v);
});

test("lines and helpers: trimmed to one line, within their limits, nothing cut", () => {
  assert.equal(parseText("  I'm reading\n section 3  ", "line", 1, 200), "I'm reading section 3");
  assert.match((parseText("   ", "line", 1, 200) as any).error, /empty/);
  assert.match((parseText("x".repeat(201), "line", 1, 200) as any).error, /longer than 200/);
  assert.match((parseText(7, "line", 1, 200) as any).error, /missing/);
  assert.deepEqual(parseHelpers(undefined), []);
  assert.deepEqual(parseHelpers([helper({ line: undefined, taskId: "t_1" })]), [{ id: "helper-a", name: "Summary", line: "", state: "running", taskId: "t_1" }]);
  const twenty = Array.from({ length: 20 }, (_, i) => helper({ id: `h${i}` }));
  assert.equal((parseHelpers(twenty) as any[]).length, 20);
  for (const [v, why] of [
    [[...twenty, helper({ id: "h20" })], /at most 20/],
    ["helper-a", /is a list/],
    [[helper(), helper()], /used twice/],
    [[helper({ id: "" })], /id is 1 to 64/],
    [[helper({ id: "a b" })], /id is 1 to 64/],
    [[helper({ id: "x".repeat(65) })], /id is 1 to 64/],
    [[helper({ name: " " })], /name is empty/],
    [[helper({ name: "x".repeat(61) })], /longer than 60/],
    [[helper({ line: "x".repeat(121) })], /longer than 120/],
    [[helper({ state: "busy" })], /state is running, waiting, done, failed, stopped/],
    [[helper({ taskId: 3 })], /taskId/],
    [[null], /is \{ id/],
  ] as const)
    assert.match((parseHelpers(v) as any).error ?? "", why, JSON.stringify(v).slice(0, 80));
  assert.equal(nextRequest(undefined, "background"), "background");
  assert.equal(nextRequest("background", "stop"), "stop");
  assert.equal(nextRequest("stop", "background"), "stop", "stop wins");
});

test("features, and the agent's own message: shown as the agent, waking no one", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    assert.deepEqual((await s.service("GET", "/api/service/features")).json, { agentVoice: true });
    assert.equal((await s.a.c.get("/api/state")).json.agentVoice, true);

    const before = { deliveries: count(h, "deliveries"), requests: count(h, "service_requests") };
    const r = await s.service("POST", `/api/service/chats/${s.chat.id}/agent-messages`, { agent: "@designer", text: "  Here is the **summary**, @writer.\n\n- one\n- two  " });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.match(r.json.messageId, /^m_/);
    const msg = (await s.a.c.get(`/api/chats/${s.chat.id}/messages`)).json.messages.find((m: any) => m.id === r.json.messageId);
    assert.deepEqual([msg.kind, msg.authorType, msg.authorId, msg.body], ["text", "agent", s.designer.id, "Here is the **summary**, @writer.\n\n- one\n- two"]);
    assert.equal(count(h, "deliveries"), before.deliveries, "nothing delivered, not even to the agent it @mentions");
    assert.equal(count(h, "service_requests"), before.requests);

    const post = (cid: string, b: unknown) => s.service("POST", `/api/service/chats/${cid}/agent-messages`, b);
    assert.equal((await post(s.chat.id, { agent: "designer", text: "x".repeat(20_000) })).status, 201, "20000 characters");
    assert.equal((await post(s.chat.id, { agent: "designer", text: "x".repeat(20_001) })).status, 400);
    assert.equal((await post(s.chat.id, { agent: "designer", text: "  " })).status, 400);
    assert.equal((await post(s.chat.id, { agent: "designer" })).status, 400);
    assert.equal((await post(s.chat.id, "not json")).status, 400);
    assert.equal((await post(s.elsewhere.id, { agent: "designer", text: "hi" })).status, 404, "a chat none of its agents is in");
    assert.equal((await post("c_none", { agent: "designer", text: "hi" })).status, 404);
    assert.equal((await post(s.chat.id, { agent: "writer", text: "hi" })).status, 403, "an agent it doesn't drive");
    assert.equal((await post(s.chat.id, { agent: "away", text: "hi" })).status, 409, "an agent it drives, not in the chat");
  } finally {
    await h.close();
  }
});

test("a status message: posted as the agent, changed in place, only by its service, requests kept across replacements", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const events: any[] = [];
    const listen = (e: any) => events.push(e);
    h.app.bus.on("event", listen);
    const before = count(h, "deliveries");
    const task = s.plan.tasks[0];
    const r = await s.service("POST", `/api/service/chats/${s.chat.id}/status`, {
      agent: "designer",
      line: "I'm reading section 3 of 10",
      helpers: [helper({ taskId: task.id }), helper({ id: "helper-b", name: "Outline", line: "", state: "waiting" })],
      planId: s.plan.plan.id,
    });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const mid = r.json.messageId;
    const msg = (await s.a.c.get(`/api/chats/${s.chat.id}/messages`)).json.messages.find((m: any) => m.id === mid);
    assert.deepEqual([msg.kind, msg.authorType, msg.authorId, msg.body], ["status", "agent", s.designer.id, "I'm reading section 3 of 10"]);
    assert.deepEqual(msg.meta, {
      line: "I'm reading section 3 of 10",
      helpers: [
        { id: "helper-a", name: "Summary", line: "Reading section 3", state: "running", taskId: task.id },
        { id: "helper-b", name: "Outline", line: "", state: "waiting" },
      ],
      done: false,
      planId: s.plan.plan.id,
    });
    assert.equal(count(h, "deliveries"), before, "wakes no one");

    // the person stops one helper and backgrounds the other
    const ask = (c: Client, hid: string, action: unknown) => c.post(`/api/status/${mid}/helpers/${hid}`, { action });
    const bg = await ask(s.a.c, "helper-b", "background");
    assert.equal(bg.status, 200, JSON.stringify(bg.json));
    assert.equal(bg.json.helpers.find((x: any) => x.id === "helper-b").request, "background");

    // the service replaces the list wholesale: the request stays with its helper's id
    events.length = 0;
    const p = await s.service("PATCH", `/api/service/status/${mid}`, { line: "I'm reading section 4 of 10", helpers: [helper({ id: "helper-b", name: "Outline", line: "Placing notes", state: "running" }), helper({ id: "helper-c", name: "Proofread" })] });
    assert.equal(p.status, 200, JSON.stringify(p.json));
    assert.deepEqual(p.json, {
      messageId: mid,
      line: "I'm reading section 4 of 10",
      done: false,
      helpers: [
        { id: "helper-b", name: "Outline", line: "Placing notes", state: "running", request: "background" },
        { id: "helper-c", name: "Proofread", line: "Reading section 3", state: "running" },
      ],
    });
    const updated = events.filter((e) => e.type === "message_updated" && e.message.id === mid);
    assert.equal(updated.length, 1, "one message_updated");
    assert.equal(updated[0].message.body, "I'm reading section 4 of 10", "the body follows the line");
    assert.equal(updated[0].message.meta.planId, s.plan.plan.id, "planId stays");
    // a helper that left and comes back keeps its request too
    await s.service("PATCH", `/api/service/status/${mid}`, { helpers: [] });
    const back = await s.service("PATCH", `/api/service/status/${mid}`, { helpers: [helper({ id: "helper-b", name: "Outline", state: "running" })] });
    assert.equal(back.json.helpers[0].request, "background");
    assert.equal(back.json.line, "I'm reading section 4 of 10", "line unchanged when not given");

    // nothing changed: no event
    events.length = 0;
    assert.equal((await s.service("PATCH", `/api/service/status/${mid}`, { line: "I'm reading section 4 of 10" })).status, 200);
    assert.equal(events.filter((e) => e.type === "message_updated").length, 0);
    // done
    const done = await s.service("PATCH", `/api/service/status/${mid}`, { done: true });
    assert.equal(done.json.done, true);
    assert.deepEqual((await s.service("GET", `/api/service/status/${mid}`)).json, done.json, "GET gives the same body");
    h.app.bus.off("event", listen);

    // limits and scope on the post
    const post = (cid: string, b: unknown) => s.service("POST", `/api/service/chats/${cid}/status`, b);
    const ok = { agent: "designer", line: "I'm starting" };
    assert.equal((await post(s.chat.id, ok)).status, 201, "helpers and planId optional");
    assert.equal((await post(s.chat.id, { ...ok, line: "x".repeat(200) })).status, 201);
    assert.equal((await post(s.chat.id, { ...ok, line: "x".repeat(201) })).status, 400);
    assert.equal((await post(s.chat.id, { ...ok, line: " " })).status, 400);
    assert.equal((await post(s.chat.id, { ...ok, helpers: Array.from({ length: 21 }, (_, i) => helper({ id: `h${i}` })) })).status, 400);
    assert.equal((await post(s.chat.id, { ...ok, helpers: [helper({ taskId: "t_none" })] })).status, 400, "a task not in the chat");
    assert.equal((await post(s.chat.id, { ...ok, planId: "plan_none" })).status, 400, "a plan not in the chat");
    assert.equal((await post(s.elsewhere.id, ok)).status, 404);
    assert.equal((await post(s.chat.id, { ...ok, agent: "writer" })).status, 403);
    assert.equal((await post(s.chat.id, { ...ok, agent: "away" })).status, 409);

    // limits on the patch
    const patch = (b: unknown) => s.service("PATCH", `/api/service/status/${mid}`, b);
    assert.equal((await patch({ line: "" })).status, 400);
    assert.equal((await patch({ done: "yes" })).status, 400);
    assert.equal((await patch({ helpers: [helper(), helper()] })).status, 400);
    assert.equal((await patch("not json")).status, 400);

    // only the service that posted it
    serviceCommand(s.db, "service-create", ["other-service"]);
    serviceCommand(s.db, "service-drive", ["other-service", "writer"]);
    const other = svcCall(h, serviceCommand(s.db, "service-token", ["other-service"]).stdout ?? "");
    assert.equal((await other("PATCH", `/api/service/status/${mid}`, { line: "Mine now" })).status, 404, "another service");
    assert.equal((await other("GET", `/api/service/status/${mid}`)).status, 404);
    assert.equal((await s.service("PATCH", `/api/service/status/m_none`, { line: "x" })).status, 404);
    assert.equal((await s.service("PATCH", `/api/service/status/${s.plan.plan.messageId}`, { line: "x" })).status, 404, "a message that isn't a status message");
  } finally {
    await h.close();
  }
});

test("a person's Stop cancels the helper's task as the person; Background only records; who may ask", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const [task, other] = s.plan.tasks;
    const mid = (
      await s.service("POST", `/api/service/chats/${s.chat.id}/status`, {
        agent: "designer",
        line: "I'm drafting",
        helpers: [helper({ taskId: task.id }), helper({ id: "helper-b", name: "Outline", taskId: other.id }), helper({ id: "helper-d", name: "Done one", state: "done" })],
      })
    ).json.messageId;
    const ask = (c: Client, hid: string, action: unknown) => c.post(`/api/status/${mid}/helpers/${hid}`, { action });

    // background: recorded, the task left alone
    const bg = await ask(s.a.c, "helper-b", "background");
    assert.equal(bg.status, 200);
    assert.equal(h.app.svc.task(other.id).status, "todo", "background cancels nothing");

    // stop: the task is cancelled with the person's statusBy, and the request is recorded
    const events: any[] = [];
    const listen = (e: any) => events.push(e);
    h.app.bus.on("event", listen);
    const stop = await ask(s.a.c, "helper-a", "stop");
    h.app.bus.off("event", listen);
    assert.equal(stop.status, 200, JSON.stringify(stop.json));
    assert.equal(stop.json.helpers.find((x: any) => x.id === "helper-a").request, "stop");
    const t = h.app.svc.task(task.id);
    assert.equal(t.status, "cancelled");
    assert.deepEqual({ ...t.statusBy, at: 0 }, { type: "user", id: s.a.id, name: "Person A", at: 0 }, "recorded as the person's cancel");
    assert.ok(events.some((e) => e.type === "task" && e.task.id === task.id && e.task.statusBy?.id === s.a.id), "the task event carries statusBy");
    assert.ok(events.some((e) => e.type === "message_updated" && e.message.id === mid), "message_updated");

    // stop wins over background, and a backgrounded helper can still be stopped
    assert.equal((await ask(s.a.c, "helper-a", "background")).json.helpers.find((x: any) => x.id === "helper-a").request, "stop");
    const stopB = await ask(s.a.c, "helper-b", "stop");
    assert.equal(stopB.json.helpers.find((x: any) => x.id === "helper-b").request, "stop");
    assert.equal(h.app.svc.task(other.id).status, "cancelled");
    // the service reads it
    const read = (await s.service("GET", `/api/service/status/${mid}`)).json;
    assert.deepEqual(read.helpers.map((x: any) => [x.id, x.request ?? null]), [["helper-a", "stop"], ["helper-b", "stop"], ["helper-d", null]]);

    // refusals
    assert.equal((await ask(s.a.c, "helper-d", "stop")).status, 409, "a done helper");
    await s.service("PATCH", `/api/service/status/${mid}`, { helpers: [helper({ state: "failed" }), helper({ id: "helper-e", name: "Stopped", state: "stopped" }), helper({ id: "helper-f", name: "Live" })] });
    assert.equal((await ask(s.a.c, "helper-a", "background")).status, 409, "a failed helper");
    assert.equal((await ask(s.a.c, "helper-e", "stop")).status, 409, "a stopped helper");
    assert.equal((await ask(s.a.c, "helper-none", "stop")).status, 404);
    assert.equal((await ask(s.a.c, "helper-f", "pause")).status, 400);
    assert.equal((await s.a.c.post(`/api/status/m_none/helpers/helper-f`, { action: "stop" })).status, 404);
    assert.equal((await ask(s.outsider.c, "helper-f", "stop")).status, 404, "a person who can't see the chat");
    assert.equal((await ask(s.owner, "helper-f", "stop")).status, 403, "an admin who sees the chat but isn't in it");
    const asService = await fetch(`${h.url}/api/status/${mid}/helpers/helper-f`, { method: "POST", headers: { authorization: `Bearer ${s.token}`, "content-type": "application/json", origin: h.url }, body: JSON.stringify({ action: "stop" }) });
    assert.equal(asService.status, 403, "a service");
    assert.equal((await new Client(h.url).post(`/api/status/${mid}/helpers/helper-f`, { action: "stop" })).status, 401, "no session");
    assert.equal((await s.service("GET", `/api/service/status/${mid}`)).json.helpers.find((x: any) => x.id === "helper-f").request, undefined, "none of those recorded anything");
  } finally {
    await h.close();
  }
});

test("off: features says so, every other route answers 404, the state says false", async () => {
  await withVoice("off", async () => {
    const h = await startApp();
    try {
      const s = await seed(h);
      assert.deepEqual((await s.service("GET", "/api/service/features")).json, { agentVoice: false });
      assert.equal((await s.a.c.get("/api/state")).json.agentVoice, false);
      const before = count(h, "messages");
      for (const [method, path, body] of [
        ["POST", `/api/service/chats/${s.chat.id}/agent-messages`, { agent: "designer", text: "hi" }],
        ["POST", `/api/service/chats/${s.chat.id}/status`, { agent: "designer", line: "I'm starting" }],
        ["GET", `/api/service/status/m_any`, undefined],
        ["PATCH", `/api/service/status/m_any`, { line: "x" }],
      ] as const) {
        const r = await s.service(method, path, body);
        assert.equal(r.status, 404, `${method} ${path}`);
        assert.deepEqual(r.json, { error: VOICE_OFF });
      }
      const p = await s.a.c.post(`/api/status/m_any/helpers/helper-a`, { action: "stop" });
      assert.deepEqual([p.status, p.json], [404, { error: VOICE_OFF }]);
      assert.equal(count(h, "messages"), before, "nothing written");
      // the routes of today still work
      assert.equal((await s.service("POST", `/api/service/chats/${s.chat.id}/messages`, { note: "Asked the designer." })).status, 200);
    } finally {
      await h.close();
    }
  });
});

test("the server's waiting note names its agent, so the web app can say it as the agent", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const sent = (await s.a.c.post(`/api/chats/${s.chat.id}/messages`, { body: "@designer hello?" })).json.message;
    assert.equal(h.app.driven.noteWaiting(sent.ts + 10 * 60_000), 1);
    const note = (await s.a.c.get(`/api/chats/${s.chat.id}/messages`)).json.messages.find((m: any) => m.meta?.reason === "service_waiting");
    assert.equal(note.meta.agent, "designer");
    assert.match(note.body, /Messages for @designer go to example-service/, "the stored text is as before");
  } finally {
    await h.close();
  }
});
