// SPDX-License-Identifier: AGPL-3.0-only
// What an agent works on stays in the chat it works in. People outside that chat, whatever
// their role, only learn that the agent is busy.
import test from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { FakeBrowserBackend } from "../../server/src/browser/fake.ts";
import { Client, mockAgent, setupOwner, startApp, waitFor, type Harness } from "../helpers.ts";

const SECRET = "thinking of letting T go in march";
const QUERY = "employer notice period dismissal";
const SITE = "workplacerelations.example";

async function person(h: Harness, owner: Client, name: string, role: string) {
  const email = `${name.toLowerCase()}@lumen.test`;
  const user = (await owner.post("/api/users", { email, name, role, password: "long-enough-pass" })).json.user;
  const c = new Client(h.url);
  assert.equal((await c.post("/api/login", { email, password: "long-enough-pass" })).status, 200);
  return { c, id: user.id as string };
}
async function listen(h: Harness, c: Client) {
  const events: any[] = [];
  const ws = new WebSocket(`${h.url.replace("http", "ws")}/ws`, { headers: { cookie: c.cookie } });
  await new Promise<void>((resolve, reject) => {
    ws.on("message", (d) => {
      const e = JSON.parse(String(d));
      if (e.type === "hello") resolve();
      else events.push(e);
    });
    ws.on("error", reject);
  });
  return { ws, events };
}

test("the live browser belongs to the people in the chat it was last used in, whatever their role", async () => {
  const h = await startApp({ browserBackend: new FakeBrowserBackend() });
  const sockets: WebSocket[] = [];
  try {
    const owner = await setupOwner(h);
    const pip = await mockAgent(owner, "pip");
    const wren = await person(h, owner, "Wren", "member");
    const tom = await person(h, owner, "Tom", "member");
    const bea = await person(h, owner, "Bea", "builder");
    const ada = await person(h, owner, "Ada", "admin");
    const team = (await owner.post("/api/chats", { name: "Team", users: [wren.id, tom.id, bea.id], agents: [pip.id] })).json.chat;
    const dm = (await wren.c.post("/api/chats", { dmAgent: pip.id })).json.chat;
    const path = `/api/agents/${pip.id}/browser`;
    const live = async (c: Client) => {
      const ws = new WebSocket(`${h.url.replace("http", "ws")}/ws/browser/${pip.id}`, { headers: { cookie: c.cookie } });
      sockets.push(ws);
      const got = { status: [] as any[], frames: 0, errors: [] as string[], refused: 0 };
      await new Promise<void>((resolve) => {
        ws.on("unexpected-response", (_q, r) => ((got.refused = r.statusCode!), resolve()));
        ws.on("open", () => resolve());
        ws.on("error", () => resolve());
        ws.on("message", (d, bin) => {
          if (bin) return void got.frames++;
          const m = JSON.parse(String(d));
          if (m.type === "status") got.status.push(m.status);
          if (m.type === "error") got.errors.push(m.error);
        });
      });
      return { ws, got };
    };

    // never used in a chat: a builder may start it, a member may not
    assert.equal((await tom.c.get(path)).status, 403);
    assert.equal((await bea.c.get(path)).status, 200);

    // used in the team chat: the people there may watch, an admin outside may not
    await h.app.browser.open(pip.id, team.id, "https://example.com/team");
    assert.equal((await tom.c.get(path)).json.status.url, "https://example.com/team");
    assert.equal((await ada.c.get(path)).status, 403);
    const tomLive = await live(tom.c);
    await waitFor(() => tomLive.got.frames > 0, "a frame for Tom");

    // then in the private chat, while Tom still has the live view open
    await h.app.browser.open(pip.id, dm.id, "https://example.com/private");
    await waitFor(() => tomLive.got.status.at(-1)?.state === "stopped", "Tom's view to end");
    await new Promise((r) => setTimeout(r, 200));
    const frames = tomLive.got.frames;
    tomLive.ws.send(JSON.stringify({ type: "take_control" }));
    await waitFor(() => tomLive.got.errors.length, "the refusal");
    assert.equal(h.app.browser.statusOf(pip.id).controlBy, null);
    assert.ok(!JSON.stringify(tomLive.got.status).includes("private"));
    for (const c of [tom.c, bea.c, ada.c, owner]) {
      assert.equal((await c.get(path)).status, 403);
      assert.equal((await c.post(`${path}/start`)).status, 403);
      assert.equal((await c.post(`${path}/control`, { action: "take" })).status, 403);
      assert.equal((await live(c)).got.refused, 403);
      assert.ok(!JSON.stringify((await c.get("/api/agents")).json).includes("private"));
    }
    // the agent works in the team chat now, but the page is still the one from the private chat
    await owner.post(`/api/chats/${team.id}/messages`, { body: "!slow 600" });
    await waitFor(() => h.app.runtime.statusOf(pip.id).chatId === team.id, "the agent to work");
    assert.equal((await tom.c.get(path)).status, 403);
    assert.equal(tomLive.got.frames, frames, "no frame after the change");
    // the person in the private chat may
    const seen = (await wren.c.get(path)).json;
    assert.equal(seen.status.url, "https://example.com/private");
    assert.ok(!JSON.stringify(seen.actions).includes("team"), "steps from the other chat are gone");
    assert.equal((await wren.c.post(`${path}/control`, { action: "take" })).status, 200);
    assert.equal((await wren.c.post(`${path}/control`, { action: "release" })).status, 200);

    // builders can still stop it, and starting it again does not open it for others
    h.app.db.prepare("INSERT INTO tool_calls(id, agent_id, chat_id, tool, status, ts, prev_hash, hash) VALUES('t1', ?, ?, 'browser_open', 'ok', 1, '', '')").run(pip.id, dm.id);
    assert.equal((await bea.c.post(`${path}/stop`)).status, 200);
    assert.equal((await bea.c.post(`${path}/start`)).status, 403);
    assert.equal((await wren.c.post(`${path}/start`)).json.status.chatId, dm.id);
  } finally {
    for (const ws of sockets) ws.terminate();
    await h.close();
  }
});

