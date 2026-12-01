// SPDX-License-Identifier: AGPL-3.0-only
// An agent's activity, live and through GET /api/agents/:id/activity, goes only to the people who
// may see it. An entry from a chat goes to the people in that chat. An entry with no chat, engine
// output outside any turn, goes to admins only: never to every open Watch.
import { test } from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { startApp, setupOwner, mockAgent, Client, waitFor } from "./helpers.ts";
import { eventVisible, statusSeenBy, type Viewer } from "../server/src/eventfilter.ts";

const PASSWORD = "example-password-1";
const viewer = (over: Partial<Viewer> = {}): Viewer => ({ userId: "u_person", isAdmin: false, seesChat: (id) => id === "c_mine", ...over });

test("an activity entry with no chat is for admins; one with a chat, for the people in it", () => {
  const entry = { ts: 1, kind: "stderr" as const, text: "engine output" };
  const none = { type: "agent_activity" as const, agentId: "a_1", chatId: "", entry };
  assert.equal(eventVisible(none, viewer()), false, "no chat, a member");
  assert.equal(eventVisible(none, viewer({ isAdmin: true })), true, "no chat, an admin");
  assert.equal(eventVisible({ ...none, chatId: "c_mine" }, viewer()), true, "my chat");
  assert.equal(eventVisible({ ...none, chatId: "c_other" }, viewer()), false, "another chat");
  assert.equal(eventVisible({ ...none, chatId: "c_other" }, viewer({ isAdmin: true })), false, "another chat, an admin outside it");
});

test("a status with no chat keeps its detail for admins only; busy or idle stays for everyone", () => {
  const crashed = { state: "crashed" as const, detail: "engine stopped: example failure", since: 1, heartbeat: 2 };
  assert.deepEqual(statusSeenBy(crashed, () => false), { ...crashed, detail: "" }, "a member: the state, no detail");
  assert.deepEqual(statusSeenBy(crashed, () => false, true), crashed, "an admin: all of it");
  const idle = { state: "idle" as const, detail: "", since: 1, heartbeat: 2 };
  assert.deepEqual(statusSeenBy(idle, () => false), idle, "no detail: nothing to hide");
});

test("over the websocket and the activity route: a member, an outsider and an admin", async () => {
  const h = await startApp();
  const sockets: WebSocket[] = [];
  try {
    const owner = await setupOwner(h);
    for (const [email, role] of [
      ["person-a@example.com", "member"],
      ["person-b@example.com", "member"],
      ["person-c@example.com", "admin"],
    ])
      assert.equal((await owner.post("/api/users", { email, name: email.split("@")[0], password: PASSWORD, role })).status, 200);
    const signIn = async (email: string) => {
      const c = new Client(h.url);
      assert.equal((await c.post("/api/login", { email, password: PASSWORD })).status, 200);
      return c;
    };
    const member = await signIn("person-a@example.com");
    const outsider = await signIn("person-b@example.com");
    const admin = await signIn("person-c@example.com");
    const designer = await mockAgent(owner, "designer");
    // the member's chat with the agent: neither the outsider nor the admin is in it
    const chat = (await member.post("/api/chats", { name: "Design", agents: [designer.id] })).json.chat;

    const listen = async (c: Client) => {
      const events: any[] = [];
      const ws = new WebSocket(h.url.replace("http", "ws") + "/ws", { headers: { origin: h.url, cookie: c.cookie } });
      await new Promise((r, j) => {
        ws.on("open", r);
        ws.on("error", j);
      });
      ws.on("message", (d) => events.push(JSON.parse(String(d))));
      sockets.push(ws);
      return events;
    };
    const live = { member: await listen(member), outsider: await listen(outsider), admin: await listen(admin) };

    const worker = h.app.runtime.worker(designer.id);
    worker.note("engine output outside any turn");
    worker.note("a line in the design chat", chat.id);
    // a status everyone gets, sent last: once each socket has it, each has had the two entries before it
    h.app.bus.emitEvent({ type: "agent_status", agentId: designer.id, status: { state: "idle", detail: "", since: 424242, heartbeat: 0 } });
    for (const [who, events] of Object.entries(live)) await waitFor(() => events.some((e) => e.type === "agent_status" && e.status.since === 424242), `${who}: the last status`);

    const texts = (events: any[]) => events.filter((e) => e.type === "agent_activity").map((e) => e.entry.text);
    assert.deepEqual(texts(live.member), ["a line in the design chat"], "the member: the chat's entry, not the one with no chat");
    assert.deepEqual(texts(live.outsider), [], "the outsider: nothing");
    assert.deepEqual(texts(live.admin), ["engine output outside any turn"], "the admin: the entry with no chat, not a chat they aren't in");
    const chatOf = (events: any[]) => events.find((e) => e.type === "agent_activity")?.chatId;
    assert.equal(chatOf(live.member), chat.id, "the live entry names its chat");

    // the activity route: the same for the member and the outsider. An admin sees every chat there, as
    // on every REST route (api.ts seesChat), so the admin gets both entries.
    const rest = async (c: Client) => {
      const r = await c.get(`/api/agents/${designer.id}/activity?limit=400`);
      assert.equal(r.status, 200);
      return (r.json.activity as any[]).map((e) => e.text);
    };
    assert.deepEqual(await rest(member), ["a line in the design chat"]);
    assert.deepEqual(await rest(outsider), []);
    assert.deepEqual(await rest(admin), ["engine output outside any turn", "a line in the design chat"]);
  } finally {
    for (const ws of sockets) ws.close();
    await h.close();
  }
});
