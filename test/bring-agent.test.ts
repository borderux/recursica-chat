// SPDX-License-Identifier: AGPL-3.0-only
// One agent brings one other into a chat, for work a person asked for (server/src/bringagent.ts): only the
// pair root allowed, only from its own open task that a person's message started, and never again after a
// person undid it or took that agent out. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { startApp, setupOwner, mockAgent, Client, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { bringCommand } from "../server/src/bringagent.ts";
import { setAgentKey } from "../server/src/agentnames.ts";

async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const designer = await mockAgent(owner, "designer");
  const reviewer = await mockAgent(owner, "reviewer");
  const writer = await mockAgent(owner, "writer");
  const { db, svc } = h.app;
  setAgentKey(db, "reviewer", "design-reviewer");
  serviceCommand(db, "service-create", ["example-design"]);
  serviceCommand(db, "service-drive", ["example-design", "designer"]);
  const token = serviceCommand(db, "service-token", ["example-design"]).stdout ?? "";
  const service = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  /** A chat where a person's message, or an agent's, started a goal; its task. */
  const work = async (o: { ask?: boolean; group?: boolean } = {}) => {
    const chat = (await owner.post("/api/chats", { name: "acme page", agents: [designer.id] })).json.chat.id as string;
    let messageId: string | undefined;
    if (o.ask !== false) messageId = (await owner.post(`/api/chats/${chat}/messages`, { body: "@designer Please design the week page." })).json.message.id;
    else messageId = svc.insertMessage({ chatId: chat, authorType: "user", authorId: (await owner.get("/api/me")).json.user.id, kind: "text", body: "Thanks", meta: {} }).id;
    const r = await service("POST", `/api/service/chats/${chat}/plans`, { agent: "designer", title: "Week page", steps: ["Design pages"], ...(o.group === false ? {} : { planGroup: { key: `design:${chat.toLowerCase().replace(/[^a-z0-9]/g, "")}`, name: "Week page", messageId } }) });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    return { chat, task: r.json.tasks[0].id as string };
  };
  const bring = (chat: string, taskId: string, over: object = {}) => service("POST", `/api/service/chats/${chat}/bring`, { agent: "designer", bring: "design-reviewer", taskId, text: "I'm bringing the reviewer in for the first page.", ...over });
  const here = (chat: string) => svc.isMember(chat, "agent", reviewer.id);
  return { owner, designer, reviewer, writer, db, svc, service, work, bring, here };
}

test("off until root allows the pair; then one line with Undo, once, and only for that pair and its own task", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const { chat, task } = await s.work();
    assert.equal((await s.bring(chat, task)).json.reason, "not_allowed");
    assert.deepEqual((await s.service("GET", "/api/service/features")).json.bringAgents, []);
    assert.equal(bringCommand(s.db, []), "No agent may bring another.");
    assert.throws(() => bringCommand(s.db, ["designer"]), /usage/);
    assert.throws(() => bringCommand(s.db, ["designer", "designer"]), /itself/);
    assert.throws(() => bringCommand(s.db, ["designer", "nobody"]), /no agent/);
    assert.match(bringCommand(s.db, ["designer", "design-reviewer"]), /@designer may bring @reviewer into a chat, and no one else/);
    assert.deepEqual((await s.service("GET", "/api/service/features")).json.bringAgents, ["design-reviewer"]);
    assert.equal((await s.bring(chat, task, { bring: "writer" })).status, 403, "no other agent");
    assert.equal((await s.bring(chat, task, { agent: "writer" })).status, 403, "by no other agent");
    assert.equal((await s.bring(chat, "t_none")).json.reason, "no_task");
    assert.equal((await s.bring(chat, task, { text: " " })).status, 400);
    assert.equal(s.here(chat), false);
    const both = await Promise.all([s.bring(chat, task), s.bring(chat, task)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 201], "at the same moment: one line");
    assert.equal(s.here(chat), true);
    const lines = s.svc.messages(chat).filter((m: any) => m.meta.brought);
    assert.equal(lines.length, 1);
    assert.equal(lines[0].authorId, s.designer.id);
    assert.match(bringCommand(s.db, ["designer", "--off"]), /no one now/);
    assert.equal((await s.bring((await s.work()).chat, task)).status, 403);
  } finally {
    await h.close();
  }
});

