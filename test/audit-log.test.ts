// SPDX-License-Identifier: AGPL-3.0-only
// The audit log (server/src/auditlog.ts): each member removed, chat archived, agent deleted, role
// changed and agent setting changed adds one row with who, what, the target's name at the time, and
// when. A refused or empty change adds none. Only admins read it. Nothing changes or deletes a row,
// and deleting a person or an agent keeps theirs. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, Client, type Harness } from "./helpers.ts";
import { deletePerson } from "../server/src/deleteperson.ts";
import { agentSet, manage } from "../server/src/managed.ts";
import { useWorkRoles } from "../server/src/workroles.ts";
import { auditPage, cliWho, settingsDetail } from "../server/src/auditlog.ts";

const PASSWORD = "example-password-1";

async function person(h: Harness, owner: Client, name: string, email: string, role = "member"): Promise<{ c: Client; id: string }> {
  const r = await owner.post("/api/users", { email, name, password: PASSWORD, role });
  assert.equal(r.status, 200);
  const c = new Client(h.url);
  assert.equal((await c.post("/api/login", { email, password: PASSWORD })).status, 200);
  return { c, id: r.json.user.id };
}

const ownerId = (h: Harness) => (h.app.db.prepare("SELECT id FROM users WHERE role = 'owner'").get() as any).id;
const all = (h: Harness) => auditPage(h.app.db, 0, 200).entries.reverse();
const count = (h: Harness) => Number((h.app.db.prepare("SELECT COUNT(*) AS n FROM audit_log").get() as any).n);
const brief = (e: any) => ({ event: e.event, actor: e.actor.id, target: e.target.id, detail: e.detail });

test("members removed from a chat, deactivated and reactivated: one row each, with names at the time", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const a = await person(h, owner, "Person A", "person-a@example.com");
    const b = await person(h, owner, "Person B", "person-b@example.com");
    const designer = await mockAgent(owner, "designer");
    const chat = (await a.c.post("/api/chats", { name: "acme launch", users: [b.id], agents: [designer.id] })).json.chat;
    const before = Date.now();

    assert.equal((await a.c.post(`/api/chats/${chat.id}/members`, { type: "user", id: b.id, remove: true })).status, 200);
    assert.equal((await a.c.post(`/api/chats/${chat.id}/members`, { type: "user", id: b.id, remove: true })).status, 200, "already out");
    assert.equal((await a.c.post(`/api/chats/${chat.id}/members`, { type: "agent", id: designer.id, remove: true })).status, 200);
    assert.equal((await a.c.post(`/api/chats/${chat.id}/members`, { type: "user", id: b.id })).status, 200, "adding records nothing");

    assert.equal((await a.c.post(`/api/users/${b.id}/deactivate`, {})).status, 403, "a member can't: nothing recorded");
    assert.equal((await owner.post(`/api/users/${b.id}/deactivate`, {})).status, 200);
    assert.equal((await owner.post(`/api/users/${b.id}/deactivate`, {})).status, 200, "already off");
    assert.equal((await owner.post(`/api/users/${b.id}/reactivate`, {})).status, 200);

    const rows = all(h);
    assert.deepEqual(rows.map(brief), [
      { event: "member_removed_from_chat", actor: a.id, target: b.id, detail: { chat: { id: chat.id, name: "acme launch" } } },
      { event: "member_removed_from_chat", actor: a.id, target: designer.id, detail: { chat: { id: chat.id, name: "acme launch" } } },
      { event: "member_deactivated", actor: ownerId(h), target: b.id, detail: {} },
      { event: "member_reactivated", actor: ownerId(h), target: b.id, detail: {} },
    ]);
    assert.deepEqual({ ...rows[0].actor, handle: "" }, { type: "user", id: a.id, name: "Person A", handle: "" });
    assert.ok(rows[0].actor.handle, "the actor's username");
    assert.deepEqual(rows[1].target, { type: "agent", id: designer.id, name: "Designer", handle: "designer" });
    assert.ok(rows.every((r) => r.at >= before && r.at <= Date.now()), "when");
  } finally {
    await h.close();
  }
});

