// SPDX-License-Identifier: AGPL-3.0-only
// Agents' names, mentions and permanent keys (server/src/agentnames.ts, agentkeys.ts): who may rename an
// agent and which names are refused; the mention follows the name at once, in one transaction; an old
// message keeps the agent it named after the name goes to someone else; a running session hears of a
// rename; a key is set once and works wherever a handle does; and a database from before all this opens.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { WebSocket } from "ws";
import { startApp, setupOwner, mockAgent, agentReply, waitFor, Client, type Harness } from "./helpers.ts";
import { openDb } from "../server/src/db.ts";
import { renameAgent, setAgentKey } from "../server/src/agentnames.ts";
import { keyOf } from "../server/src/agentkeys.ts";
import { agentGet, agentSet, manage } from "../server/src/managed.ts";
import { auditPage, cliWho } from "../server/src/auditlog.ts";
import { memberSession } from "../server/src/clisession.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { runningTasks } from "../server/src/gatewayroute.ts";
import { exportWorkspace } from "../server/src/hosting.ts";

/** A signed-in person with a role. */
async function person(h: Harness, owner: Client, who: string, role: string): Promise<Client> {
  const email = `person-${who}@example.com`;
  assert.equal((await owner.post("/api/users", { email, name: `Person ${who.toUpperCase()}`, role: "builder" })).status, 200);
  const c = new Client(h.url);
  c.cookie = `cc_session=${memberSession(h.app.db, email, 5).token}`; // for builders and members only
  if (role === "admin") h.app.db.prepare("UPDATE users SET role = 'admin' WHERE email = ?").run(email);
  return c;
}
const service = (h: Harness, agent: string) => {
  serviceCommand(h.app.db, "service-create", ["example-service"]);
  serviceCommand(h.app.db, "service-drive", ["example-service", agent]);
  const t = serviceCommand(h.app.db, "service-token", ["example-service"]).stdout ?? "";
  return async (method: string, path: string, body?: unknown) => {
    const r = await fetch(h.url + path, {
      method,
      headers: { authorization: `Bearer ${t}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, json: (await r.json()) as any };
  };
};

test("a rename: admins and the owner only, a managed agent too, and every open page hears of it", async () => {
  const h = await startApp();
  let ws: WebSocket | undefined;
  try {
    const owner = await setupOwner(h);
    const admin = await person(h, owner, "a", "admin");
    const builder = await person(h, owner, "b", "builder");
    const a = await mockAgent(owner, "designer");
    manage(h.app.db, "designer", true);
    setAgentKey(h.app.db, "designer", "page-designer"); // a managed agent is renamed only once it has its key
    const writer = await mockAgent(owner, "writer");
    const dm = (await owner.post("/api/chats", { dmAgent: a.id })).json.chat;
    const pair = h.app.svc.agentsChat(a.id, writer.id);
    const events: any[] = [];
    ws = new WebSocket(h.url.replace("http", "ws") + "/ws", { headers: { origin: h.url, cookie: builder.cookie } });
    ws.on("message", (d) => events.push(JSON.parse(String(d))));
    await waitFor(() => events.length, "the socket's hello");

    const no = await builder.patch(`/api/agents/${a.id}`, { name: "Kit" });
    assert.equal(no.status, 403);
    assert.equal(no.json.error, "Only admins can rename an agent");
    assert.equal((await builder.patch(`/api/agents/${writer.id}`, { name: "Writer", roleTitle: "Writes" })).status, 200, "the name it has is no rename");
    assert.equal((await builder.patch(`/api/agents/${writer.id}`, { handle: "scribbler" })).status, 400, "the mention isn't changed on its own");

    const r = await admin.patch(`/api/agents/${a.id}`, { name: "  Kit   Two " });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual([r.json.agent.name, r.json.agent.handle, r.json.agent.email, r.json.agent.managed], ["Kit Two", "kit-two", "kit-two@agents.local", true]);
    const e = await waitFor(() => events.find((x) => x.type === "agent_renamed"), "the rename on an open page");
    assert.deepEqual(e, { type: "agent_renamed", agentId: a.id, name: "Kit Two", handle: "kit-two" });
    assert.equal(h.app.svc.chat(dm.id).name, "Kit Two");
    assert.equal(h.app.svc.chat(pair).name, "Kit Two and Writer");

    const rows = auditPage(h.app.db).entries.filter((x) => x.target.id === a.id && (x.detail.changed as string[]).includes("name"));
    assert.equal(rows.length, 1, "one audit row");
    assert.deepEqual([rows[0].actor.name, rows[0].target.handle], ["Person A", "designer"]);
    assert.deepEqual(rows[0].detail, { changed: ["handle", "name"], values: { handle: { old: "designer", new: "kit-two" }, name: { old: "Designer", new: "Kit Two" } } });

    assert.equal((await owner.patch(`/api/agents/${a.id}`, { name: "Kit" })).status, 200, "the owner too");
    assert.equal((await mockAgent(owner, "kit-two")).handle, "kit-two", "an old mention is free at once");
    assert.equal((await builder.put("/api/me/handle", { handle: "designer" })).status, 200, "for a person too");
  } finally {
    ws?.terminate();
    await h.close();
  }
});

test("an agent a sync manages or a service drives is renamed only once it has its key: the page says why, and nothing changes", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const managedOne = await mockAgent(owner, "designer");
    manage(h.app.db, "designer", true);
    const drivenOne = await mockAgent(owner, "writer");
    service(h, "writer");
    const plain = await mockAgent(owner, "helper");
    const before = auditPage(h.app.db).entries.length;

    // the page knows before anyone tries
    const listed = (await owner.get("/api/agents")).json.agents;
    const why = (id: string) => listed.find((x: any) => x.id === id).renameNeedsKey;
    assert.match(why(managedOne.id), /^@designer has no permanent key yet, and the sync that manages it finds it by this mention/);
    assert.match(why(drivenOne.id), /^@writer has no permanent key yet, and the program that drives it finds it by this mention/);
    assert.equal(why(plain.id), null, "nothing finds this one by its mention");

    for (const [a, handle] of [[managedOne, "designer"], [drivenOne, "writer"]] as const) {
      // a managed agent's job comes from its repository, so only the name is sent to it
      const r = await owner.patch(`/api/agents/${a.id}`, a === managedOne ? { name: "Kit" } : { name: "Kit", roleTitle: "Changed" });
      assert.equal(r.status, 400, JSON.stringify(r.json));
      assert.match(r.json.error, new RegExp(`^@${handle} has no permanent key yet.*Give it its key first`));
      assert.equal(h.app.svc.agent(a.id)!.handle, handle, "the mention stays");
    }
    assert.notEqual(h.app.svc.agent(drivenOne.id)!.roleTitle, "Changed", "and the settings sent with it, all or nothing");
    // the name it has is no rename, so the rest saves
    assert.equal((await owner.patch(`/api/agents/${drivenOne.id}`, { name: h.app.svc.agent(drivenOne.id)!.name, roleTitle: "Kept" })).status, 200);
    assert.equal(auditPage(h.app.db).entries.filter((x) => (x.detail.changed as string[]).includes("name")).length, 0, "no rename recorded");
    assert.ok(auditPage(h.app.db).entries.length >= before);

    // an agent nothing finds by its mention is renamed as before
    assert.equal((await owner.patch(`/api/agents/${plain.id}`, { name: "Aide" })).status, 200);

    // with its key, each is renamed, and the page has nothing to say
    setAgentKey(h.app.db, "designer", "page-designer");
    setAgentKey(h.app.db, "writer", "copy-writer");
    for (const a of [managedOne, drivenOne]) {
      assert.equal((await owner.get(`/api/agents/${a.id}`)).json.agent.renameNeedsKey, null);
    }
    const r1 = await owner.patch(`/api/agents/${managedOne.id}`, { name: "Kit" });
    assert.equal(r1.status, 200, JSON.stringify(r1.json));
    const r2 = await owner.patch(`/api/agents/${drivenOne.id}`, { name: "Author" });
    assert.equal(r2.status, 200, JSON.stringify(r2.json));
    assert.deepEqual([h.app.svc.agent(managedOne.id)!.handle, h.app.svc.agent(drivenOne.id)!.handle], ["kit", "author"]);
  } finally {
    await h.close();
  }
});

test("a name is refused, with the reason, and then nothing changes", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const a = await mockAgent(owner, "designer");
    await mockAgent(owner, "writer", { name: "Wren" });
    await mockAgent(owner, "helper");
    setAgentKey(h.app.db, "helper", "example-agent");
    assert.equal((await owner.put("/api/me/handle", { handle: "casey" })).status, 200);
    const audit = auditPage(h.app.db).entries.length;
    for (const [name, why] of [
      ["3D", /starts with a letter/],
      ["K", /2 to 30/],
      ["***", /starts with a letter/],
      ["x".repeat(31), /2 to 30/],
      ["All", /@all is kept for mentioning every agent/],
      ["Casey", /@casey is a person's username/],
      ["Writer", /@writer is another agent's mention/],
      ["Example agent", /"example-agent" is another agent's permanent key/],
      ["wren", /Another agent is named Wren, so both would be @wren/],
    ] as const) {
      const r = await owner.patch(`/api/agents/${a.id}`, { name, roleTitle: "Changed" });
      assert.equal(r.status, 400, name);
      assert.match(r.json.error, why, name);
    }
    const after = h.app.svc.agent(a.id)!;
    assert.deepEqual([after.name, after.handle, after.roleTitle], ["Designer", "designer", "Tester"], "not even the other fields");
    assert.equal(auditPage(h.app.db).entries.length, audit, "no audit row");
    assert.match((await owner.post("/api/agents", { name: "WREN", handle: "wren-2", engine: "mock", sandbox: "local" })).json.error, /Another agent is named Wren/, "nor for a new agent");
    const two = (await owner.post("/api/agents", { name: "Kit Two", engine: "mock", sandbox: "local" })).json.agent;
    assert.equal(two.handle, "kit-two", "a new agent's mention follows its name");

    // a failure late in the rename undoes all of it
    h.app.db.exec("CREATE TRIGGER no_audit BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT, 'no room'); END;");
    assert.throws(() => renameAgent(h.app.db, a.id, "Kit", cliWho()), /no room/);
    assert.equal(h.app.svc.agent(a.id)!.handle, "designer");
    assert.equal((h.app.db.prepare("SELECT COUNT(*) AS n FROM agent_past_handles").get() as any).n, 0);
  } finally {
    await h.close();
  }
});

test("a task comment keeps the agent its mention named, through renames and after the name goes to another agent", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const a = await mockAgent(owner, "designer");
    const b = await mockAgent(owner, "writer");
    const call = service(h, "writer");
    setAgentKey(h.app.db, "writer", "copy-writer"); // a driven agent is renamed only once it has its key
    const chat = (await owner.post("/api/chats", { name: "Group", agents: [a.id, b.id] })).json.chat;
    const t = h.app.svc.createTask({ chatId: chat.id, title: "Draft the landing page", assigneeType: "agent", assigneeId: b.id, createdBy: a.id });
    const path = `/api/tasks/${t.id}/comments`;
    const post = async (body: string) => (await owner.post(path, { body })).json.comment;
    const stored = async (cid: string) => (await owner.get(path)).json.comments.find((c: any) => c.id === cid);
    const kept = (cid: string) => (h.app.db.prepare("SELECT mentions FROM task_comments WHERE id = ?").get(cid) as any).mentions;
    const reader = h.app.svc.agent(b.id)!;
    const tool = async (name: string, args: Record<string, unknown>) => (await h.app.gateway.call(name, args, { agent: reader, chatId: chat.id, requester: {} } as any)).text;

    const first = await post("@Designer please check the hero, with @nobody");
    assert.deepEqual(first.mentioned, { designer: a.id }, "on the new comment");
    assert.deepEqual(JSON.parse(kept(first.id)), { designer: a.id }, "kept by the agent's id");
    const asked = (await call("POST", `/api/service${path.slice(4)}`, { body: "Should @designer go on?", choices: [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }] })).json.comment;
    assert.deepEqual(asked.mentioned, { designer: a.id }, "a question too");
    assert.doesNotMatch(await tool("task_comments", { task_id: t.id }), /is now/, "nothing to add before a rename");

    await owner.patch(`/api/agents/${a.id}`, { name: "Kit" });
    await owner.patch(`/api/agents/${b.id}`, { name: "Designer" });
    const taken = await post("@designer over to you");
    assert.deepEqual((await stored(first.id)).mentioned, { designer: a.id }, "the first comment still names the first agent");
    assert.equal((await stored(first.id)).body, "@Designer please check the hero, with @nobody", "as typed");
    assert.deepEqual((await stored(asked.id)).mentioned, { designer: a.id });
    assert.deepEqual((await stored(taken.id)).mentioned, { designer: b.id }, "a new one names who has it now");
    const forService = (await call("GET", `/api/service${path.slice(4)}`)).json.comments;
    assert.deepEqual(forService.map((c: any) => c.mentioned), [{ designer: a.id }, { designer: a.id }, { designer: b.id }], "a service gets them");

    // an agent that reads the comments is told who an old mention is now
    const read = await tool("task_comments", { task_id: t.id });
    assert.match(read, /@Designer please check the hero, with @nobody \[@designer is now @kit\]/);
    assert.match(read, /@designer over to you$/m, "a mention that still holds gets no note");

    // a second rename, and a comment with no record, as from before this: by who had the handle then
    await owner.patch(`/api/agents/${a.id}`, { name: "Kit Two" });
    assert.match(await tool("task_comments", { task_id: t.id }), /with @nobody \[@designer is now @kit-two\]/);
    h.app.db.exec("UPDATE task_comments SET mentions = NULL");
    assert.deepEqual((await stored(first.id)).mentioned, { designer: a.id });
    assert.deepEqual((await stored(taken.id)).mentioned, { designer: b.id });

    const plain = await post("no mention");
    assert.equal("mentioned" in plain, false);
    assert.equal(kept(plain.id), null);
    const gone = await post("@kit-two one more thing");
    assert.ok(kept(gone.id));
    assert.equal((await owner.del(`${path}/${gone.id}`)).status, 204);
    assert.equal(kept(gone.id), null, "a deleted comment keeps no mention");
    assert.equal("mentioned" in (await stored(gone.id)), false);
  } finally {
    await h.close();
  }
});

test("an agent that reads the chat's history is told who an old mention is now", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const a = await mockAgent(owner, "designer");
    const chat = (await owner.post("/api/chats", { dmAgent: a.id })).json.chat;
    h.app.svc.insertMessage({ chatId: chat.id, authorType: "system", authorId: "", kind: "system", body: "@designer drew it", meta: {} });
    await owner.patch(`/api/agents/${a.id}`, { name: "Kit" });
    const reader = h.app.svc.agent(a.id)!;
    const read = await h.app.gateway.call("chat_history", {}, { agent: reader, chatId: chat.id, requester: {} } as any);
    assert.match(read.text, /@designer drew it \[@designer is now @kit\]/);
  } finally {
    await h.close();
  }
});

test("mentions after a rename: the new one works at once, the old one reaches nobody or its new owner, and an old message keeps its agent", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const a = await mockAgent(owner, "designer");
    const b = await mockAgent(owner, "writer");
    const chat = (await owner.post("/api/chats", { name: "Group", agents: [a.id, b.id] })).json.chat;
    const say = async (body: string) => (await owner.post(`/api/chats/${chat.id}/messages`, { body })).json.message;
    const reached = (mid: string) => (h.app.db.prepare("SELECT agent_id FROM deliveries WHERE goal_id = ? ORDER BY agent_id").all(mid) as any[]).map((r) => r.agent_id);
    const stored = async (mid: string) => (await owner.get(`/api/chats/${chat.id}/messages`)).json.messages.find((m: any) => m.id === mid);

    const first = await say("@designer hello");
    assert.deepEqual(first.mentioned, { designer: a.id }, "on the live message");
    await agentReply(owner, chat.id, a.id, first.ts);
    await owner.patch(`/api/agents/${a.id}`, { name: "Kit" });
    assert.deepEqual(reached((await say("@designer are you there? @nobody")).id), [], "the old mention reaches nobody");
    const now = await say("@Kit hello");
    assert.deepEqual(reached(now.id), [a.id], "the new one, right after the rename");
    await agentReply(owner, chat.id, a.id, now.ts);

    // the old name goes to another agent
    await owner.patch(`/api/agents/${b.id}`, { name: "Designer" });
    const taken = await say("@designer hello");
    assert.deepEqual(reached(taken.id), [b.id]);
    await agentReply(owner, chat.id, b.id, taken.ts);
    assert.deepEqual((await stored(first.id)).mentioned, { designer: a.id }, "the first message still names the first agent");
    assert.deepEqual((await stored(taken.id)).mentioned, { designer: b.id });
    assert.equal((await stored(first.id)).body, "@designer hello", "as typed");

    // messages with no record, as from before this: by who had the handle then
    const gap = (await owner.get(`/api/chats/${chat.id}/messages`)).json.messages.find((m: any) => m.body.startsWith("@designer are you"));
    h.app.db.exec("DELETE FROM message_mentions");
    assert.deepEqual((await stored(first.id)).mentioned, { designer: a.id });
    assert.deepEqual((await stored(gap.id)).mentioned, {}, "nobody had it then");
    assert.deepEqual((await stored(taken.id)).mentioned, { designer: b.id });
    const plain = await say("no mention");
    assert.equal("mentioned" in plain, false);
    await agentReply(owner, chat.id, b.id, plain.ts); // the last speaker carries on
  } finally {
    await h.close();
  }
});

test("a running session hears of a rename before its next turn, once, and goes on", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const a = await mockAgent(owner, "designer");
    const b = await mockAgent(owner, "writer");
    const chat = (await owner.post("/api/chats", { name: "Group", agents: [a.id, b.id] })).json.chat;
    const worker = h.app.runtime.worker(a.id) as any;
    const prompts: string[] = [];
    const compose = worker.compose.bind(worker);
    worker.compose = (...args: any[]) => {
      const text = compose(...args);
      prompts.push(text);
      return text;
    };
    const ask = async (body: string) => {
      const m = (await owner.post(`/api/chats/${chat.id}/messages`, { body })).json.message;
      await agentReply(owner, chat.id, a.id, m.ts);
      return prompts.at(-1)!;
    };
    const session = () => (h.app.db.prepare("SELECT engine_session_id AS s FROM agent_sessions WHERE agent_id = ?").get(a.id) as any).s;
    assert.match(await ask("@designer hello"), /You are Designer \(@designer\)/);
    const was = session();
    assert.doesNotMatch(await ask("@designer again"), /name has changed|is now/);
    await owner.patch(`/api/agents/${a.id}`, { name: "Kit" });
    await owner.patch(`/api/agents/${b.id}`, { name: "Wren" });
    const told = await ask("@kit hello");
    assert.match(told, /Your name has changed\. You are now Kit \(@kit\), and no longer Designer \(@designer\)\./);
    assert.match(told, /@writer is now Wren\. Mention it as @wren\./);
    assert.equal(session(), was, "the same session");
    assert.doesNotMatch(await ask("@kit again"), /name has changed|is now/, "said once");

    // a turn that failed is told again, and a session from before the told names were kept hears it too
    h.app.db.exec("DELETE FROM agent_told_names");
    const m = (await owner.post(`/api/chats/${chat.id}/messages`, { body: "@kit\n!crash" })).json.message;
    await assert.rejects(agentReply(owner, chat.id, a.id, m.ts), /turn failed/);
    assert.match(prompts.at(-1)!, /Your name has changed\. You are now Kit \(@kit\)\./);
    assert.equal((h.app.db.prepare("SELECT COUNT(*) AS n FROM agent_told_names").get() as any).n, 0);
  } finally {
    await h.close();
  }
});

test("a key: set once, unique, and kept apart from every mention", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const a = await mockAgent(owner, "kit");
    const b = await mockAgent(owner, "writer");
    const db = h.app.db;
    assert.equal(agentGet(db, "kit").key, null);
    for (const [key, why] of [
      ["K", /2 to 37/],
      ["-kit", /2 to 37/],
      ["kit_two", /2 to 37/],
      ["x".repeat(38), /2 to 37/],
      ["all", /kept for mentioning every agent/],
      ["writer", /another agent's mention/],
      [(await owner.get("/api/profiles")).json.profiles[(await owner.get("/api/me")).json.user.id].handle, /a person's username/],
    ] as const)
      assert.throws(() => setAgentKey(db, "kit", key), why, key);
    assert.throws(() => setAgentKey(db, "nobody", "example-agent"), /no agent @nobody/);
    assert.equal(setAgentKey(db, "@Kit", "example-agent"), "set");
    assert.equal(setAgentKey(db, "kit", "example-agent"), "already set");
    assert.equal(setAgentKey(db, "example-agent", "example-agent"), "already set", "found by its key");
    assert.throws(() => setAgentKey(db, "kit", "other-agent"), /has the key example-agent already, and a key never changes/);
    assert.throws(() => setAgentKey(db, "writer", "example-agent"), /another agent's key/);
    assert.equal(setAgentKey(db, "writer", "writer"), "set", "its own mention may be its key");
    assert.deepEqual([agentGet(db, "kit").key, (await owner.get(`/api/agents/${a.id}`)).json.agent.key], ["example-agent", "example-agent"]);

    // whatever code writes it
    assert.throws(() => db.prepare("UPDATE agent_keys SET key = 'x-1' WHERE agent_id = ?").run(a.id), /never changes/);
    assert.throws(() => db.prepare("DELETE FROM agent_keys WHERE agent_id = ?").run(a.id), /never changes/);
    assert.throws(() => db.prepare("INSERT OR REPLACE INTO agent_keys(agent_id, key, set_at) VALUES(?, 'x-1', 1)").run(a.id), /never changes/);
    assert.throws(() => db.prepare("UPDATE agents SET handle = 'example-agent' WHERE id = ?").run(b.id), /another agent's key/);
    assert.throws(() => db.prepare("UPDATE user_handles SET handle = 'example-agent'").run(), /an agent's key/);
    assert.match((await owner.put("/api/me/handle", { handle: "example-agent" })).json.error, /taken/);
    assert.match((await owner.post("/api/agents", { name: "New", handle: "example-agent", engine: "mock", sandbox: "local" })).json.error, /taken/);

    // a deleted agent's key is free again, like its handle
    assert.equal((await owner.del(`/api/agents/${a.id}`)).status, 200);
    assert.equal(h.app.svc.agent("example-agent"), undefined);
    const next = await mockAgent(owner, "kit");
    assert.equal(setAgentKey(db, "kit", "example-agent"), "set");
    assert.equal(h.app.svc.agent("example-agent")!.id, next.id);
  } finally {
    await h.close();
  }
});

test("a key works wherever a handle does, also after a rename: the CLI's functions, the API, the tools and the gateway's route", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const a = await mockAgent(owner, "designer");
    const b = await mockAgent(owner, "writer");
    const db = h.app.db;
    setAgentKey(db, "designer", "example-agent");
    await owner.patch("/api/agents/example-agent", { name: "Kit" });
    assert.equal((await owner.get("/api/agents/example-agent")).json.agent.handle, "kit");
    assert.equal(manage(db, "example-agent", true), "managed");
    assert.equal(agentGet(db, "@example-agent").name, "Kit");
    assert.deepEqual(agentSet(db, "example-agent", { roleTitle: "Draws" }), ["roleTitle"]);
    serviceCommand(db, "service-create", ["example-service"]);
    serviceCommand(db, "service-drive", ["example-service", "example-agent"]);
    assert.match(serviceCommand(db, "service-undrive", ["example-agent"]).stderr ?? "", /answers for itself/);

    const chat = (await owner.post("/api/chats", { name: "Group", agents: [a.id, b.id] })).json.chat;
    const m = (await owner.post(`/api/chats/${chat.id}/messages`, { body: '@writer\n!tool task_create {"title": "Draft", "assignee": "example-agent"}' })).json.message;
    await agentReply(owner, chat.id, b.id, m.ts);
    assert.equal(h.app.svc.tasks(chat.id)[0].assigneeId, a.id);
    const slow = (await owner.post(`/api/chats/${chat.id}/messages`, { body: "@kit\n!slow 1500" })).json.message;
    await waitFor(() => runningTasks(h.app, "example-agent").length, "its running task, by key");
    assert.deepEqual(runningTasks(h.app, "kit"), runningTasks(h.app, "example-agent"));
    assert.deepEqual(runningTasks(h.app, a.id), [], "never by id");
    await agentReply(owner, chat.id, a.id, slow.ts);
  } finally {
    await h.close();
  }
});

test("agent-set and the name: only while the agent isn't managed yet, and its mention follows even the name it has", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    await mockAgent(owner, "kit-from-form", { name: "Kit" });
    await mockAgent(owner, "writer");
    const db = h.app.db;
    assert.throws(() => agentSet(db, "kit-from-form", { name: "Kit", autonomy: "ask" }), /not managed\. Mark it first/, "the name alone");
    assert.deepEqual(agentSet(db, "kit-from-form", { name: "Kit" }, { check: true }), ["name"]);
    assert.equal(agentGet(db, "kit-from-form").handle, "kit-from-form", "--check changes nothing");
    assert.throws(() => agentSet(db, "kit-from-form", { name: "Writer" }), /another agent's mention|Another agent is named/);
    assert.deepEqual(agentSet(db, "kit-from-form", { name: "Kit" }), ["name"], "the same name, with another handle");
    assert.equal(agentGet(db, "kit").handle, "kit");
    assert.deepEqual(agentSet(db, "kit", { name: "Kit" }), [], "nothing left to change");
    assert.deepEqual(agentSet(db, "kit", { name: "Ada" }), ["name"]);

    manage(db, "ada", true);
    const said: string[] = [];
    assert.deepEqual(agentSet(db, "ada", { name: "Other", autonomy: "ask" }, { say: (l) => said.push(l) }), ["autonomy"], "the rest is set");
    assert.deepEqual([agentGet(db, "ada").name, agentGet(db, "ada").handle], ["Ada", "ada"]);
    assert.equal(said.length, 1);
    assert.match(said[0], /is managed, so its name was left as it is/);
  } finally {
    await h.close();
  }
});

test("the agent-key command: root only", { skip: process.getuid?.() === 0 ? "running as root" : false }, async () => {
  const h = await startApp();
  try {
    await mockAgent(await setupOwner(h), "designer");
    const env = { ...process.env, CIRCLECHAT_DATA: h.dir, CIRCLECHAT_MASTER_KEY: (h.app.cfg as any).masterKey };
    const r = spawnSync("node", [join(import.meta.dirname, "..", "server", "src", "cli.ts"), "agent-key", "designer", "example-agent"], { env, encoding: "utf8" });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /only root may run this: use sudo/);
    assert.equal(keyOf(h.app.db, h.app.svc.agent("designer")!.id), null);
  } finally {
    await h.close();
  }
});

test("what a service gets: each agent's id, key, handle and name, on its routes, requests, replies and chats", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const a = await mockAgent(owner, "designer");
    const b = await mockAgent(owner, "writer");
    setAgentKey(h.app.db, "designer", "example-agent");
    const call = service(h, "designer");
    await owner.patch(`/api/agents/${a.id}`, { name: "Kit" });
    const mine = { id: a.id, key: "example-agent", handle: "kit", name: "Kit" };
    const other = { id: b.id, key: null, handle: "writer", name: "Writer" };
    assert.deepEqual((await call("GET", "/api/service/agents")).json.agents, [mine]);
    const me = (await call("GET", "/api/service/me")).json.service;
    assert.deepEqual([me.agents, me.agentList], [["kit"], [mine]]);

    const chat = (await owner.post("/api/chats", { name: "Group", agents: [a.id, b.id] })).json.chat;
    const elsewhere = (await owner.post("/api/chats", { name: "Elsewhere", agents: [b.id] })).json.chat;
    const who = Object.values((await owner.get("/api/profiles")).json.profiles)[0] as any;
    const person = { type: "user", handle: who.handle, name: "Tash" };
    const members = (c: any) => c.members.sort((x: any, y: any) => String(x.handle).localeCompare(y.handle));
    const want = members({ members: [person, { type: "agent", ...mine }, { type: "agent", ...other }] });
    const chats = (await call("GET", "/api/service/chats")).json.chats;
    assert.deepEqual(chats.map((c: any) => c.id), [chat.id], "only the chats its agents are in");
    assert.deepEqual(members(chats[0]), want);
    assert.deepEqual(members((await call("GET", `/api/service/chats/${chat.id}`)).json.chat), want);
    assert.equal((await call("GET", `/api/service/chats/${elsewhere.id}`)).status, 404);

    // a person's request, and another agent's
    await owner.post(`/api/chats/${chat.id}/messages`, { body: "@kit please draw" });
    h.app.svc.post({ chatId: chat.id, authorType: "agent", authorId: b.id, body: "@kit please check" });
    const requests = (await call("GET", "/api/service/requests")).json.requests;
    assert.equal(requests.length, 2);
    for (const r of requests) assert.deepEqual([r.agent, r.agentId, r.agentKey], ["kit", a.id, "example-agent"]);
    assert.equal("agentId" in requests[0].from, false, "a person's entry is as before");
    assert.deepEqual([requests[1].from.handle, requests[1].from.agentId, requests[1].from.agentKey], ["writer", b.id, null]);

    // the key where a handle goes, and the reply to a private instruction
    const sent = await call("POST", `/api/service/chats/${chat.id}/messages`, { agent: "example-agent", text: "!say done", private: true, note: "Starting." });
    assert.equal(sent.status, 200, JSON.stringify(sent.json));
    const reply = await waitFor(async () => (await call("GET", `/api/service/deliveries/${sent.json.delivery.id}/reply`)).json.reply, "the private reply");
    assert.deepEqual([reply.agent, reply.agentId, reply.agentKey, reply.body], ["kit", a.id, "example-agent", "done"]);
    assert.equal((await call("POST", `/api/service/agents/example-agent/activity`, { chatId: chat.id, text: "Reading" })).status, 200);
    const task = h.app.svc.createTask({ chatId: chat.id, title: "Draw", assigneeType: "", assigneeId: "", createdBy: a.id });
    assert.equal((await call("PATCH", `/api/service/tasks/${task.id}`, { assignee: "example-agent" })).json.task.assigneeId, a.id);

    // the note is still the agent's after another rename
    await owner.patch(`/api/agents/${a.id}`, { name: "Ada" });
    const note = h.app.svc.messages(chat.id).find((m) => (m.kind as string) === "service")!;
    assert.deepEqual([note.meta.agent, note.mentioned], ["kit", { kit: a.id }]);
  } finally {
    await h.close();
  }
});

test("the export holds the keys, past handles and mentions; deleting the workspace empties them", async () => {
  const h = await startApp();
  const dir = mkdtempSync(join(tmpdir(), "cc-names-"));
  try {
    const owner = await setupOwner(h);
    const a = await mockAgent(owner, "designer");
    setAgentKey(h.app.db, "designer", "example-agent");
    await owner.patch(`/api/agents/${a.id}`, { name: "Kit" });
    const out = await exportWorkspace(h.app);
    const tar = spawnSync("tar", ["-xzf", "-", "-C", dir], { input: Buffer.from(await new Response(out.stream).arrayBuffer()) });
    assert.equal(tar.status, 0);
    const { readFileSync } = await import("node:fs");
    const { tables } = JSON.parse(readFileSync(join(dir, "circlechat-export", "workspace.json"), "utf8"));
    assert.equal(tables.agent_keys[0].key, "example-agent");
    assert.equal(tables.agent_past_handles[0].handle, "designer");
    assert.deepEqual(tables.message_mentions, []);
    assert.equal((await owner.post("/api/workspace/delete", { confirm: "Lumen", password: "correct horse battery" })).status, 200);
    for (const t of ["agent_keys", "agent_past_handles", "message_mentions", "agent_told_names"]) assert.equal((h.app.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as any).n, 0, t);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await h.close();
  }
});

test("a database from before keys opens with every row kept, its agents keep their handles, and its old messages name their agents", () => {
  const dir = mkdtempSync(join(tmpdir(), "cc-names-"));
  const path = join(dir, "circlechat.db");
  try {
    const made = openDb(path);
    const at = Date.now() - 60_000;
    made.prepare("INSERT INTO agents(id, handle, name, engine, created_at) VALUES('a_1', 'designer', 'Kit', 'mock', ?)").run(at);
    made.exec("INSERT INTO chats(id, kind, name, created_at) VALUES('c_1', 'group', 'Group', 1)");
    const say = made.prepare("INSERT INTO messages(id, chat_id, author_type, body, ts) VALUES(?, 'c_1', 'user', '@designer hello', ?)");
    say.run("m_0", at - 1000);
    say.run("m_1", at + 1000);
    made.close();
    // as that version left it: no table and no trigger of these
    const old = new DatabaseSync(path);
    for (const r of old.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND (name LIKE 'agent%' OR name LIKE 'user_handle%')").all() as any[]) old.exec(`DROP TRIGGER ${r.name}`);
    for (const t of ["agent_keys", "agent_past_handles", "message_mentions", "agent_told_names"]) old.exec(`DROP TABLE ${t}`);
    old.close();

    const agents = "SELECT * FROM agents";
    const db = openDb(path);
    assert.equal((db.prepare(agents).get() as any).handle, "designer", "a handle that doesn't match the name stays");
    assert.equal(renameAgent(db, "a_1", "Kit", cliWho()), false, "and the same name is no rename");
    assert.equal(setAgentKey(db, "designer", "example-agent"), "set");
    assert.equal(renameAgent(db, "a_1", "Wren", cliWho()), true);
    db.close();
    const again = openDb(path); // a second start changes nothing
    assert.equal(keyOf(again, "a_1"), "example-agent");
    const past = again.prepare("SELECT handle, from_at, until_at FROM agent_past_handles").all() as any[];
    assert.equal(past.length, 1);
    assert.deepEqual([past[0].handle, past[0].from_at], ["designer", at]);
    assert.ok(Math.abs(past[0].until_at - Date.now()) < 60_000, "in milliseconds, as every date here");
    again.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
