// SPDX-License-Identifier: AGPL-3.0-only
// End-to-end tests through the real HTTP API, real ACP agent processes (the mock
// engine), the real MCP tool gateway, a real stdio MCP server and fake upstreams.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import WebSocket from "ws";
import { startApp, setupOwner, mockAgent, agentReply, waitFor, fakeServer, Client, type Harness } from "../helpers.ts";
import { hmac } from "../../server/src/crypto.ts";
import { REPO_ROOT } from "../../server/src/agents/engines.ts";

let h: Harness;
let c: Client;
let pip: any, wren: any;

before(async () => {
  h = await startApp({ approvalTtlMs: 20_000 });
  c = await setupOwner(h);
  pip = await mockAgent(c, "pip");
  wren = await mockAgent(c, "wren");
});
after(async () => {
  await h.close();
});

const dm = async (agentId: string) => (await c.post("/api/chats", { dmAgent: agentId })).json.chat;
const say = async (chatId: string, body: string) => {
  const r = await c.post(`/api/chats/${chatId}/messages`, { body });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json.message;
};

test("agents hand work to each other in a visible agents chat", async () => {
  const chat = await dm(pip.id);
  const m = await say(chat.id, '!tool handoff {"agent":"wren","message":"draft a tagline"}');
  const r = await agentReply(c, chat.id, pip.id, m.ts);
  assert.match(r.body, /Handed to @wren \(hop 1 of 5\)/);
  const chats = (await c.get("/api/chats")).json.chats;
  const agentsChat = chats.find((x: any) => x.kind === "agents" && x.members.some((mm: any) => mm.id === wren.id) && x.members.some((mm: any) => mm.id === pip.id));
  assert.ok(agentsChat, "agents chat exists and people can see it");
  const reply = await agentReply(c, agentsChat.id, wren.id, 0);
  assert.equal(reply.body, "wren got: draft a tagline");
  const msgs = (await c.get(`/api/chats/${chat.id}/messages`)).json.messages;
  assert.ok(msgs.some((x: any) => x.kind === "handoff"), "hand-off pill in the original chat");
});

test("hand-off chains stop at the hop limit", async () => {
  const { svc } = h.app;
  const chat = await dm(pip.id);
  const d = svc.deliver({ agentId: pip.id, chatId: chat.id, fromType: "agent", fromId: wren.id, text: "!silent", hop: 6, goalId: "g1" });
  assert.equal(d, null);
  const msgs = (await c.get(`/api/chats/${chat.id}/messages`)).json.messages;
  assert.ok(msgs.some((x: any) => x.meta?.reason === "hop_limit"));
});

test("time zones: user tz on /api/me and schedule triggers across DST", async () => {
  assert.equal((await c.patch("/api/me", { tz: "Mars/Base" })).status, 400);
  const me = (await c.patch("/api/me", { tz: "Europe/Dublin" })).json.user;
  assert.equal(me.tz, "Europe/Dublin");
  assert.equal((await c.get("/api/me")).json.user.tz, "Europe/Dublin");

  const chat = (await c.post("/api/chats", { name: "TZ crew", agents: [pip.id] })).json.chat;
  assert.equal((await c.post("/api/triggers", { kind: "schedule", name: "bad tz", schedule: "0 8 * * 1-5", tz: "Not/A_Zone", chatId: chat.id, agentId: pip.id, prompt: "hi" })).status, 400);

  const s = (await c.post("/api/triggers", { kind: "schedule", name: "Dublin morning", schedule: "0 8 * * 1-5", tz: "Europe/Dublin", chatId: chat.id, agentId: pip.id, prompt: "!silent" })).json.trigger;
  assert.equal(s.tz, "Europe/Dublin");
  assert.equal(s.scheduleText, "Weekdays at 08:00, Europe/Dublin");
  assert.ok(typeof s.nextRunAt === "number" && s.nextRunAt > Date.now());

  // Fri 27 Mar 2026 (GMT = UTC+0): 08:00Z fires; Mon 30 Mar 2026 (IST = UTC+1): 07:00Z fires, 08:00Z does not
  assert.equal(h.app.triggers.tick(new Date("2026-03-27T07:00:00Z")), 0);
  assert.equal(h.app.triggers.tick(new Date("2026-03-27T08:00:00Z")), 1);
  assert.equal(h.app.triggers.tick(new Date("2026-03-30T08:00:00Z")), 0);
  assert.equal(h.app.triggers.tick(new Date("2026-03-30T07:00:00Z")), 1);

  // Fall-back repeated minute runs once; spring-forward skipped minute never runs
  const dst = (await c.post("/api/triggers", { kind: "schedule", name: "DST check", schedule: "30 1 * * *", tz: "Europe/Dublin", chatId: chat.id, agentId: pip.id, prompt: "!silent" })).json.trigger;
  assert.equal(h.app.triggers.tick(new Date("2026-03-29T00:30:00Z")), 0);
  assert.equal(h.app.triggers.tick(new Date("2026-03-29T01:30:00Z")), 0);
  assert.equal(h.app.triggers.tick(new Date("2026-10-25T00:30:00Z")), 1, "first 01:30 IST fires");
  assert.equal(h.app.triggers.tick(new Date("2026-10-25T01:30:00Z")), 0, "second 01:30 GMT skipped");

  // Clean up triggers so later tests aren't affected
  await c.del(`/api/triggers/${s.id}`);
  await c.del(`/api/triggers/${dst.id}`);
});