test("not without a person's request, not in a direct or archived chat, not for a finished task", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    bringCommand(s.db, ["designer", "reviewer"]);
    const thanks = await s.work({ ask: false });
    assert.equal((await s.bring(thanks.chat, thanks.task)).json.reason, "no_request", "a message that asked this agent for nothing");
    const loose = await s.work({ group: false });
    assert.equal((await s.bring(loose.chat, loose.task)).json.reason, "no_request", "a task of no goal");
    const other = await s.work();
    assert.equal((await s.bring(loose.chat, other.task)).json.reason, "no_task", "a task of another chat");
    s.svc.updateTask(other.task, { status: "done" });
    assert.equal((await s.bring(other.chat, other.task)).json.reason, "no_task");
    const dm = s.svc.createChat("dm", "", "", [{ type: "agent", id: s.designer.id }]);
    assert.equal((await s.bring(dm, other.task)).json.reason, "no_place");
    const old = await s.work();
    s.db.prepare("UPDATE chats SET archived_at = 1 WHERE id = ?").run(old.chat);
    assert.equal((await s.bring(old.chat, old.task)).json.reason, "no_place");
    for (const c of [thanks.chat, loose.chat, other.chat, dm, old.chat]) assert.equal(s.here(c), false);
  } finally {
    await h.close();
  }
});

test("Undo takes it out, ends its work there, and stays; so does a person who removes it; a person may add it again", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    bringCommand(s.db, ["designer", "reviewer"]);
    const { chat, task } = await s.work();
    const line = (await s.bring(chat, task)).json.messageId;
    const review = s.svc.createTask({ chatId: chat, title: "Review", assigneeType: "agent", assigneeId: s.reviewer.id, createdBy: s.reviewer.id }).id;
    s.svc.updateTask(review, { status: "working" });
    assert.equal((await s.owner.post("/api/users", { email: "person-b@example.com", name: "Person B", password: "example-password-1", role: "member" })).status, 200);
    const b = new Client(h.url);
    await b.post("/api/login", { email: "person-b@example.com", password: "example-password-1" });
    assert.equal((await b.post(`/api/messages/${line}/undo-bring`, {})).status, 404);
    assert.equal((await s.owner.post(`/api/messages/${line}/undo-bring`, {})).status, 200);
    assert.equal(s.here(chat), false);
    assert.equal(s.svc.task(review).status, "cancelled");
    assert.notEqual(s.svc.task(task).status, "cancelled", "the design stays as it is");
    assert.equal((await s.owner.post(`/api/messages/${line}/undo-bring`, {})).status, 409);
    assert.equal((await s.bring(chat, task)).json.reason, "removed");
    const members = (remove?: boolean) => s.owner.post(`/api/chats/${chat}/members`, { type: "agent", id: s.reviewer.id, ...(remove ? { remove } : {}) });
    await members();
    assert.deepEqual((await s.bring(chat, task)).json, { already: true });
    await members(true);
    assert.equal((await s.bring(chat, task)).json.reason, "removed");
    const next = await s.work();
    assert.equal((await s.bring(next.chat, next.task)).status, 201, "another chat is another decision");
  } finally {
    await h.close();
  }
});

test("cli agent-brings and agent-stop: refused for anyone but root", { skip: process.getuid?.() === 0 ? "running as root" : false }, async () => {
  const h = await startApp();
  try {
    await seed(h);
    const env = { ...process.env, CIRCLECHAT_DATA: h.dir, CIRCLECHAT_MASTER_KEY: (h.app.cfg as any).masterKey };
    for (const args of [["agent-brings", "designer", "reviewer"], ["agent-brings"], ["agent-stop", "designer", "--off"]]) {
      const r = spawnSync(process.execPath, [join(import.meta.dirname, "..", "server", "src", "cli.ts"), ...args], { env, encoding: "utf8" });
      assert.deepEqual([r.status, r.stdout], [2, ""], args.join(" "));
      assert.match(r.stderr, /only root may run this: use sudo/);
    }
  } finally {
    await h.close();
  }
});