test("roles: the access role and work roles, old and new; an unchanged or refused change records nothing", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const a = await person(h, owner, "Person A", "person-a@example.com");
    useWorkRoles(h.app.db, { roles: ["Reviewer", "Approver"], newPeople: [] });

    assert.equal((await a.c.patch(`/api/users/${a.id}`, { role: "admin" })).status, 403);
    assert.equal((await owner.patch(`/api/users/${a.id}`, { role: "builder" })).status, 200);
    assert.equal((await owner.patch(`/api/users/${a.id}`, { role: "builder" })).status, 200, "the same role");
    assert.equal((await owner.patch(`/api/users/${ownerId(h)}`, { role: "member" })).status, 400, "the owner's role");
    assert.equal((await owner.put(`/api/users/${a.id}/work-roles`, { workRoles: ["Reviewer"] })).status, 200);
    assert.equal((await owner.put(`/api/users/${a.id}/work-roles`, { workRoles: ["reviewer"] })).status, 200, "the same roles");
    assert.equal((await owner.put(`/api/users/${a.id}/work-roles`, { workRoles: ["Nobody"] })).status, 400);
    assert.equal((await owner.put(`/api/users/${a.id}/work-roles`, { workRoles: ["Approver", "Reviewer"] })).status, 200);

    assert.deepEqual(all(h).map(brief), [
      { event: "role_changed", actor: ownerId(h), target: a.id, detail: { old: "member", new: "builder" } },
      { event: "work_roles_changed", actor: ownerId(h), target: a.id, detail: { old: [], new: ["Reviewer"] } },
      { event: "work_roles_changed", actor: ownerId(h), target: a.id, detail: { old: ["Reviewer"], new: ["Reviewer", "Approver"] } },
    ]);
  } finally {
    await h.close();
  }
});

test("agent settings changed and agent deleted: values for plain settings, a fingerprint for the instructions", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const designer = await mockAgent(owner, "designer", { instructions: "Draw the example-app screens." });
    const a = await person(h, owner, "Person A", "person-a@example.com");

    assert.equal((await a.c.patch(`/api/agents/${designer.id}`, { model: "example-model" })).status, 403, "a member can't");
    assert.equal((await owner.patch(`/api/agents/${designer.id}`, { roleTitle: "Tester" })).status, 200, "unchanged");
    const r = await owner.patch(`/api/agents/${designer.id}`, { name: "Drafter", budgetCents: 500, instructions: "Draw the acme screens." });
    assert.equal(r.status, 200);
    assert.equal((await a.c.del(`/api/agents/${designer.id}`)).status, 403);
    assert.equal((await owner.del(`/api/agents/${designer.id}`)).status, 200);

    const rows = all(h);
    assert.deepEqual(
      rows.map((e) => e.event),
      ["agent_settings_changed", "agent_deleted"],
    );
    const d = rows[0].detail as any;
    assert.deepEqual(d.changed, ["budgetCents", "handle", "instructions", "name"]);
    assert.deepEqual(d.values.name, { old: "Designer", new: "Drafter" });
    assert.deepEqual(d.values.budgetCents, { old: 0, new: 500 });
    assert.equal(d.values.instructions.old.length, "Draw the example-app screens.".length);
    assert.match(d.values.instructions.new.sha256, /^[0-9a-f]{64}$/);
    const text = JSON.stringify(rows);
    assert.equal(text.includes("Draw the"), false, "never the instructions' text");
    assert.deepEqual(rows[1].target, { type: "agent", id: designer.id, name: "Drafter", handle: "drafter" }, "the handle before the route freed it");
  } finally {
    await h.close();
  }
});