test("end date: final run note, automatic switch-off, and extending", async () => {
  const chat = (await c.post("/api/chats", { name: "Sprint", agents: [pip.id] })).json.chat;
  // Invalid end date refused
  assert.equal(
    (await c.post("/api/triggers", { kind: "schedule", name: "Bad end", schedule: "0 8 * * *", tz: "UTC", untilTs: -5, chatId: chat.id, agentId: pip.id, prompt: "hi" })).status,
    400,
  );
  // Daily at 08:00 UTC until Fri 2026-12-04 12:00 UTC
  const until = new Date("2026-12-04T12:00:00Z").getTime();
  const s = (
    await c.post("/api/triggers", { kind: "schedule", name: "Daily standup", schedule: "0 8 * * *", tz: "UTC", untilTs: until, chatId: chat.id, agentId: pip.id, prompt: "standup" })
  ).json.trigger;
  assert.equal(s.untilTs, until);

  // Thu 3 Dec 08:00 UTC: NOT the final run
  let t0 = Date.now();
  assert.equal(h.app.triggers.tick(new Date("2026-12-03T08:00:00Z")), 1);
  let reply = await agentReply(c, chat.id, pip.id, t0);
  assert.equal(reply.body, "pip got: standup");

  // Fri 4 Dec 08:00 UTC: IS the final run before 12:00 UTC
  t0 = Date.now();
  assert.equal(h.app.triggers.tick(new Date("2026-12-04T08:00:00Z")), 1);
  // Check the delivery text received the final-run line
  const lastDelivery = h.app.db.prepare("SELECT text FROM deliveries WHERE chat_id = ? ORDER BY created_at DESC LIMIT 1").get(chat.id) as any;
  assert.match(lastDelivery.text, /final scheduled run/i);
  await agentReply(c, chat.id, pip.id, t0);

  // Fri 4 Dec 12:05 UTC (after end): switches off and marks ended, does not fire
  assert.equal(h.app.triggers.tick(new Date("2026-12-04T12:05:00Z")), 0);
  const ended = (await c.get("/api/triggers")).json.triggers.find((x: any) => x.id === s.id);
  assert.equal(ended.enabled, false);
  assert.equal(ended.pausedReason, "ended");
  assert.equal((await c.get(`/api/triggers/${s.id}/runs`)).json.runs.length, 2, "run history kept");

  // Extend the end date: re-enables and can fire again
  const extendedUntil = new Date("2099-12-10T12:00:00Z").getTime();
  const ext = (await c.patch(`/api/triggers/${s.id}`, { untilTs: extendedUntil })).json.trigger;
  assert.equal(ext.enabled, true);
  assert.equal(ext.pausedReason, "");
  assert.equal(h.app.triggers.tick(new Date("2026-12-05T08:00:00Z")), 1);
  await c.del(`/api/triggers/${s.id}`);
});