test("the page an agent has open for a private chat is not named in lists and events", async () => {
  const h = await startApp();
  const sockets: WebSocket[] = [];
  try {
    const owner = await setupOwner(h);
    const pip = await mockAgent(owner, "pip");
    const tom = await person(h, owner, "Tom", "member");
    const bea = await person(h, owner, "Bea", "builder");
    await owner.post("/api/chats", { name: "Team", users: [tom.id, bea.id], agents: [pip.id] });
    const dm = (await owner.post("/api/chats", { dmAgent: pip.id })).json.chat;
    const status: any = { state: "idle", url: `https://${SITE}/dismissal`, title: "Dismissal", chatId: dm.id, controlBy: null, viewers: 0, lastActiveAt: 1 };
    h.app.browser.statusOf = () => status;
    const all: Record<string, any[]> = {};
    for (const [name, c] of Object.entries({ owner, tom: tom.c, bea: bea.c })) {
      const s = await listen(h, c);
      sockets.push(s.ws);
      all[name] = s.events;
    }
    h.app.bus.emitEvent({ type: "browser_action", agentId: pip.id, chatId: dm.id, action: { id: "ba_1", ts: 1, kind: "click", text: `Clicked Dismissal`, host: SITE } as any });
    h.app.bus.emitEvent({ type: "browser_status", agentId: pip.id, chatId: dm.id, status });
    await waitFor(() => all.owner.some((e) => e.type === "browser_status") && all.bea.some((e) => e.type === "browser_status"), "the events");
    assert.equal(all.owner.find((e) => e.type === "browser_status").status.url, status.url);
    for (const c of [tom.c, bea.c]) {
      const text = JSON.stringify((await c.get("/api/agents")).json);
      assert.ok(!/Dismissal|dismissal/.test(text) && !text.includes(dm.id), text);
    }
    for (const events of [all.tom, all.bea]) {
      const text = JSON.stringify(events);
      assert.ok(!/Dismissal|dismissal/.test(text) && !text.includes(dm.id), text);
    }
  } finally {
    for (const ws of sockets) ws.close();
    await h.close();
  }
});

