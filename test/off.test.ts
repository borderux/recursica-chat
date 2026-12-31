// SPDX-License-Identifier: AGPL-3.0-only
// What is off in the code (server/src/off.ts): every route and every tool is read here, so a new one from
// upstream fails until someone lists it as off or adds it to routes-on.json. No setting turns any of it on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startApp, setupOwner, mockAgent } from "./helpers.ts";
import { buildApi } from "../server/src/api.ts";
import { AGENT_TOOLS, OFF_ROUTES, routeOff, toolOff, WATCHES_OFF } from "../server/src/off.ts";
import { setAutoApprovalsEnabled, getAutoApprovalsEnabled } from "../server/src/approvals.ts";
import { setSetting } from "../server/src/db.ts";

const ON: string[] = JSON.parse(readFileSync(new URL("./routes-on.json", import.meta.url), "utf8"));
const filled = (path: string) => path.replace(/:[A-Za-z]+(\{[^}]*\})?/g, "x1");

test("every route is on the list of those that are on, or it is off", async () => {
  const h = await startApp();
  try {
    const routes = (buildApi(h.app).routes as { method: string; path: string }[]).filter((r) => r.method !== "ALL" && !r.path.includes("*"));
    assert.ok(routes.length > 250, "the routes were read");
    const on = new Set<string>();
    const times = new Map<string, number>();
    for (const r of routes) {
      const key = `${r.method} ${r.path}`;
      const shape = `${r.method} ${filled(r.path)}`;
      times.set(shape, (times.get(shape) ?? 0) + 1);
      if (!routeOff(filled(r.path), r.method)) on.add(key);
    }
    assert.deepEqual([...on].filter((k) => !ON.includes(k)).sort(), [], "new routes: list each as off, or as on");
    // two handlers for one address: ours is registered first and answers, upstream's never runs
    assert.deepEqual([...times].filter(([, n]) => n > 1).map(([k]) => k).sort(), [
      "DELETE /api/tasks/x1/comments/x1",
      "GET /api/files",
      "GET /api/files/x1",
      "POST /api/chats/x1/files",
      "POST /api/service/previews/x1", // its size limit, then its own
      "POST /api/service/tasks/x1/files", // ours alone: its limit on the body's size counts as a handler
      "POST /api/tasks/x1/comments",
    ]);
  } finally {
    await h.close();
  }
});

test("a route that is off answers 404 to the owner, whatever is set", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    for (const key of ["auto_approvals_enabled", "web_search_enabled", "browser_enabled"]) setSetting(h.app.db, key, "1");
    for (const r of OFF_ROUTES) {
      const [method, path] = r.startsWith("/") ? ["GET", r] : (r.split(" ") as [string, string]);
      const res = await fetch(h.url + path.replace(/:x/g, "x1"), { method, headers: { cookie: owner.cookie, origin: h.url } });
      assert.equal(res.status, 404, r);
      await res.arrayBuffer();
    }
    for (const way of ["/API/OAuth/google/login", "/api/%6fauth/google/login", "//api//oauth/google/login", "/api/oauth/google/login?x=1"]) assert.equal(routeOff(way), true, way);
    for (const ours of ["/api/chats", "/api/tasks/x1/comments", "/sso", "/auth/google/login", "/api/password-key"]) assert.equal(routeOff(ours, "POST"), false, ours);
  } finally {
    await h.close();
  }
});

test("an agent gets only its own few tools, and can't call another by name", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const designer = await mockAgent(owner, "designer");
    const chat = (await owner.post("/api/chats", { dmAgent: designer.id })).json.chat;
    const ctx = { agent: h.app.svc.agent(designer.id)!, chatId: chat.id, requester: { type: "user", id: "" } };
    const extra = ((h.app.gateway as any).extraCore as { name: string }[]).map((t) => t.name);
    const names = (await h.app.gateway.toolsFor(ctx)).map((t) => t.name);
    for (const n of names) assert.ok(AGENT_TOOLS.includes(n) || extra.includes(n) || /^task_comment/.test(n), `${n} is new: list it in off.ts or leave it off`);
    const never = /browser|web_|email|mail_|telegram|slack|teams|composio|app_|skill|page_|schedule|event|login|handoff|agent_create|agent_update|chat_search|check_?in/;
    assert.deepEqual(names.filter((n) => never.test(n)), []);
    for (const n of ["browser_open", "web_search", "web_read", "email_send", "app_connect", "app_tool_run", "skill_save", "page_create", "schedule_create", "event_create", "handoff", "agent_create", "chat_search"]) assert.equal(toolOff(n), true, n);
  } finally {
    await h.close();
  }
});

test("no page watch: not made, not checked, and one in the database stays still", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const designer = await mockAgent(owner, "designer");
    const chat = (await owner.post("/api/chats", { dmAgent: designer.id })).json.chat;
    const made = await owner.post("/api/triggers", { name: "Watch", chatId: chat.id, agentId: designer.id, prompt: "Tell me", watch: { url: "https://example.com", every: "hour" } });
    assert.equal(made.status, 400);
    assert.throws(() => h.app.triggers.create({ kind: "schedule", name: "Watch", secret: "", schedule: "", filter: {}, chatId: chat.id, agentId: designer.id, prompt: "Tell me", watch: { url: "https://example.com", every: "1h" } }), (e: Error) => e.message === WATCHES_OFF);
    // a plain schedule works as before
    const plain = await owner.post("/api/triggers", { kind: "schedule", name: "Daily", schedule: "0 9 * * *", chatId: chat.id, agentId: designer.id, prompt: "Good morning" });
    assert.equal(plain.status, 200, JSON.stringify(plain.json));
    const tid = plain.json.trigger.id;
    h.app.db.prepare("UPDATE triggers SET watch_url = 'https://example.com', watch_config = '{\"every\":\"hour\"}' WHERE id = ?").run(tid);
    assert.equal((await h.app.triggers.checkWatch(tid)).status, "unchanged");
    assert.throws(() => h.app.triggers.update(tid, { enabled: true }), new RegExp("are off"));
  } finally {
    await h.close();
  }
});

test("\"Work on its own\" stays off, also when the setting says on", async () => {
  const h = await startApp();
  try {
    setAutoApprovalsEnabled(h.app.db, true);
    assert.equal(getAutoApprovalsEnabled(h.app.db), false);
  } finally {
    await h.close();
  }
});

test("the services behind it are not handed to the gateway", async () => {
  const h = await startApp();
  try {
    const g = h.app.gateway as any;
    for (const k of ["web", "browser", "browsers", "mailboxes", "composio", "events", "skills", "setup", "telegram", "chatApps"]) assert.equal(g[k] ?? undefined, undefined, k);
  } finally {
    await h.close();
  }
});