test("auto-pause after 5 consecutive failed runs, chat notice and resume (schedules and webhooks)", async () => {
  const flaky = await mockAgent(c, "flaky", { budgetCents: 1 });
  const chat = (await c.post("/api/chats", { name: "Ops alerts", agents: [flaky.id] })).json.chat;
  const s = (
    await c.post("/api/triggers", { kind: "schedule", name: "Hourly check", schedule: "0 * * * *", tz: "UTC", chatId: chat.id, agentId: flaky.id, prompt: "ping" })
  ).json.trigger;

  // Put flaky over budget so runs fail at delivery time with "budget reached"
  h.app.svc.addUsage(flaky.id, 100, 20_000);

  // Fail 3 times -> still enabled
  for (let hr = 1; hr <= 3; hr++) {
    assert.equal(h.app.triggers.tick(new Date(`2026-12-06T0${hr}:00:00Z`)), 1);
    await waitFor(async () => (await c.get(`/api/triggers/${s.id}/runs`)).json.runs.filter((r: any) => r.status === "failed").length === hr, `failure ${hr}`);
  }
  let cur = (await c.get("/api/triggers")).json.triggers.find((x: any) => x.id === s.id);
  assert.equal(cur.enabled, true);
  assert.equal(cur.failStreak, 3);

  // Raise budget so one run succeeds -> resets streak to 0!
  await c.patch(`/api/agents/${flaky.id}`, { budgetCents: 100 });
  assert.equal(h.app.triggers.tick(new Date("2026-12-06T04:00:00Z")), 1);
  await waitFor(async () => (await c.get("/api/triggers")).json.triggers.find((x: any) => x.id === s.id).failStreak === 0, "streak reset on success");

  // Drop budget again and fail 5 times in a row -> auto-pauses and posts system message in chat
  await c.patch(`/api/agents/${flaky.id}`, { budgetCents: 1 });
  for (let hr = 5; hr <= 9; hr++) {
    assert.equal(h.app.triggers.tick(new Date(`2026-12-06T0${hr}:00:00Z`)), 1);
    await waitFor(async () => (await c.get(`/api/triggers/${s.id}/runs`)).json.runs.filter((r: any) => r.status === "failed").length === 3 + (hr - 4), `streak failure ${hr}`);
  }
  cur = await waitFor(async () => {
    const x = (await c.get("/api/triggers")).json.triggers.find((t: any) => t.id === s.id);
    return !x.enabled ? x : null;
  }, "auto-paused trigger");
  assert.equal(cur.pausedReason, "failures");
  assert.equal(cur.failStreak, 5);
  const runs = (await c.get(`/api/triggers/${s.id}/runs`)).json.runs;
  assert.equal(runs[0].status, "failed");
  assert.equal(runs[0].error, "budget reached");

  const msgs = (await c.get(`/api/chats/${chat.id}/messages`)).json.messages;
  const notice = msgs.find((m: any) => m.kind === "system" && m.meta?.reason === "trigger_paused" && m.meta?.triggerId === s.id);
  assert.ok(notice, "paused notice posted in chat");
  assert.match(notice.body, /Paused Hourly check after 5 failed runs\. Last error: budget reached\./);
  assert.equal(notice.meta.resumed, false);

  // Resuming clears pausedReason, failStreak and marks chat notice resumed
  const resumed = (await c.patch(`/api/triggers/${s.id}`, { enabled: true })).json.trigger;
  assert.equal(resumed.enabled, true);
  assert.equal(resumed.pausedReason, "");
  assert.equal(resumed.failStreak, 0);
  const notice2 = (await c.get(`/api/chats/${chat.id}/messages`)).json.messages.find((m: any) => m.id === notice.id);
  assert.equal(notice2.meta.resumed, true);

  // Webhooks also auto-pause after 5 failed runs, while rejected bad signatures do not count
  const wh = (
    await c.post("/api/triggers", { kind: "webhook", name: "Deploy hook", secret: "s1", chatId: chat.id, agentId: flaky.id, prompt: "deploy" })
  ).json.trigger;
  // 6 bad signatures should not disable the webhook
  for (let i = 0; i < 6; i++) {
    assert.equal((await fetch(`${h.url}/hooks/${wh.id}`, { method: "POST", headers: { "x-hub-signature-256": "sha256=bad" }, body: "{}" })).status, 401);
  }
  assert.equal((await c.get("/api/triggers")).json.triggers.find((x: any) => x.id === wh.id).enabled, true, "bad signatures don't pause webhook");
  // Remove agent from chat so webhook deliveries fail immediately
  await c.post(`/api/chats/${chat.id}/members`, { type: "agent", id: flaky.id, remove: true });
  const body = "{}";
  const sig = "sha256=" + hmac("s1", body);
  for (let i = 0; i < 5; i++) {
    await fetch(`${h.url}/hooks/${wh.id}`, { method: "POST", headers: { "x-hub-signature-256": sig, "content-type": "application/json" }, body });
  }
  const whPaused = (await c.get("/api/triggers")).json.triggers.find((x: any) => x.id === wh.id);
  assert.equal(whPaused.enabled, false);
  assert.equal(whPaused.pausedReason, "failures");
  assert.equal((await fetch(`${h.url}/hooks/${wh.id}`, { method: "POST", headers: { "x-hub-signature-256": sig }, body })).status, 409);

  await c.del(`/api/triggers/${s.id}`);
  await c.del(`/api/triggers/${wh.id}`);
});

