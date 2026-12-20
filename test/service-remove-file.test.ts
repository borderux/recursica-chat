// SPDX-License-Identifier: AGPL-3.0-only
// A person's upload removed by the service that drives the agent it was sent to
// (server/src/serviceremovefile.ts): the file goes as its uploader's delete takes it, and the message
// keeps a marker with the service's note. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { startApp, setupOwner, mockAgent, Client, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";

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

const upload = async (h: Harness, c: Client, chatId: string, body: string, name = "notes.txt") => {
  const form = new FormData();
  form.append("body", body);
  form.append("file", new Blob([new Uint8Array(Buffer.from("Researcher: Hello.\nParticipant: Hi."))]), name);
  const r = await fetch(`${h.url}/api/chats/${chatId}/files`, { method: "POST", headers: { origin: h.url, cookie: c.cookie }, body: form });
  return (await r.json()) as any;
};

async function seed(h: Harness) {
  const owner = await setupOwner(h);
  assert.equal((await owner.post("/api/users", { email: "person-a@example.com", name: "Person A", password: "example-password-1", role: "member" })).status, 200);
  const a = new Client(h.url);
  assert.equal((await a.post("/api/login", { email: "person-a@example.com", password: "example-password-1" })).status, 200);
  const analyst = await mockAgent(owner, "analyst");
  const writer = await mockAgent(owner, "writer");
  await mockAgent(owner, "away");
  const db = h.app.db;
  serviceCommand(db, "service-create", ["example-service"]);
  serviceCommand(db, "service-drive", ["example-service", "analyst"]);
  serviceCommand(db, "service-drive", ["example-service", "away"]);
  const service = svcCall(h, serviceCommand(db, "service-token", ["example-service"]).stdout ?? "");
  const chat = (await a.post("/api/chats", { name: "acme research", agents: [analyst.id, writer.id] })).json.chat;
  const elsewhere = (await owner.post("/api/chats", { name: "Elsewhere", agents: [writer.id] })).json.chat;
  return { owner, a, service, chat, elsewhere, analyst };
}

test("a service removes a person's upload: the file, its bytes and text go, and the message keeps a note where it was", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const up = await upload(h, s.a, s.chat.id, "@analyst a note for the team");
    const file = up.files[0];
    const bytes = join(h.app.cfg.dataDir, "files", file.id);
    assert.ok(existsSync(bytes));
    const events: any[] = [];
    h.app.bus.on("event", (e: any) => e.type === "message_updated" && events.push(e));
    const r = await s.service("POST", `/api/service/files/${file.id}/remove`, { agent: "analyst", note: "This file was removed after 7 days." });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.removed, { id: file.id, name: "notes.txt", size: file.size });
    assert.equal(h.app.db.prepare("SELECT COUNT(*) AS n FROM files WHERE id = ?").get(file.id)!.n, 0);
    assert.equal(existsSync(bytes), false);
    const m = h.app.svc.message(up.message.id)!;
    assert.deepEqual(m.meta.files, []);
    assert.equal(m.meta.removedFiles.length, 1);
    // the marker keeps no name: a name can hold a person's name
    assert.deepEqual({ ...m.meta.removedFiles[0], at: 0 }, { id: file.id, note: "This file was removed after 7 days.", agentId: s.analyst.id, at: 0 });
    assert.ok(!JSON.stringify(m.meta).includes("notes.txt"), "the name is nowhere on the message");
    assert.equal(events.at(-1).message.meta.removedFiles[0].note, "This file was removed after 7 days.");
    // a file already removed is gone
    assert.equal((await s.service("POST", `/api/service/files/${file.id}/remove`, { agent: "analyst", note: "Again." })).status, 404);
    // the features answer says the route is there
    assert.equal((await s.service("GET", "/api/service/features")).json.removeFiles, true);
  } finally {
    await h.app.uploads.idle();
    await h.close();
  }
});

