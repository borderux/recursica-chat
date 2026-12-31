// SPDX-License-Identifier: AGPL-3.0-only
// Agent voice (server/src/agentvoice.ts): a service speaks in the chat as the agent it drives. Its
// messages, a status line that changes in place with the helpers under it, a person's Stop and
// Background on a helper, quiet lines for other services (a quiet note, a hand-off), and
// CIRCLECHAT_AGENT_VOICE=off, which turns the routes off. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, Client, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { agentVoice, handoffTargets, nextRequest, parseHelpers, parseText, VOICE_OFF } from "../server/src/agentvoice.ts";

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

// the addresses a step may lead to (server/src/resultaddresses.ts)
process.env.CIRCLECHAT_RESULT_ADDRESSES = "https://example.com";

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
  assert.deepEqual(parseHelpers([helper({ url: "https://example.com/acme/pull/12", extra: "dropped" })]), [{ ...helper(), url: "https://example.com/acme/pull/12" }], "url kept, other fields dropped");
  assert.deepEqual(parseHelpers([helper({ url: null })]), [helper()], "null is none");
  assert.equal((parseHelpers([helper({ url: "https://example.com/" + "x".repeat(1980) })]) as any[]).length, 1, "2000 characters");
  const page = helper({ id: "p", under: "helper-a", number: "1.3", state: "stopped", paused: true });
  assert.deepEqual((parseHelpers([helper(), page]) as any[])[1], page, "a page's number, and that it's paused");
  const most = Array.from({ length: 60 }, (_, i) => helper({ id: `h${i}` }));
  assert.equal((parseHelpers(most) as any[]).length, 60);
  for (const [v, why] of [
    [[...most, helper({ id: "h60" })], /at most 60/],
    [[helper(), { ...page, number: "1.2.3.4" }], /number is 1 to 3 numbers/],
    [[helper({ number: "1" })], /with under/],
    [[helper({ paused: true })], /one that is stopped/],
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
    [[helper({ url: "http://example.com/report" })], /helper 1's url is an https address/],
    [[helper({ url: "javascript:alert(1)" })], /url is an https address/],
    [[helper({ url: "not a url" })], /url is an https address/],
    [[helper({ url: 7 })], /url is an https address/],
    [[helper({ url: "https://example.com/" + "x".repeat(1981) })], /url is an https address/],
    [[null], /is \{ id/],
  ] as const)
    assert.match((parseHelpers(v) as any).error ?? "", why, JSON.stringify(v).slice(0, 80));
  assert.equal(nextRequest(undefined, "background"), "background");
  assert.equal(nextRequest("background", "stop"), "stop");
  assert.equal(nextRequest("stop", "background"), "stop", "stop wins");
});

test("a hand-off's agents: the chat's agents it @mentions, in order, never its poster", () => {
  const here = [
    { id: "a_1", handle: "builder" },
    { id: "a_2", handle: "reviewer" },
    { id: "a_3", handle: "designer" },
  ];
  const from = { id: "a_1" };
  assert.deepEqual(handoffTargets(here, from, "@designer and @reviewer, over to you"), ["designer", "reviewer"]);
  assert.deepEqual(handoffTargets(here, from, "@builder hands off to @Reviewer."), ["reviewer"], "the poster left out, case ignored");
  assert.deepEqual(handoffTargets(here, from, "@away and @reviewer"), ["reviewer"], "one in the chat is enough");
  assert.deepEqual(handoffTargets(here, from, "no one named"), { status: 400, error: "a hand-off names an agent with @" });
  assert.deepEqual(handoffTargets(here, from, "person-a@example.com wrote"), { status: 400, error: "a hand-off names an agent with @" }, "an email address isn't a mention");
  assert.deepEqual(handoffTargets(here, from, "@builder then @away"), { status: 409, error: "the hand-off reaches no agent: @away isn't in that chat" });
  assert.deepEqual(handoffTargets(here, from, "@builder"), { status: 409, error: "the hand-off reaches no agent: an agent doesn't hand off to itself" });
});