test("agent-created schedules: create, zone default, one-off, limits, isolation, member permissions and ask approval", async () => {
  // Set owner time zone so agent schedules default to it
  await c.patch("/api/me", { tz: "Europe/Dublin" });
  const chat = (await c.post("/api/chats", { name: "Routines lab", agents: [pip.id, wren.id] })).json.chat;

  // 1. Create a recurring schedule via tool call (defaults to requester's tz = Europe/Dublin)
  let m = await say(chat.id, '@pip\n!tool schedule_create {"name":"Support digest","prompt":"Summarize new tickets","cron":"0 8 * * 1-5"}');
  let r = await agentReply(c, chat.id, pip.id, m.ts);
  assert.match(r.body, /schedule_create -> Schedule (trg_[\w-]+) created/);
  const schedId = /Schedule (trg_[\w-]+) created/.exec(r.body)![1];

  // Schedule card posted in chat with metadata
  let msgs = (await c.get(`/api/chats/${chat.id}/messages`)).json.messages;
  const card = msgs.find((x: any) => x.kind === "schedule" && x.meta?.triggerId === schedId);
  assert.ok(card, "schedule card posted in chat");
  assert.equal(card.meta.tz, "Europe/Dublin");
  assert.equal(card.meta.createdByType, "agent");
  assert.equal(card.meta.createdById, pip.id);
  assert.equal(card.meta.enabled, true);

  // Fires at 08:00 Europe/Dublin in summer (07:00 UTC)
  let t0 = Date.now();
  assert.equal(h.app.triggers.tick(new Date("2026-07-06T07:00:00Z")), 1);
  assert.equal((await agentReply(c, chat.id, pip.id, t0)).body, "pip got: Summarize new tickets");

  // 2. One-off reminder runs once then marks itself ended
  const soon = new Date(Date.now() + 20 * 60_000);
  m = await say(chat.id, `@pip\n!tool schedule_create ${JSON.stringify({ name: "Call Sam", prompt: "Remind Maya to call Sam", at: soon.toISOString() })}`);
  r = await agentReply(c, chat.id, pip.id, m.ts);
  const remId = /Schedule (trg_[\w-]+) created/.exec(r.body)![1];
  t0 = Date.now();
  assert.equal(h.app.triggers.tick(new Date(soon.getTime() - 60_000)), 0, "doesn't fire early");
  assert.equal(h.app.triggers.tick(soon), 1, "fires at target time");
  assert.equal((await agentReply(c, chat.id, pip.id, t0)).body, "pip got: Remind Maya to call Sam");
  assert.equal(h.app.triggers.tick(new Date(soon.getTime() + 60_000)), 0, "one-off never fires twice");
  const remRow = (await c.get(`/api/chats/${chat.id}/schedules`)).json.schedules.find((x: any) => x.id === remId);
  assert.equal(remRow.enabled, false);
  assert.equal(remRow.pausedReason, "ended");

  // 3. schedule_list + schedule_update + isolation (wren cannot touch pip's schedule; pip cannot touch another chat's schedule)
  m = await say(chat.id, "@pip\n!tool schedule_list {}");
  r = await agentReply(c, chat.id, pip.id, m.ts);
  assert.match(r.body, /Support digest/);

  m = await say(chat.id, `@wren\n!tool schedule_update {"id":"${schedId}","name":"Hijacked"}`);
  assert.match((await agentReply(c, chat.id, wren.id, m.ts)).body, /ERROR: .*only change schedules you created/);
  m = await say(chat.id, `@wren\n!tool schedule_delete {"id":"${schedId}"}`);
  assert.match((await agentReply(c, chat.id, wren.id, m.ts)).body, /ERROR: .*only delete schedules you created/);

  const otherChat = (await c.post("/api/chats", { name: "Other room", agents: [pip.id] })).json.chat;
  m = await say(otherChat.id, `@pip\n!tool schedule_delete {"id":"${schedId}"}`);
  assert.match((await agentReply(c, otherChat.id, pip.id, m.ts)).body, /ERROR: .*only delete schedules you created/);

  // Pip updates its own schedule -> card updates live
  m = await say(chat.id, `@pip\n!tool schedule_update {"id":"${schedId}","enabled":false}`);
  assert.match((await agentReply(c, chat.id, pip.id, m.ts)).body, /updated/);
  msgs = (await c.get(`/api/chats/${chat.id}/messages`)).json.messages;
  assert.equal(msgs.find((x: any) => x.id === card.id).meta.enabled, false, "schedule card updated live");

  // 4. Guard rails: < 5 min cron, past/too-far at, long name/prompt, both cron+at
  for (const [args, errRe] of [
    [{ name: "Too fast", prompt: "x", cron: "*/2 * * * *" }, /shortest allowed interval is 5 minutes/],
    [{ name: "Both", prompt: "x", cron: "0 8 * * *", at: soon.toISOString() }, /exactly one of cron/],
    [{ name: "Past", prompt: "x", at: "2020-01-01T00:00:00Z" }, /in the future/],
    [{ name: "Far", prompt: "x", at: new Date(Date.now() + 400 * 86400_000).toISOString() }, /within 1 year/],
    [{ name: "a".repeat(81), prompt: "x", cron: "0 8 * * *" }, /at most 80/],
    [{ name: "Long prompt", prompt: "p".repeat(4001), cron: "0 8 * * *" }, /at most 4000/],
  ] as const) {
    m = await say(chat.id, `@pip\n!tool schedule_create ${JSON.stringify(args)}`);
    assert.match((await agentReply(c, chat.id, pip.id, m.ts)).body, errRe);
  }

  // 5. Chat quota: 20 active agent schedules max per chat
  const quotaChat = (await c.post("/api/chats", { name: "Quota room", agents: [pip.id] })).json.chat;
  const createdIds: string[] = [];
  for (let i = 0; i < 20; i++) {
    const t = h.app.triggers.createByAgent({ agentId: pip.id, chatId: quotaChat.id, requestedBy: "", name: `S${i}`, prompt: "p", cron: "0 9 * * *" });
    createdIds.push(t.id);
  }
  assert.throws(
    () => h.app.triggers.createByAgent({ agentId: pip.id, chatId: quotaChat.id, requestedBy: "", name: "S21", prompt: "p", cron: "0 9 * * *" }),
    /already has 20 active agent schedules/,
  );
  for (const tid of createdIds) await c.del(`/api/triggers/${tid}`);

  // 6. Member permissions on /api/chats/:id/schedules routes
  await c.post("/api/users", { email: "sam@lumen.test", name: "Sam", role: "member", password: "sam-password-1" });
  const samUser = (await c.get("/api/users")).json.users.find((u: any) => u.email === "sam@lumen.test");
  const sam = new Client(h.url);
  assert.equal((await sam.post("/api/login", { email: "sam@lumen.test", password: "sam-password-1" })).status, 200);
  // Outsider refused
  assert.equal((await sam.get(`/api/chats/${chat.id}/schedules`)).status, 403);
  assert.equal((await sam.patch(`/api/chats/${chat.id}/schedules/${schedId}`, { enabled: true })).status, 403);
  assert.equal((await sam.del(`/api/chats/${chat.id}/schedules/${schedId}`)).status, 403);
  // Add Sam to chat: can list, cannot change owner's schedule, CAN change a schedule Sam asked for
  await c.post(`/api/chats/${chat.id}/members`, { type: "user", id: samUser.id });
  assert.equal((await sam.get(`/api/chats/${chat.id}/schedules`)).status, 200);
  assert.equal((await sam.patch(`/api/chats/${chat.id}/schedules/${schedId}`, { enabled: true })).status, 403);
  assert.equal((await sam.del(`/api/chats/${chat.id}/schedules/${schedId}`)).status, 403);
  const samMsg = (await sam.post(`/api/chats/${chat.id}/messages`, { body: '@pip\n!tool schedule_create {"name":"Sam check","prompt":"check","cron":"0 10 * * 1-5"}' })).json.message;
  const samRep = await agentReply(sam, chat.id, pip.id, samMsg.ts);
  const samSchedId = /Schedule (trg_[\w-]+) created/.exec(samRep.body)![1];
  assert.equal((await sam.patch(`/api/chats/${chat.id}/schedules/${samSchedId}`, { enabled: false })).status, 200);
  assert.equal((await sam.del(`/api/chats/${chat.id}/schedules/${samSchedId}`)).status, 200);

  // 7. Autonomy "ask" requires an approval card for schedule_create, allows schedule_list
  const careful = await mockAgent(c, "careful", { autonomy: "ask" });
  const askChat = await dm(careful.id);
  m = await say(askChat.id, "!tool schedule_list {}");
  assert.match((await agentReply(c, askChat.id, careful.id, m.ts)).body, /no schedules/);
  m = await say(askChat.id, '!tool schedule_create {"name":"Weekly check","prompt":"review","cron":"0 9 * * 1"}');
  const ap = await waitFor(
    async () => (await c.get("/api/approvals?state=pending")).json.approvals.find((a: any) => a.detail.tool === "schedule_create" && a.agentId === careful.id),
    "schedule_create approval",
  );
  assert.equal((await c.get(`/api/chats/${askChat.id}/schedules`)).json.schedules.length, 0, "not created before approval");
  await c.post(`/api/approvals/${ap.id}/decide`, { decision: "allow_once" });
  r = await agentReply(c, askChat.id, careful.id, m.ts);
  assert.match(r.body, /Schedule trg_[\w-]+ created/);
  assert.equal((await c.get(`/api/chats/${askChat.id}/schedules`)).json.schedules.length, 1);

  // Clean up
  for (const tid of [schedId, remId]) await c.del(`/api/triggers/${tid}`);
});

