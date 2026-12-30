// SPDX-License-Identifier: AGPL-3.0-only
// A chat's story (server/src/chatstory.ts, web/src/chatstory.ts): GET /api/chats/:id/status-messages
// lists the chat's status messages oldest first with their current rows, never a quiet line, for the
// people who may read the chat's messages and nobody else; and the web app's rule for what belongs in
// the story is the thread's own. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, Client, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { MAX_STORY, storyOf } from "../server/src/chatstory.ts";
import { inStory, newDay, storyList, storyUpdate } from "../web/src/chatstory.ts";

const svcCall = (h: Harness, t: string) => async (method: string, path: string, body?: unknown) => {
  const r = await fetch(h.url + path, {
    method,
    headers: { authorization: `Bearer ${t}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
};

async function person(owner: Client, h: Harness, name: string, email: string): Promise<Client> {
  assert.equal((await owner.post("/api/users", { email, name, password: "example-password-1", role: "member" })).status, 200);
  const c = new Client(h.url);
  assert.equal((await c.post("/api/login", { email, password: "example-password-1" })).status, 200);
  return c;
}

async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const a = await person(owner, h, "Person A", "person-a@example.com");
  const outsider = await person(owner, h, "Person C", "person-c@example.com");
  const designer = await mockAgent(owner, "designer");
  const reviewer = await mockAgent(owner, "reviewer");
  serviceCommand(h.app.db, "service-create", ["example-service"]);
  serviceCommand(h.app.db, "service-drive", ["example-service", "designer"]);
  serviceCommand(h.app.db, "service-drive", ["example-service", "reviewer"]); // a hand-off to it is a service request, no turn here
  const service = svcCall(h, serviceCommand(h.app.db, "service-token", ["example-service"]).stdout ?? "");
  const chat = (await a.post("/api/chats", { name: "acme launch", agents: [designer.id, reviewer.id] })).json.chat;
  return { owner, a, outsider, designer, reviewer, service, chat };
}

const status = (s: Awaited<ReturnType<typeof seed>>, line: string, helpers: unknown[] = []) =>
  s.service("POST", `/api/service/chats/${s.chat.id}/status`, { agent: "designer", line, helpers }).then((r) => {
    assert.equal(r.status, 201, JSON.stringify(r.json));
    return r.json.messageId as string;
  });

test("a chat's status messages, oldest first, with their current rows; nothing else, never a quiet line", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const first = await status(s, "I'm drafting the landing page", [{ id: "draft", name: "Draft", line: "Hero section", state: "running" }]);
    await s.a.post(`/api/chats/${s.chat.id}/messages`, { body: "Thanks, keep going" });
    assert.equal((await s.service("POST", `/api/service/chats/${s.chat.id}/agent-messages`, { agent: "designer", text: "Here is the outline." })).status, 201);
    assert.equal((await s.service("POST", `/api/service/chats/${s.chat.id}/messages`, { note: "Review of example-app queued.", quiet: true })).status, 200);
    assert.equal((await s.service("POST", `/api/service/chats/${s.chat.id}/handoffs`, { agent: "designer", text: "@reviewer please check the draft" })).status, 201);
    const second = await status(s, "I'm checking the draft");
    const third = await status(s, "I'm writing the summary");
    // a status line stored quiet would be for services too: the story leaves it out, as the chat list does
    h.app.svc.insertMessage({ chatId: s.chat.id, authorType: "agent", authorId: s.designer.id, kind: "status" as any, body: "Quiet line", meta: { line: "Quiet line", helpers: [], done: false, quiet: true } });

    // the first one changes in place: the story has its rows as they are now
    const p = await s.service("PATCH", `/api/service/status/${first}`, { line: "I drafted the landing page", helpers: [{ id: "draft", name: "Draft", line: "All sections", state: "done" }], done: true });
    assert.equal(p.status, 200, JSON.stringify(p.json));

    const r = await s.a.get(`/api/chats/${s.chat.id}/status-messages`);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.more, false);
    assert.deepEqual(
      r.json.messages.map((m: any) => m.id),
      [second, third, first],
      "only the status messages, where they stand in the chat: one that's done, where it ended",
    );
    const m0 = r.json.messages[2];
    assert.deepEqual([m0.kind, m0.authorType, m0.authorId, m0.chatId, m0.body], ["status", "agent", s.designer.id, s.chat.id, "I drafted the landing page"]);
    const { clock, startedAt, changedAt, ...meta } = m0.meta;
    assert.deepEqual([clock.since, startedAt > 0, changedAt > 0], [null, true, true]);
    delete meta.helpers[0].clock;
    assert.deepEqual(meta, { line: "I drafted the landing page", helpers: [{ id: "draft", name: "Draft", line: "All sections", state: "done" }], done: true });
    const all = JSON.stringify(r.json);
    for (const hidden of ["Review of example-app queued.", "@reviewer please check the draft", "Quiet line", "Here is the outline.", "Thanks, keep going"]) assert.ok(!all.includes(hidden), hidden);
  } finally {
    await h.close();
  }
});

test("read exactly as the chat's messages are: members, and anyone for an agents-only chat; 403 for others, 404 for no chat, 401 signed out", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    await status(s, "I'm drafting");
    const agentsChat = h.app.svc.createChat("agents", "Designer and Reviewer", "", [
      { type: "agent", id: s.designer.id },
      { type: "agent", id: s.reviewer.id },
    ] as any);
    const cases: [string, Client, string, number][] = [
      ["a member", s.a, s.chat.id, 200],
      ["a person outside the chat", s.outsider, s.chat.id, 403],
      ["the owner, outside the chat", s.owner, s.chat.id, 403],
      ["anyone, an agents-only chat", s.outsider, agentsChat, 200],
      ["no such chat", s.a, "c_none", 404],
      ["signed out", new Client(h.url), s.chat.id, 401],
    ];
    for (const [what, c, cid, want] of cases) {
      const story = await c.get(`/api/chats/${cid}/status-messages`);
      const msgs = await c.get(`/api/chats/${cid}/messages`);
      assert.equal(story.status, want, what);
      assert.equal(story.status, msgs.status, `${what}: as the chat's messages`);
      if (want !== 200) assert.equal(story.json.messages, undefined, what);
    }
  } finally {
    await h.close();
  }
});