test("features, and the agent's own message: shown as the agent, waking no one", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    assert.deepEqual((await s.service("GET", "/api/service/features")).json, { agentVoice: true, quietLines: true, chatQuestions: true, statusAnswers: true, messageButtons: true, questionCards: true, stoppedCards: true, missingAgents: true, fileAnswers: true, trainingChoice: false, typing: true, removeFiles: true, questionSeries: true, questionPictures: true, questionPick: true, questionMenus: true, questionLinks: true, questionAlone: true, answerLine: true, choiceInputs: true, saidLater: true, pickButtons: true, questionClosing: true, approvalReplaces: true, questionTakes: true, takesAgain: true, takesAgainSame: true, tookAtOnce: true, groupNumbers: true, questionDecided: true, questionAbout: true, rowResults: true, resultNewestFile: true, taskNumbers: true, resultLinks: true, choiceRoles: true, questionOptional: true, messagePictures: true, questionStays: true, workClock: true, wholeStop: true, workAgain: true, endsAgain: true, workLines: true, rowSteps: true, goalTitles: true, questionGroups: true, groupsWindow: true, groupsPreview: true, questionGallery: true, messageCards: true, neededGroups: true, taskResults: true, pageList: true, pageListEdit: true, questionUnchanged: true, pictureResults: true, bringAgents: [] });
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

test("a status message ends as the agent's answer: one message, its text, waking no one", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const events: any[] = [];
    const listen = (e: any) => events.push(e);
    h.app.bus.on("event", listen);
    const before = count(h, "deliveries");
    const mid = (await s.service("POST", `/api/service/chats/${s.chat.id}/status`, { agent: "designer", line: "I'm searching the repos." })).json.messageId;
    const answer = "Here's what I found.\n\n**2 studies**\n- Example study one\n- Example study two";
    const r = await s.service("PATCH", `/api/service/status/${mid}`, { agent: "designer", line: "Here's what I found.", text: `  ${answer}  `, done: true });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json, { messageId: mid, line: "Here's what I found.", done: true, helpers: [] });
    const msgs = (await s.a.c.get(`/api/chats/${s.chat.id}/messages`)).json.messages.filter((m: any) => m.authorId === s.designer.id && m.kind !== "plan");
    assert.deepEqual(
      msgs.map((m: any) => [m.id, m.kind, m.body]),
      [[mid, "text", answer]],
      "one message by the agent: the answer, in the status message's place",
    );
    const updated = events.filter((e) => e.type === "message_updated" && e.message.id === mid);
    assert.equal(updated.length, 1);
    assert.deepEqual([updated[0].message.kind, updated[0].message.body], ["text", answer]);
    assert.equal(count(h, "deliveries"), before, "wakes no one");
    assert.deepEqual((await s.service("GET", `/api/service/status/${mid}`)).json, r.json, "GET gives the same body");
    assert.equal((await s.service("PATCH", `/api/service/status/${mid}`, { line: "Again" })).status, 409, "an answer is no longer a status message");
    assert.equal((await s.service("PATCH", `/api/service/status/${mid}`, { agent: "designer", text: "Again" })).status, 409);
    h.app.bus.off("event", listen);

    // text alone ends it too, with its last line kept
    const m2 = (await s.service("POST", `/api/service/chats/${s.chat.id}/status`, { agent: "designer", line: "I'm writing the answer." })).json.messageId;
    const r2 = await s.service("PATCH", `/api/service/status/${m2}`, { agent: "designer", text: "Here's the answer." });
    assert.deepEqual([r2.status, r2.json.line, r2.json.done], [200, "I'm writing the answer.", true]);

    // limits: text is markdown within the agent message's limit, ends the message, and never a status with helpers or a plan
    const fresh = async (b: Record<string, unknown> = {}) => (await s.service("POST", `/api/service/chats/${s.chat.id}/status`, { agent: "designer", line: "I'm starting", ...b })).json.messageId;
    const patch = async (b: Record<string, unknown>, id?: string) => (await s.service("PATCH", `/api/service/status/${id ?? (await fresh())}`, { agent: "designer", ...b })).status;
    assert.equal(await patch({ text: "x".repeat(20_000) }), 200, "20000 characters");
    assert.equal(await patch({ text: "x".repeat(20_001) }), 400);
    assert.equal(await patch({ text: "  " }), 400);
    assert.equal(await patch({ text: 7 }), 400);
    assert.equal(await patch({ text: "Here", done: false }), 400);
    assert.equal(await patch({ text: "Here", helpers: [helper()] }), 409, "a helper still running, in the patch");
    assert.equal(await patch({ text: "Here" }, await fresh({ helpers: [helper()] })), 409, "a helper still running, stored");
    assert.equal(await patch({ text: "Here", question: { taskId: "t_none" } }), 400, "a question on no task in the chat");
    const kept = await fresh({ helpers: [helper()] });
    await patch({ text: "Here" }, kept);
    assert.equal((await s.service("GET", `/api/service/status/${kept}`)).json.done, false, "a refused text changes nothing");

    // the rows and the plan stay with the answer: each helper finished, its request kept, the plan's card still hidden, a question riding it
    const task = s.plan.tasks[0];
    const withRows = await fresh({ planId: s.plan.plan.id, helpers: [helper({ taskId: task.id }), helper({ id: "helper-b", name: "Outline", state: "waiting" })] });
    assert.equal((await s.a.c.post(`/api/status/${withRows}/helpers/helper-b`, { action: "background" })).status, 200);
    const rows = [helper({ taskId: task.id, state: "done", line: "All sections", url: "https://example.com/acme/report" }), helper({ id: "helper-b", name: "Outline", line: "", state: "stopped" })];
    const ended = await s.service("PATCH", `/api/service/status/${withRows}`, { agent: "designer", line: "I drafted the page.", helpers: rows, text: "I drafted the page.\n\nThe report is on its card.", question: { taskId: task.id } });
    assert.equal(ended.status, 200, JSON.stringify(ended.json));
    const stored = (await s.a.c.get(`/api/chats/${s.chat.id}/messages`)).json.messages.find((m: any) => m.id === withRows);
    assert.deepEqual([stored.kind, stored.body], ["text", "I drafted the page.\n\nThe report is on its card."]);
    const { clock, startedAt, ...meta } = stored.meta;
    assert.deepEqual([clock.since, startedAt > 0], [null, true], "its clock stands (test/work-clock.test.ts)");
    assert.deepEqual(meta, {
      line: "I drafted the page.",
      helpers: [
        { id: "helper-a", name: "Summary", line: "All sections", state: "done", taskId: task.id, url: "https://example.com/acme/report" },
        { id: "helper-b", name: "Outline", line: "", state: "stopped", request: "background" },
      ],
      done: true,
      answer: true,
      planId: s.plan.plan.id,
      question: { taskId: task.id, title: task.title },
    });
    assert.deepEqual(ended.json.helpers.map((x: any) => [x.id, x.state]), [["helper-a", "done"], ["helper-b", "stopped"]], "GET's body keeps the rows");
    assert.equal((await s.a.c.post(`/api/status/${withRows}/helpers/helper-a`, { action: "stop" })).status, 409, "a person can't stop a finished row");
    const story = (await s.a.c.get(`/api/chats/${s.chat.id}/status-messages`)).json.messages.map((m: any) => m.id);
    assert.ok(story.includes(withRows), "the answer stays in the chat's story");

    // only the agent that posted it: another agent, even one this service drives, and no agent are refused
    const own = await fresh();
    assert.equal(await patch({ agent: undefined, text: "Here" }, own), 400, "no agent named");
    assert.equal(await patch({ agent: "away", text: "Here" }, own), 403, "another agent the same service drives");
    assert.equal(await patch({ agent: "writer", text: "Here" }, own), 403, "an agent the service doesn't drive");
    assert.equal((await s.service("GET", `/api/service/status/${own}`)).json.done, false, "each refusal changes nothing");
    assert.equal(await patch({ text: "Here" }, own), 200, "its own agent");

    // only a status message: a person's message, the agent's own text message, a plan, and another service's status are not found
    const persons = (await s.a.c.post(`/api/chats/${s.chat.id}/messages`, { body: "what studies are there?" })).json.message.id;
    const agentText = (await s.service("POST", `/api/service/chats/${s.chat.id}/agent-messages`, { agent: "designer", text: "An earlier answer." })).json.messageId;
    serviceCommand(s.db, "service-create", ["other-service"]);
    serviceCommand(s.db, "service-drive", ["other-service", "writer"]);
    const other = svcCall(h, serviceCommand(s.db, "service-token", ["other-service"]).stdout ?? "");
    const othersStatus = (await other("POST", `/api/service/chats/${s.chat.id}/status`, { agent: "writer", line: "I'm reading." })).json.messageId;
    for (const [id, what] of [[persons, "a person's message"], [agentText, "an agent's text message"], [s.plan.plan.messageId, "a plan"], [othersStatus, "another service's status message"]] as const) {
      assert.equal(await patch({ text: "Changed" }, id), 404, what);
      assert.equal(await patch({ line: "Changed" }, id), 404, what);
    }
    assert.equal((await other("PATCH", `/api/service/status/${await fresh()}`, { agent: "writer", text: "Mine now" })).status, 404, "another service, on this service's status");
    const after = (await s.a.c.get(`/api/chats/${s.chat.id}/messages`)).json.messages;
    assert.equal(after.find((m: any) => m.id === persons).body, "what studies are there?", "the person's message is unchanged");
    assert.equal(after.find((m: any) => m.id === agentText).body, "An earlier answer.", "the agent's text message is unchanged");
    assert.equal(after.find((m: any) => m.id === othersStatus).body, "I'm reading.", "the other service's status is unchanged");

    // a finished status message never changes: not into an answer, not its line, helpers or done
    const finished = await fresh();
    assert.equal(await patch({ done: true }, finished), 200);
    assert.equal(await patch({ text: "Here" }, finished), 409, "no answer after done");
    assert.equal(await patch({ line: "Changed" }, finished), 409, "no new line after done");
    assert.equal(await patch({ helpers: [helper()] }, finished), 409);
    assert.equal(await patch({ done: false }, finished), 409, "done is final");
    assert.deepEqual((await s.service("GET", `/api/service/status/${finished}`)).json, { messageId: finished, line: "I'm starting", done: true, helpers: [] });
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
    const { clock, ...meta } = msg.meta;
    assert.equal(clock.since, null, "its card isn't worked on yet");
    assert.deepEqual(meta, {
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
    // a done helper's url: stored and returned, and kept when the service sends it again
    const url = "https://example.com/acme/example-app/pull/12";
    const linked = await s.service("PATCH", `/api/service/status/${mid}`, { helpers: [helper({ id: "helper-b", name: "Outline", state: "done", url })] });
    assert.equal(linked.status, 200, JSON.stringify(linked.json));
    assert.deepEqual(linked.json.helpers[0], { id: "helper-b", name: "Outline", line: "Reading section 3", state: "done", url, request: "background" });
    const again = await s.service("PATCH", `/api/service/status/${mid}`, { line: "I'm nearly done", helpers: [helper({ id: "helper-b", name: "Outline", state: "done", url })] });
    assert.equal(again.json.helpers[0].url, url);
    assert.equal((await s.service("GET", `/api/service/status/${mid}`)).json.helpers[0].url, url);
    assert.equal((await s.service("PATCH", `/api/service/status/${mid}`, { helpers: [helper({ url: "http://example.com/x" })] })).status, 400, "not https");
    await s.service("PATCH", `/api/service/status/${mid}`, { line: "I'm reading section 4 of 10", helpers: [helper({ id: "helper-b", name: "Outline", state: "running" })] });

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
    assert.equal((await post(s.chat.id, { ...ok, helpers: Array.from({ length: 61 }, (_, i) => helper({ id: `h${i}` })) })).status, 400);
    assert.equal((await post(s.chat.id, { ...ok, helpers: [helper({ taskId: "t_none" })] })).status, 400, "a task not in the chat");
    const withUrl = await post(s.chat.id, { ...ok, helpers: [helper({ state: "done", url: "https://example.com/acme/report" })] });
    assert.equal(withUrl.status, 201);
    assert.equal((await s.service("GET", `/api/service/status/${withUrl.json.messageId}`)).json.helpers[0].url, "https://example.com/acme/report");
    for (const bad of ["ftp://example.com/x", "example.com/x", "https://example.com/" + "x".repeat(2000)])
      assert.equal((await post(s.chat.id, { ...ok, helpers: [helper({ url: bad })] })).status, 400, bad.slice(0, 40));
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
      assert.deepEqual((await s.service("GET", "/api/service/features")).json, { agentVoice: false, quietLines: false, chatQuestions: false, statusAnswers: false, messageButtons: false, questionCards: true, stoppedCards: true, missingAgents: true, fileAnswers: true, trainingChoice: false, typing: true, removeFiles: true, questionSeries: true, questionPictures: true, questionPick: true, questionMenus: true, questionLinks: true, questionAlone: true, answerLine: true, choiceInputs: true, saidLater: true, pickButtons: true, questionClosing: true, approvalReplaces: true, questionTakes: true, takesAgain: true, takesAgainSame: true, tookAtOnce: true, groupNumbers: true, questionDecided: true, questionAbout: true, rowResults: true, resultNewestFile: true, taskNumbers: true, resultLinks: true, choiceRoles: true, questionOptional: false, messagePictures: false, questionStays: true, workClock: true, wholeStop: true, workAgain: true, endsAgain: true, workLines: true, rowSteps: true, goalTitles: true, questionGroups: true, groupsWindow: true, groupsPreview: true, questionGallery: true, messageCards: false, neededGroups: true, taskResults: true, pageList: true, pageListEdit: true, questionUnchanged: true, pictureResults: true, bringAgents: [] });
      assert.equal((await s.a.c.get("/api/state")).json.agentVoice, false);
      const before = count(h, "messages");
      for (const [method, path, body] of [
        ["POST", `/api/service/chats/${s.chat.id}/agent-messages`, { agent: "designer", text: "hi" }],
        ["POST", `/api/service/chats/${s.chat.id}/status`, { agent: "designer", line: "I'm starting" }],
        ["GET", `/api/service/status/m_any`, undefined],
        ["PATCH", `/api/service/status/m_any`, { line: "x" }],
        ["POST", `/api/service/chats/${s.chat.id}/handoffs`, { agent: "designer", text: "@writer please check" }],
        ["POST", `/api/service/chats/${s.chat.id}/messages`, { note: "Review queued.", quiet: true }],
      ] as const) {
        const r = await s.service(method, path, body);
        assert.equal(r.status, 404, `${method} ${path}`);
        assert.deepEqual(r.json, { error: VOICE_OFF });
      }
      const p = await s.a.c.post(`/api/status/m_any/helpers/helper-a`, { action: "stop" });
      assert.deepEqual([p.status, p.json], [404, { error: VOICE_OFF }]);
      assert.equal(count(h, "messages"), before, "nothing written");
      // the routes of today still work, quiet: false too
      assert.equal((await s.service("POST", `/api/service/chats/${s.chat.id}/messages`, { note: "Asked the designer." })).status, 200);
      const plain = await s.service("POST", `/api/service/chats/${s.chat.id}/messages`, { note: "Asked again.", quiet: false });
      assert.equal(plain.status, 200);
      assert.deepEqual(plain.json.message.meta, { service: "example-service", agent: "" });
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

/** A second service that drives a reviewer, and a chat with the designer and the reviewer. */
async function withReviewer(h: Harness, s: Awaited<ReturnType<typeof seed>>) {
  const reviewer = await mockAgent(s.owner, "reviewer");
  serviceCommand(s.db, "service-create", ["review-service"]);
  serviceCommand(s.db, "service-drive", ["review-service", "reviewer"]);
  const review = svcCall(h, serviceCommand(s.db, "service-token", ["review-service"]).stdout ?? "");
  const chat = (await s.a.c.post("/api/chats", { name: "acme review", agents: [s.designer.id, reviewer.id] })).json.chat;
  return { reviewer, review, chat };
}

test("a quiet note: kept as a note with meta.quiet, which services read; refused with an agent, without a note, or not true or false", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const post = (b: unknown) => s.service("POST", `/api/service/chats/${s.chat.id}/messages`, b);
    const r = await post({ note: "  Review of example-app#12 queued.  ", quiet: true });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.delivery, null, "the answer is as before");
    const m = r.json.message;
    assert.deepEqual([m.kind, m.authorType, m.body], ["service", "system", "Review of example-app#12 queued."]);
    assert.deepEqual(m.meta, { service: "example-service", agent: "", quiet: true });
    const read = (await s.service("GET", `/api/service/chats/${s.chat.id}/messages`)).json.messages.find((x: any) => x.id === m.id);
    assert.equal(read.meta.quiet, true, "services read it with the chat's messages");

    const before = count(h, "messages");
    for (const [b, status, why] of [
      [{ note: "x", quiet: "yes" }, 400, /quiet is true or false/],
      [{ note: "x", quiet: 1 }, 400, /quiet is true or false/],
      [{ note: "x", quiet: true, agent: "designer", text: "Review it" }, 400, /a quiet note is for other services: it carries no instruction to an agent/],
      [{ note: "x", quiet: true, text: "Review it" }, 400, /no instruction to an agent/],
      [{ quiet: true, agent: "designer", text: "Review it", private: true }, 400, /no instruction to an agent/],
      [{ note: "  ", quiet: true }, 400, /needs its note/],
    ] as const) {
      const x = await post(b);
      assert.equal(x.status, status, JSON.stringify(b));
      assert.match(x.json.error, why, JSON.stringify(b));
    }
    assert.equal(count(h, "messages"), before, "nothing stored on a refusal");
  } finally {
    await h.close();
  }
});