test("one-off schedules through people routes: create, edit, validation and tick", async () => {
  const chat = (await c.post("/api/chats", { name: "One-offs", agents: [pip.id] })).json.chat;
  const soon = Date.now() + 30 * 60_000;
  const later = Date.now() + 90 * 60_000;

  // Reject past, > 1 year, combined with cron, or combined with untilTs
  assert.equal((await c.post("/api/triggers", { kind: "schedule", name: "Past", runAt: Date.now() - 60_000, tz: "Europe/Dublin", chatId: chat.id, agentId: pip.id, prompt: "hi" })).status, 400);
  assert.equal((await c.post("/api/triggers", { kind: "schedule", name: "Far", runAt: Date.now() + 400 * 86400_000, tz: "Europe/Dublin", chatId: chat.id, agentId: pip.id, prompt: "hi" })).status, 400);
  assert.equal((await c.post("/api/triggers", { kind: "schedule", name: "Both", schedule: "0 8 * * *", runAt: soon, tz: "Europe/Dublin", chatId: chat.id, agentId: pip.id, prompt: "hi" })).status, 400);
  assert.equal((await c.post("/api/triggers", { kind: "schedule", name: "WithEnd", runAt: soon, untilTs: later, tz: "Europe/Dublin", chatId: chat.id, agentId: pip.id, prompt: "hi" })).status, 400);

  // Create one-off via /api/triggers
  const cr = await c.post("/api/triggers", { kind: "schedule", name: "Launch reminder", runAt: soon, tz: "Europe/Dublin", chatId: chat.id, agentId: pip.id, prompt: "Check launch checklist" });
  assert.equal(cr.status, 200, JSON.stringify(cr.json));
  const oneOff = cr.json.trigger;
  assert.equal(oneOff.runAt, soon);
  assert.equal(oneOff.schedule, "");
  assert.match(oneOff.scheduleText, /^Once, .+, Europe\/Dublin$/);
  assert.equal(oneOff.nextRunAt, soon);

  // Edit via /api/triggers/:id: reject past & > 1 year, accept new future time
  assert.equal((await c.patch(`/api/triggers/${oneOff.id}`, { runAt: Date.now() - 10_000 })).status, 400);
  assert.equal((await c.patch(`/api/triggers/${oneOff.id}`, { runAt: Date.now() + 400 * 86400_000 })).status, 400);
  const up1 = await c.patch(`/api/triggers/${oneOff.id}`, { name: "Updated reminder", runAt: later, tz: "America/New_York" });
  assert.equal(up1.status, 200, JSON.stringify(up1.json));
  assert.equal(up1.json.trigger.runAt, later);
  assert.match(up1.json.trigger.scheduleText, /^Once, .+, America\/New_York$/);

  // Edit via chat-scoped route /api/chats/:id/schedules/:tid
  const evenLater = Date.now() + 120 * 60_000;
  assert.equal((await c.patch(`/api/chats/${chat.id}/schedules/${oneOff.id}`, { runAt: Date.now() - 5000 })).status, 400);
  const up2 = await c.patch(`/api/chats/${chat.id}/schedules/${oneOff.id}`, { runAt: evenLater, tz: "Europe/Dublin" });
  assert.equal(up2.status, 200, JSON.stringify(up2.json));
  assert.equal(up2.json.schedule.runAt, evenLater);

  // Fires once at evenLater and marks itself ended
  const t0 = Date.now();
  assert.equal(h.app.triggers.tick(new Date(evenLater - 60_000)), 0);
  assert.equal(h.app.triggers.tick(new Date(evenLater)), 1);
  assert.equal((await agentReply(c, chat.id, pip.id, t0)).body, "pip got: Check launch checklist");
  assert.equal(h.app.triggers.tick(new Date(evenLater + 60_000)), 0);
  const ended = (await c.get("/api/triggers")).json.triggers.find((x: any) => x.id === oneOff.id);
  assert.equal(ended.enabled, false);
  assert.equal(ended.pausedReason, "ended");

  // Rescheduling an ended one-off to a new future time re-enables it
  const nextFuture = Date.now() + 180 * 60_000;
  const resched = await c.patch(`/api/triggers/${oneOff.id}`, { runAt: nextFuture });
  assert.equal(resched.status, 200);
  assert.equal(resched.json.trigger.enabled, true);
  assert.equal(resched.json.trigger.pausedReason, "");

  await c.del(`/api/triggers/${oneOff.id}`);
});