test("a chat archived and restored; the CLI's delete-person, manage and agent-set; deleting keeps the rows", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const a = await person(h, owner, "Person A", "person-a@example.com");
    const designer = await mockAgent(owner, "designer");
    const chat = (await owner.post("/api/chats", { name: "acme launch", users: [a.id] })).json.chat;
    assert.equal((await a.c.post(`/api/chats/${chat.id}/archive`, {})).status, 200);
    assert.equal((await a.c.post(`/api/chats/${chat.id}/archive`, {})).status, 200, "already archived");
    assert.equal((await owner.post(`/api/chats/${chat.id}/restore`, {})).status, 200);
    assert.equal((await owner.post(`/api/chats/${chat.id}/members`, { type: "user", id: a.id, remove: true })).status, 200);

    const db = h.app.db;
    assert.equal(manage(db, "designer", true), "managed");
    agentSet(db, "designer", { model: "example-model" }, { check: true });
    agentSet(db, "designer", { model: "example-model", instructions: "Draw.", starters: ["Draw a [screen]"] });
    agentSet(db, "designer", { model: "example-model" }, {});

    assert.equal((await owner.post(`/api/users/${a.id}/deactivate`, {})).status, 200);
    deletePerson(db, "person-a@example.com");

    const cli = cliWho();
    const rows = all(h);
    assert.deepEqual(
      rows.map((e) => [e.event, e.actor.type, e.target.id]),
      [
        ["chat_archived", "user", chat.id],
        ["chat_restored", "user", chat.id],
        ["member_removed_from_chat", "user", a.id],
        ["agent_settings_changed", "cli", designer.id],
        ["agent_settings_changed", "cli", designer.id],
        ["member_deactivated", "user", a.id],
        ["member_deleted", "cli", a.id],
      ],
    );
    assert.equal(rows[0].actor.name, "Person A");
    assert.deepEqual(rows[3].detail, { changed: ["managed"], values: { managed: { old: false, new: true } } });
    assert.deepEqual((rows[4].detail as any).changed, ["instructions", "model", "starters"]);
    assert.deepEqual((rows[4].detail as any).values.starters, { old: [], new: ["Draw a [screen]"] });
    assert.deepEqual(rows[6].actor, { type: "cli", id: cli.id, name: "server command line", handle: "" });
    assert.equal(rows[6].target.name, "Person A", "the name, after the account is gone");
    assert.match(JSON.stringify(rows[6].detail), /account/);

    // a deleted person's rows stay, as the rows naming them as the one who acted
    assert.equal(db.prepare("SELECT 1 FROM users WHERE id = ?").get(a.id), undefined);
    assert.equal(rows.filter((e) => e.actor.id === a.id || e.target.id === a.id).length, 4);
  } finally {
    await h.close();
  }
});

test("append-only: no update, no delete while the workspace has people; only admins read it, newest first, in pages", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const a = await person(h, owner, "Person A", "person-a@example.com");
    for (const role of ["builder", "member", "builder"]) assert.equal((await owner.patch(`/api/users/${a.id}`, { role })).status, 200);
    const db = h.app.db;
    assert.throws(() => db.prepare("UPDATE audit_log SET actor_name = 'someone else'").run(), /append-only/);
    assert.throws(() => db.prepare("DELETE FROM audit_log").run(), /append-only/);
    assert.equal(count(h), 3);
    for (const fk of db.prepare("PRAGMA foreign_key_list(audit_log)").all()) assert.fail(`a foreign key: ${JSON.stringify(fk)}`);

    assert.equal((await a.c.get("/api/audit")).status, 403);
    const p1 = (await owner.get("/api/audit?limit=2")).json;
    assert.deepEqual(
      p1.entries.map((e: any) => e.detail.new),
      ["builder", "member"],
    );
    const p2 = (await owner.get(`/api/audit?limit=2&before=${p1.next}`)).json;
    assert.deepEqual(
      p2.entries.map((e: any) => e.detail.new),
      ["builder"],
    );
    assert.equal(p2.next, null);
  } finally {
    await h.close();
  }
});

test("the hosted workspace delete still empties every table, the audit log too", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const a = await person(h, owner, "Person A", "person-a@example.com");
    assert.equal((await owner.patch(`/api/users/${a.id}`, { role: "builder" })).status, 200);
    assert.equal(count(h), 1);
    const r = await owner.post("/api/workspace/delete", { confirm: "Lumen", password: "correct horse battery" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(count(h), 0);
  } finally {
    await h.close();
  }
});

test("settingsDetail: a setting outside the plain list shows by name only", () => {
  assert.deepEqual(settingsDetail({ model: "a", apiKey: "old-value" }, { model: "b", apiKey: "new-value" }), {
    changed: ["apiKey", "model"],
    values: { model: { old: "a", new: "b" } },
  });
  assert.equal(settingsDetail({ model: "a" }, { model: "a" }), null);
});