test("removing is refused for a chat the service can't see, an agent it doesn't drive or that isn't there, an agent's file, and a bad note; a person can't call it", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const up = await upload(h, s.a, s.chat.id, "@analyst a note");
    const file = up.files[0];
    // a person's upload in a chat the service's agents aren't in (a row of its own: no message is posted there)
    const other = { id: "f_elsewhere" };
    h.app.db.prepare("INSERT INTO files (id, chat_id, message_id, task_id, agent_id, name, size, sha256, created_at, user_id, uploader_type, uploader_id, mime) VALUES (?, ?, NULL, '', '', 'other.txt', 1, '', 0, 'u_x', 'user', 'u_x', 'text/plain')").run(other.id, s.elsewhere.id);
    const path = `/api/service/files/${file.id}/remove`;
    const note = "Saved to the research repo, so it was removed here.";
    assert.equal((await s.service("POST", `/api/service/files/${other.id}/remove`, { agent: "analyst", note })).status, 404);
    assert.equal((await s.service("POST", `/api/service/files/nope/remove`, { agent: "analyst", note })).status, 404);
    assert.equal((await s.service("POST", path, { agent: "writer", note })).status, 403);
    assert.equal((await s.service("POST", path, { agent: "away", note })).status, 409);
    for (const bad of ["", " ", "x".repeat(201), "two\nlines", 7]) assert.equal((await s.service("POST", path, { agent: "analyst", note: bad })).status, 400, JSON.stringify(bad));
    assert.equal((await s.service("POST", path, "not json")).status, 400);
    // an agent's own file on a message isn't a person's upload
    const agentFile = "f_agentfile";
    h.app.db.prepare("INSERT INTO files (id, chat_id, message_id, task_id, agent_id, name, size, sha256, created_at, user_id, uploader_type, uploader_id, mime) VALUES (?, ?, ?, '', ?, 'out.txt', 1, '', 0, '', 'agent', ?, 'text/plain')").run(agentFile, s.chat.id, up.message.id, s.analyst.id, s.analyst.id);
    assert.equal((await s.service("POST", `/api/service/files/${agentFile}/remove`, { agent: "analyst", note })).status, 409);
    // a person's own session is refused on the service route
    const r = await fetch(`${h.url}${path}`, { method: "POST", headers: { origin: h.url, cookie: s.a.cookie, "content-type": "application/json" }, body: JSON.stringify({ agent: "analyst", note }) });
    assert.equal(r.status, 403);
    // nothing was removed
    assert.equal(h.app.db.prepare("SELECT COUNT(*) AS n FROM files WHERE id = ?").get(file.id)!.n, 1);
  } finally {
    await h.app.uploads.idle();
    await h.close();
  }
});

// A person's message and upload in the two-agent chat, as rows of their own: a mention of the other
// agent (not driven here) would otherwise start its turn.
function sentTo(h: Harness, chatId: string, userId: string, id: string, body: string) {
  const db = h.app.db;
  db.prepare("INSERT INTO messages (id, chat_id, author_type, author_id, kind, body, meta, ts) VALUES (?, ?, 'user', ?, 'text', ?, '{}', ?)").run(`m_${id}`, chatId, userId, body, Date.now());
  db.prepare("INSERT INTO files (id, chat_id, message_id, task_id, agent_id, name, size, sha256, created_at, user_id, uploader_type, uploader_id, mime) VALUES (?, ?, ?, '', '', 'Person A interview.txt', 1, '', 0, ?, 'user', ?, 'text/plain')").run(`f_${id}`, chatId, `m_${id}`, userId, userId);
  return `/api/service/files/f_${id}/remove`;
}

test("a file sent to the other agent in the chat, or to no agent, can't be removed by this agent's service", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const userId = (h.app.db.prepare("SELECT id FROM users WHERE email = ?").get("person-a@example.com") as { id: string }).id;
    const note = "Saved to the research repo, so it was removed here.";
    // the message mentions @writer only: the file was sent to the other agent
    const toWriter = sentTo(h, s.chat.id, userId, "to_writer", "@writer please look at this");
    const r1 = await s.service("POST", toWriter, { agent: "analyst", note });
    assert.equal(r1.status, 403, JSON.stringify(r1.json));
    assert.match(r1.json.error, /wasn't sent to @analyst/);
    // the message mentions no agent, in a group chat
    const toNobody = sentTo(h, s.chat.id, userId, "to_nobody", "for the team");
    assert.equal((await s.service("POST", toNobody, { agent: "analyst", note })).status, 403);
    // neither file was removed
    assert.equal(h.app.db.prepare("SELECT COUNT(*) AS n FROM files WHERE id IN ('f_to_writer', 'f_to_nobody')").get()!.n, 2);
    // the same message naming @analyst too: removed
    const both = sentTo(h, s.chat.id, userId, "to_both", "@writer and @analyst, both of you");
    assert.equal((await s.service("POST", both, { agent: "analyst", note })).status, 200);
  } finally {
    await h.app.uploads.idle();
    await h.close();
  }
});

test("in a direct message with the agent, a file with no mention was sent to it, and is removed", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const dm = (await s.a.post("/api/chats", { dmAgent: s.analyst.id })).json.chat;
    const up = await upload(h, s.a, dm.id, "here it is");
    const r = await s.service("POST", `/api/service/files/${up.files[0].id}/remove`, { agent: "analyst", note: "This file was removed after 7 days." });
    assert.equal(r.status, 200, JSON.stringify(r.json));
  } finally {
    await h.app.uploads.idle();
    await h.close();
  }
});