test("multi-chat MCP routing prefers active turn chat, and schedule/task tools accept natural variants", async () => {
  // 1. Simulate an engine (like opencode) whose global MCP server URL was overwritten by chat B,
  //    then receives a tool call while the agent is actively executing a turn in chat A.
  const chatA = (await c.post("/api/chats", { name: "Route-A", agents: [pip.id] })).json.chat;
  const chatB = (await c.post("/api/chats", { name: "Route-B", agents: [pip.id] })).json.chat;
  const ownerId = (await c.get("/api/me")).json.user.id;
  const tokB = h.app.gateway.issueToken(pip.id, chatB.id, { type: "user", id: ownerId });
  const mcpCall = async (tok: string, name: string, args: Record<string, unknown>) => {
    const res = await fetch(`${h.url}/mcp/${tok}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    assert.equal(res.status, 200);
    return res.json();
  };
  try {
    // While idle, token B still resolves to chat B
    await mcpCall(tokB, "remember", { text: "idle-in-b", scope: "chat" });
    assert.ok(h.app.svc.memoriesFor(pip.id, chatB.id).some((m: any) => m.text === "idle-in-b"));
    assert.ok(!h.app.svc.memoriesFor(pip.id, chatA.id).some((m: any) => m.text === "idle-in-b"));

    // Start a slow turn in chat A so the worker's live context is chat A
    const slowMsg = await say(chatA.id, "!slow 1500");
    await waitFor(() => h.app.gateway.resolveContext(pip.id)?.chatId === chatA.id, "pip active in chat A");
    await mcpCall(tokB, "remember", { text: "active-in-a", scope: "chat" });
    await agentReply(c, chatA.id, pip.id, slowMsg.ts);
    assert.ok(h.app.svc.memoriesFor(pip.id, chatA.id).some((m: any) => m.text === "active-in-a"), "live turn chat A received chat memory");
    assert.ok(!h.app.svc.memoriesFor(pip.id, chatB.id).some((m: any) => m.text === "active-in-a"), "chat B did not receive chat A's tool call");
  } finally {
    h.app.gateway.revoke(tokB);
  }

  // 2. Schedule natural inputs: weekday names, time zone alias, natural 'at', and actionable errors
  await c.patch("/api/me", { tz: "America/New_York" });
  let m = await say(chatA.id, '!tool schedule_create {"name":"Weekday standup","prompt":"standup","cron":"0 9 * * MON-FRI","tz":"EST"}');
  let r = await agentReply(c, chatA.id, pip.id, m.ts);
  assert.match(r.body, /Schedule trg_[\w-]+ created/);
  const scheds = (await c.get(`/api/chats/${chatA.id}/schedules`)).json.schedules;
  const standup = scheds.find((s: any) => s.name === "Weekday standup");
  assert.equal(standup.schedule, "0 9 * * 1-5");
  assert.equal(standup.tz, "America/New_York");

  m = await say(chatA.id, '!tool schedule_create {"name":"Call Sam","prompt":"call Sam","at":"tomorrow 15:30"}');
  r = await agentReply(c, chatA.id, pip.id, m.ts);
  assert.match(r.body, /Schedule trg_[\w-]+ created/);
  const callSam = (await c.get(`/api/chats/${chatA.id}/schedules`)).json.schedules.find((s: any) => s.name === "Call Sam");
  assert.ok(callSam && callSam.runAt > Date.now() && callSam.tz === "America/New_York");

  // Bad cron / bad at / past at return actionable error messages
  m = await say(chatA.id, '!tool schedule_create {"name":"Bad","prompt":"x","cron":"09:00"}');
  r = await agentReply(c, chatA.id, pip.id, m.ts);
  assert.match(r.body, /Use 5 fields.*0 9 \* \* 1-5/);

  m = await say(chatA.id, '!tool schedule_create {"name":"Past","prompt":"x","at":"2020-01-01T10:00:00"}');
  r = await agentReply(c, chatA.id, pip.id, m.ts);
  assert.match(r.body, /must be in the future.*current time in America\/New_York/i);

  // 3. task_get / task_comment accept `id` alias cleanly and give actionable errors
  const task = (await c.post("/api/tasks", { chatId: chatA.id, title: "Check retries", assigneeType: "agent", assigneeId: pip.id })).json.task;
  m = await say(chatA.id, `!tool task_get ${JSON.stringify({ id: task.id })}`);
  r = await agentReply(c, chatA.id, pip.id, m.ts);
  assert.match(r.body, /Check retries/);
  m = await say(chatA.id, `!tool task_comment ${JSON.stringify({ id: task.id, body: "started" })}`);
  r = await agentReply(c, chatA.id, pip.id, m.ts);
  assert.match(r.body, /Comment added/);
  assert.ok((await c.get(`/api/tasks/${task.id}`)).json.comments.some((cm: any) => cm.body === "started"));

  for (const s of [standup, callSam]) await c.del(`/api/triggers/${s.id}`);
});