test("a hand-off: the agent's own post, routed to the agent it @mentions, through that agent's service; refusals store nothing", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const { review, chat } = await withReviewer(h, s);
    const before = { deliveries: count(h, "deliveries"), requests: count(h, "service_requests") };
    const r = await s.service("POST", `/api/service/chats/${chat.id}/handoffs`, { agent: "@designer", text: "  @reviewer please review example-app#12.\n\nThe brief is on the task.  " });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.match(r.json.messageId, /^m_/);
    assert.deepEqual(r.json.to, ["reviewer"]);
    const msg = (await s.a.c.get(`/api/chats/${chat.id}/messages`)).json.messages.find((m: any) => m.id === r.json.messageId);
    assert.deepEqual([msg.kind, msg.authorType, msg.authorId, msg.body], ["text", "agent", s.designer.id, "@reviewer please review example-app#12.\n\nThe brief is on the task."]);
    assert.deepEqual(msg.meta, { quiet: true, service: "example-service" });

    // the reviewer's service gets it as a request from the designer, a hand-off; the poster's service gets nothing
    const reqs = (await review("GET", "/api/service/requests")).json.requests;
    assert.equal(reqs.length, 1);
    const q = reqs[0];
    assert.deepEqual([q.agent, q.chatId, q.from, q.text, q.messageId, q.hop], ["reviewer", chat.id, { type: "agent", handle: "designer", agentId: msg.authorId, agentKey: null }, msg.body, msg.id, 1]);
    assert.match(q.goalId, /^goal_/, "a new goal");
    assert.deepEqual((await s.service("GET", "/api/service/requests")).json.requests, []);
    assert.equal(count(h, "deliveries"), before.deliveries, "no turn: a driven agent's request goes to its service");
    assert.equal(count(h, "service_requests"), before.requests + 1);
    const seen = (await review("GET", `/api/service/chats/${chat.id}/messages`)).json.messages.find((m: any) => m.id === msg.id);
    assert.deepEqual([seen.author, seen.meta.quiet], ["designer", true], "the reviewer's service reads it with the chat's messages");

    // refusals, in the order they're checked; none of them stores or routes anything
    const counts = () => [count(h, "messages"), count(h, "service_requests"), count(h, "deliveries")];
    const stored = counts();
    const post = (cid: string, b: unknown) => s.service("POST", `/api/service/chats/${cid}/handoffs`, b);
    for (const [cid, b, status, why] of [
      [s.elsewhere.id, { agent: "designer", text: "@reviewer hi" }, 404, /no such chat/],
      [chat.id, { agent: "writer", text: "@reviewer hi" }, 403, /doesn't drive @writer/],
      [chat.id, { agent: "reviewer", text: "@designer hi" }, 403, /doesn't drive @reviewer/],
      [chat.id, { agent: "away", text: "@reviewer hi" }, 409, /@away isn't in that chat/],
      [chat.id, "not json", 400, /JSON/],
      [chat.id, { agent: "designer" }, 400, /text is missing/],
      [chat.id, { agent: "designer", text: "   " }, 400, /text is missing/],
      [chat.id, { agent: "designer", text: "@reviewer " + "x".repeat(1991) }, 400, /longer than 2000/],
      [chat.id, { agent: "designer", text: "please review example-app#12" }, 400, /^a hand-off names an agent with @$/],
      [chat.id, { agent: "designer", text: "@away please review" }, 409, /^the hand-off reaches no agent: @away isn't in that chat$/],
      [chat.id, { agent: "designer", text: "@designer note to self" }, 409, /hand off to itself/],
    ] as const) {
      const x = await post(cid, b);
      assert.equal(x.status, status, JSON.stringify(b));
      assert.match(x.json.error, why, JSON.stringify(b));
    }
    assert.deepEqual(counts(), stored, "nothing stored or routed on a refusal");
    assert.equal((await post(chat.id, { agent: "designer", text: "@reviewer " + "x".repeat(1990) })).status, 201, "2000 characters");
  } finally {
    await h.close();
  }
});

test("the chat list: a quiet line is never a chat's last message, unread or what moves it up", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const { chat } = await withReviewer(h, s);
    const top = (await s.a.c.post("/api/chats", { name: "acme notes", agents: [s.designer.id] })).json.chat;
    // the review chat is the older one, by a clear margin
    h.app.db.prepare("UPDATE chats SET created_at = created_at - 60000 WHERE id = ?").run(chat.id);
    const list = async () => {
      const chats = (await s.a.c.get("/api/chats")).json.chats as any[];
      const c = chats.find((x) => x.id === chat.id);
      return { order: chats.map((x) => x.id).filter((id) => id === chat.id || id === top.id), last: c.last?.id ?? null, unread: c.unread };
    };
    const before = await list();
    assert.deepEqual(before.order, [top.id, chat.id]);

    assert.equal((await s.service("POST", `/api/service/chats/${chat.id}/messages`, { note: "Review queued.", quiet: true })).status, 200);
    assert.equal((await s.service("POST", `/api/service/chats/${chat.id}/handoffs`, { agent: "designer", text: "@reviewer please review" })).status, 201);
    assert.deepEqual(await list(), before, "quiet lines leave the list as it was");

    const note = (await s.service("POST", `/api/service/chats/${chat.id}/messages`, { note: "Asked the reviewer." })).json.message;
    const after = await list();
    assert.deepEqual(after, { order: [chat.id, top.id], last: note.id, unread: before.unread + 1 }, "a note people see does");
  } finally {
    await h.close();
  }
});
