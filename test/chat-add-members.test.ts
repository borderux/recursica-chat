// SPDX-License-Identifier: AGPL-3.0-only
// Who adds a person or an agent to a chat that exists: anyone in it, whatever their role and whoever
// made it. A guest is a person with the member role, as a short-lived server's setup makes one: the
// same rule in their chats, and nothing outside them. Nobody adds a deactivated person, and no window
// offers one. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { startApp, setupOwner, mockAgent, waitFor, Client, type Harness } from "./helpers.ts";
import { peopleToAdd } from "../web/src/addpeople.ts";

async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const person = async (email: string, name: string) => {
    const r = await owner.post("/api/users", { email, name, password: "example-password-1", role: "member" });
    const c = new Client(h.url);
    assert.equal((await c.post("/api/login", { email, password: "example-password-1" })).status, 200);
    return { c, id: r.json.user.id as string };
  };
  const member = await person("person-a@example.com", "Person A");
  const other = await person("person-b@example.com", "Person B");
  const guest = await person("guest1@example.com", "Guest 1");
  const off = await person("person-c@example.com", "Person C");
  assert.equal((await owner.post(`/api/users/${off.id}/deactivate`, {})).status, 200);
  const designer = await mockAgent(owner, "designer");
  const writer = await mockAgent(owner, "writer");
  // the owner's chat, with Person A and the guest in it
  const chat = (await owner.post("/api/chats", { name: "acme launch", users: [member.id, guest.id] })).json.chat.id as string;
  const add = (c: Client, type: "user" | "agent", id: string, cid = chat) => c.post(`/api/chats/${cid}/members`, { type, id });
  const isIn = (type: "user" | "agent", id: string) => h.app.svc.isMember(chat, type, id);
  return { owner, member, other, guest, off, designer, writer, chat, add, isIn };
}

test("a member who didn't make the chat, with the lowest role, adds a person and an agent", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    assert.equal((await s.add(s.member.c, "user", s.other.id)).status, 200);
    assert.equal((await s.add(s.member.c, "agent", s.designer.id)).status, 200);
    assert.ok(s.isIn("user", s.other.id) && s.isIn("agent", s.designer.id));
    assert.equal((await s.add(s.other.c, "agent", s.writer.id)).status, 200, "the person just added may too");
  } finally {
    await h.close();
  }
});

test("someone outside the chat adds no one, themselves included; signed out, nothing", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    for (const [type, id] of [["user", s.other.id], ["agent", s.designer.id]] as const) {
      assert.equal((await s.add(s.other.c, type, id)).status, 403);
      assert.equal((await s.add(new Client(h.url), type, id)).status, 401);
      assert.ok(!s.isIn(type, id));
    }
  } finally {
    await h.close();
  }
});

test("a guest: adds to the chat they're in, and can't reach another chat, make an account, change a role or make an agent", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    assert.equal((await s.add(s.guest.c, "agent", s.designer.id)).status, 200);
    const elsewhere = (await s.owner.post("/api/chats", { name: "example-app private" })).json.chat.id;
    assert.equal((await s.add(s.guest.c, "user", s.guest.id, elsewhere)).status, 403);
    assert.equal((await s.guest.c.post("/api/users", { email: "person-d@example.com", name: "Person D" })).status, 403);
    assert.equal((await s.guest.c.patch(`/api/users/${s.guest.id}`, { role: "admin" })).status, 403);
    assert.equal((await s.guest.c.post("/api/agents", { name: "Helper", engine: "mock" })).status, 403);
  } finally {
    await h.close();
  }
});

test("a deactivated person: offered in no window, added by no one, to an existing chat or a new one; still removable; back once reactivated", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const offered = async () => peopleToAdd((await s.member.c.get("/api/users")).json.users as any[], [s.member.id]).map((u) => u.id);
    assert.ok(!(await offered()).includes(s.off.id));
    assert.ok(!(await offered()).includes(s.member.id), "nor someone already in the chat");
    assert.ok((await offered()).includes(s.other.id));
    for (const c of [s.owner, s.member.c, s.guest.c]) {
      const r = await s.add(c, "user", s.off.id);
      assert.equal(r.status, 400);
      assert.match(r.json.error, /deactivated/);
      assert.equal((await c.post("/api/chats", { name: "new chat", users: [s.other.id, s.off.id] })).status, 400);
    }
    assert.ok(!s.isIn("user", s.off.id));
    assert.equal((h.app.db.prepare("SELECT COUNT(*) AS n FROM chats WHERE name = 'new chat'").get() as any).n, 0, "no chat half made");

    // in the chat before being deactivated: still removable
    assert.equal((await s.owner.post(`/api/users/${s.guest.id}/deactivate`, {})).status, 200);
    assert.equal((await s.member.c.post(`/api/chats/${s.chat}/members`, { type: "user", id: s.guest.id, remove: true })).status, 200);
    assert.ok(!s.isIn("user", s.guest.id));

    assert.equal((await s.owner.post(`/api/users/${s.off.id}/reactivate`, {})).status, 200);
    assert.ok((await offered()).includes(s.off.id));
    assert.equal((await s.add(s.member.c, "user", s.off.id)).status, 200);
  } finally {
    await h.close();
  }
});

test("a new account: every signed-in person's open page hears of it at once, so its Add a person offers them, and a member adds them", async () => {
  const h = await startApp();
  let ws: WebSocket | undefined;
  try {
    const s = await seed(h);
    ws = new WebSocket(h.url.replace("http", "ws") + "/ws", { headers: { origin: h.url, cookie: s.member.c.cookie } });
    const heard: any[] = [];
    ws.on("message", (m) => heard.push(JSON.parse(String(m))));
    await new Promise((r, j) => (ws!.on("open", r), ws!.on("error", j)));
    // added by the owner, and not yet signed in
    const made = (await s.owner.post("/api/users", { email: "person-d@example.com", name: "Person D", role: "member" })).json.user.id;
    await waitFor(() => heard.some((e) => e.type === "person" && e.userId === made && e.deactivated === false), "the member's page hears of the new person");
    assert.ok(peopleToAdd((await s.member.c.get("/api/users")).json.users as any[], [s.member.id]).some((u) => u.id === made));
    assert.equal((await s.add(s.member.c, "user", made)).status, 200, "someone who hasn't signed in yet can be added");
  } finally {
    ws?.close();
    await h.close();
  }
});