test("the latest ones at most, saying older ones were left out; off with agent voice", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const ids: string[] = [];
    for (const n of [1, 2, 3, 4]) ids.push(await status(s, `Step ${n}`));
    assert.equal(MAX_STORY, 500);
    const capped = storyOf(h.app, s.chat.id, 3);
    assert.deepEqual(
      capped.messages.map((m) => m.id),
      ids.slice(1),
      "the latest three, oldest first",
    );
    assert.equal(capped.more, true);
    assert.equal(storyOf(h.app, s.chat.id, 4).more, false);

    const before = process.env.CIRCLECHAT_AGENT_VOICE;
    process.env.CIRCLECHAT_AGENT_VOICE = "off";
    try {
      const r = await s.a.get(`/api/chats/${s.chat.id}/status-messages`);
      assert.deepEqual([r.status, r.json], [404, { error: "agent voice is off" }]);
    } finally {
      if (before === undefined) delete process.env.CIRCLECHAT_AGENT_VOICE;
      else process.env.CIRCLECHAT_AGENT_VOICE = before;
    }
  } finally {
    await h.close();
  }
});

const msg = (id: string, kind: string, ts: number, meta: Record<string, any> = {}) => ({ id, kind, ts, body: meta.line ?? "", meta });

test("web: the story is what the thread shows as status messages, oldest first, kept up by live updates", () => {
  assert.equal(inStory(msg("a", "status", 1, { line: "x" }), true), true);
  for (const m of [msg("b", "text", 1), msg("c", "service", 1, { agent: "designer" }), msg("d", "text", 1, { quiet: true }), msg("e", "service", 1, { quiet: true }), msg("f", "plan", 1, { planId: "p" })])
    assert.equal(inStory(m, true), false, m.id);
  assert.equal(inStory(msg("a", "status", 1, { line: "x" }), false), false, "with agent voice off the thread shows none as the agent's");
  assert.equal(inStory(msg("g", "text", 1, { line: "x", answer: true }), true), true, "a status message that ended as the agent's answer");
  assert.equal(inStory(msg("g", "text", 1, { line: "x", answer: true }), false), false);
  assert.equal(inStory(msg("h", "text", 1, { line: "x", answer: true, quiet: true }), true), false);

  const list = storyList([msg("s2", "status", 20), msg("t", "text", 15), msg("s1", "status", 10), msg("s3", "status", 20), msg("q", "service", 5, { quiet: true })], true);
  assert.deepEqual(
    list.map((m) => m.id),
    ["s1", "s2", "s3"],
    "oldest first; equal times keep their order",
  );

  const changed = storyUpdate(list, msg("s1", "status", 10, { line: "new rows", helpers: [{ id: "h", name: "Draft", line: "", state: "done" }] }), true);
  assert.deepEqual(changed.map((m) => m.id), ["s1", "s2", "s3"], "an update keeps its place");
  assert.equal(changed[0].meta.line, "new rows");
  assert.deepEqual(storyUpdate(list, msg("s0", "status", 5), true).map((m) => m.id), ["s0", "s1", "s2", "s3"]);
  assert.deepEqual(storyUpdate(list, msg("s4", "status", 30), true).map((m) => m.id), ["s1", "s2", "s3", "s4"]);
  assert.equal(storyUpdate(list, msg("t2", "text", 30), true), list, "another message leaves it be");
  assert.equal(storyUpdate(list, msg("q2", "text", 30, { quiet: true }), true), list, "a quiet line never joins");

  const day = new Date(2026, 0, 5, 9).getTime();
  assert.equal(newDay(day), true);
  assert.equal(newDay(day + 3600_000, day), false);
  assert.equal(newDay(day + 24 * 3600_000, day), true);
});
