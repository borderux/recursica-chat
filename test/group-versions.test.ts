// SPDX-License-Identifier: AGPL-3.0-only
// A goal's versions and "Save version" (server/src/groupversions.ts, web/src/groupversions.ts): off by
// default; one press counts and is told to the service alone; who saved a version stays; who may press;
// a press that came to nothing says why. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { startApp, setupOwner, mockAgent, Client, waitFor, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { useWorkRoles } from "../server/src/workroles.ts";
import { groupVersions, keepVersions } from "../server/src/groupversions.ts";
import { lineGroup, savedBy, versionLine, versionTitle, type GroupVersions } from "../web/src/groupversions.ts";

const KEY = "design:example-page";
const AT = Date.UTC(2026, 11, 1, 12);

async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const add = async (name: string, email: string) => {
    const r = await owner.post("/api/users", { email, name, password: "example-password-1", role: "member" });
    const c = new Client(h.url);
    assert.equal((await c.post("/api/login", { email, password: "example-password-1" })).status, 200);
    return { c, id: r.json.user.id as string };
  };
  const a = await add("Person A", "person-a@example.com");
  const b = await add("Person B", "person-b@example.com");
  const outsider = await add("Person C", "person-c@example.com");
  const designer = await mockAgent(owner, "designer");
  const db = h.app.db;
  const account = (name: string) => {
    serviceCommand(db, "service-create", [name]);
    const token = serviceCommand(db, "service-token", [name]).stdout ?? "";
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, json: (await r.json()) as any };
    };
    return { token, call };
  };
  const service = account("example-service");
  const other = account("other-service");
  serviceCommand(db, "service-drive", ["example-service", "designer"]);
  const chat = (await a.c.post("/api/chats", { name: "acme launch", agents: [designer.id] })).json.chat.id as string;
  assert.equal((await a.c.post(`/api/chats/${chat}/members`, { type: "user", id: b.id })).status, 200);
  const plan = await service.call("POST", `/api/service/chats/${chat}/plans`, { agent: "designer", title: "Example page", steps: ["Draft the page"], planGroup: { key: KEY, name: "Example page" } });
  assert.equal(plan.status, 201, JSON.stringify(plan.json));
  const put = (body: Record<string, unknown> = {}, who = service) => who.call("PUT", "/api/service/plan-groups/versions", { key: KEY, chatId: chat, agent: "designer", open: { number: 1 }, saved: [], ...body });
  const read = (who = service) => who.call("GET", `/api/service/plan-groups/versions?key=${encodeURIComponent(KEY)}`);
  const shown = async (who: Client) => (await who.get(`/api/chats/${chat}/group-versions`)).json.groups as GroupVersions[];
  const save = async (who: Client, body: Record<string, unknown>) => {
    const gid = (db.prepare("SELECT id FROM plan_groups WHERE key = ?").get(KEY) as any).id;
    return who.post(`/api/plan-groups/${gid}/save-version`, body);
  };
  return { owner, a, b, outsider, service, other, chat, db, put, read, shown, save };
}
const withApp = (setting: string | undefined, f: (h: Harness) => Promise<void>) => async () => {
  const was = process.env.CIRCLECHAT_GROUP_VERSIONS;
  if (setting === undefined) delete process.env.CIRCLECHAT_GROUP_VERSIONS;
  else process.env.CIRCLECHAT_GROUP_VERSIONS = setting;
  const h = await startApp();
  try {
    await f(h);
  } finally {
    await h.close();
    if (was === undefined) delete process.env.CIRCLECHAT_GROUP_VERSIONS;
    else process.env.CIRCLECHAT_GROUP_VERSIONS = was;
  }
};

test("off unless the setting says on: no table, no route, no word of it", withApp(undefined, async (h) => {
  const s = await seed(h);
  assert.equal(s.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'group_versions'").get(), undefined);
  assert.equal((await s.put()).status, 404);
  assert.equal((await s.read()).status, 404);
  assert.equal((await s.a.c.get(`/api/chats/${s.chat}/group-versions`)).status, 404);
  assert.equal((await s.save(s.a.c, { number: 1 })).status, 404);
  assert.equal("groupVersions" in (await s.service.call("GET", "/api/service/features")).json, false);
  assert.equal("groupVersions" in (await s.a.c.get("/api/state")).json, false);
  assert.equal(groupVersions({ CIRCLECHAT_GROUP_VERSIONS: " On " }), true);
  assert.equal(groupVersions({ CIRCLECHAT_GROUP_VERSIONS: "off" }), false);
  assert.throws(() => groupVersions({ CIRCLECHAT_GROUP_VERSIONS: "yes" }), /isn't supported/);
}));

test("one press saves: its service hears who, and once it's saved, who pressed stays", withApp("on", async (h) => {
  const s = await seed(h);
  assert.equal((await s.service.call("GET", "/api/service/features")).json.groupVersions, true);
  assert.equal((await s.a.c.get("/api/state")).json.groupVersions, true);
  const listen = (token: string) => {
    const got: any[] = [];
    const ws = new WebSocket(h.url.replace("http", "ws") + "/ws/service", { headers: { authorization: `Bearer ${token}` } });
    ws.on("message", (d) => got.push(JSON.parse(String(d))));
    return { got, ws };
  };
  const mine = listen(s.service.token);
  const theirs = listen(s.other.token);
  try {
    for (const l of [mine, theirs]) await waitFor(() => l.got.some((e) => e.type === "hello"), "the socket");
    assert.deepEqual((await s.put()).json, { key: KEY, chatId: s.chat, open: { number: 1 }, saved: [], asked: null });
    const [g] = await s.shown(s.a.c);
    assert.deepEqual([g.name, g.open, g.saved, g.may], ["Example page", { number: 1 }, [], true]);
    assert.equal(versionLine(g), `"Example page", version 1`);

    assert.equal((await s.save(s.outsider.c, { number: 1 })).status, 404, "a chat they can't see");
    assert.equal((await s.a.c.get(`/api/chats/${s.chat}/group-versions`)).status, 200);
    assert.equal((await s.outsider.c.get(`/api/chats/${s.chat}/group-versions`)).status, 404);
    assert.equal((await s.save(s.a.c, { number: 2 })).status, 409, "not the open one");
    for (const bad of [{}, { number: 0 }, { number: 1, name: "x".repeat(61) }, { number: 1, more: 1 }]) assert.equal((await s.save(s.a.c, bad)).status, 400, JSON.stringify(bad));
    assert.equal((await s.read()).json.asked, null, "a refused press uses nothing up");

    const two = await Promise.all([s.save(s.a.c, { number: 1, name: " For  Thursday's review " }), s.save(s.b.c, { number: 1, name: " For  Thursday's review " })]);
    assert.deepEqual(two.map((r) => r.status).sort(), [200, 409], "two at once: one counts");
    const who = two[0].status === 200 ? { id: s.a.id, name: "Person A" } : { id: s.b.id, name: "Person B" };
    const { asked } = (await s.read()).json;
    assert.match(asked.id, /^vs_/);
    assert.deepEqual([asked.number, asked.name, asked.by.type, asked.by.id, asked.by.name], [1, "For Thursday's review", "user", who.id, who.name]);
    await waitFor(() => mine.got.some((e) => e.type === "version_save"), "the event");
    assert.deepEqual(mine.got.filter((e) => e.type === "version_save"), [{ type: "version_save", ...asked }]);
    assert.equal(theirs.got.some((e) => e.type === "version_save"), false, "no other service hears of it");
    assert.equal(versionLine((await s.shown(s.a.c))[0]), `Saving version 1 of "Example page"`);

    assert.equal((await s.put({ open: null, saved: [{ number: 1, at: AT, url: "https://example.com/v1" }] })).status, 200);
    assert.equal((await s.put({ open: { number: 2 }, saved: [{ number: 1, at: AT, approved: true, url: "https://example.com/v1" }] })).status, 200);
    const [after] = await s.shown(s.b.c);
    assert.deepEqual(after.saved, [{ number: 1, at: AT, name: "For Thursday's review", approved: true, url: "https://example.com/v1", by: who }], "later news keeps who and the name");
    assert.equal(after.asked, undefined);
    assert.equal(versionTitle(after.saved[0]), "Version 1, For Thursday's review");
    assert.equal(savedBy(after.saved[0]), `Saved by ${who.name}`);
  } finally {
    mine.ws.close();
    theirs.ws.close();
  }
}));

test("not saved: the reason shows, and the button is back", withApp("on", async (h) => {
  const s = await seed(h);
  await s.put();
  assert.equal((await s.save(s.a.c, { number: 1 })).status, 200);
  assert.ok((await s.put()).json.asked, "the same news again: the press still waits");
  await s.put({ notSaved: { number: 1, why: "The repository can't be reached." } });
  const [g] = await s.shown(s.a.c);
  assert.equal(g.asked, undefined);
  assert.equal(versionLine(g), `Version 1 of "Example page" wasn't saved: The repository can't be reached.`);
  assert.equal((await s.save(s.a.c, { number: 1 })).status, 200);
  assert.equal((await s.shown(s.a.c))[0].notSaved, undefined, "a new press takes the old reason away");
}));

test("who may press is one setting of the service's; left out, everyone in the chat", withApp("on", async (h) => {
  useWorkRoles(h.app.db, { roles: ["Example Reviewer", "Example Approver"], newPeople: [] });
  const s = await seed(h);
  assert.equal((await s.owner.put(`/api/users/${s.b.id}/work-roles`, { workRoles: ["Example Approver"] })).status, 200);
  assert.equal((await s.put({ workRoles: [] })).status, 400, "no role found never means everyone");
  assert.equal((await s.put({ workRoles: ["Someone"] })).status, 400);
  assert.equal((await s.put({ workRoles: ["Example Approver"] })).status, 200);
  assert.deepEqual([(await s.shown(s.a.c))[0].may, (await s.shown(s.b.c))[0].may], [false, true]);
  assert.equal(lineGroup(await s.shown(s.a.c)), undefined, "a button that wouldn't work isn't shown");
  assert.equal((await s.save(s.a.c, { number: 1 })).status, 403);
  assert.equal((await s.put()).status, 200);
  assert.equal((await s.save(s.a.c, { number: 1 })).status, 200, "without roles, everyone in the chat");
}));

test("what a service sends is checked, and only its own goal's", withApp("on", async (h) => {
  const s = await seed(h);
  const v = { number: 1, at: AT };
  for (const bad of [
    { open: undefined },
    { open: { number: 1.5 } },
    { open: { number: 1, state: "x".repeat(65) } },
    { open: null, saved: Array.from({ length: 51 }, (_, i) => ({ number: i + 1, at: AT })) },
    { saved: "none" },
    { saved: [v] },
    { open: null, saved: [v, v] },
    { open: null, saved: [{ ...v, by: "nobody" }] },
    { open: null, saved: [{ ...v, url: "javascript:alert(1)" }] },
    { open: null, saved: [{ ...v, name: "" }] },
    { notSaved: { number: 1 } },
    { other: true },
  ])
    assert.equal((await s.put(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await s.put({ key: "design:unknown" })).status, 404);
  assert.ok((await s.put({}, s.other)).status >= 400, "an agent it doesn't drive");
  assert.equal((await s.put()).status, 200);
  assert.equal((await s.read(s.other)).status, 404);
  assert.equal((await s.put({ open: null, saved: [{ ...v, by: s.b.id }] })).status, 200);
  assert.equal((await s.shown(s.a.c))[0].saved[0].by?.name, "Person B", "saved by a message in the chat");
}));

test("what a press saves is what the person saw", withApp("on", async (h) => {
  const s = await seed(h);
  await s.put({ open: { number: 1, state: "s1" } });
  assert.equal((await s.shown(s.a.c))[0].open?.state, "s1");
  await s.put({ open: { number: 1, state: "s2" } });
  for (const state of ["s1", undefined]) assert.equal((await s.save(s.a.c, { number: 1, state })).status, 409, "their page was older");
  assert.equal((await s.save(s.a.c, { number: 1, state: "s2" })).status, 200);
  const { asked } = (await s.read()).json;
  assert.equal(asked.state, "s2");
  await s.put({ open: { number: 1, state: "s3" } });
  assert.deepEqual((await s.read()).json.asked, asked, "a change meanwhile: the press keeps its id and its state");
}));

test("a press waits until its own version is saved or not", () => {
  const asked = { id: "vs_1", number: 2, by: "u1", at: AT };
  const was = { open: { number: 2 }, saved: [], asked };
  assert.deepEqual(keepVersions({ open: { number: 2 }, saved: [] }, was).asked, asked);
  assert.deepEqual(keepVersions({ open: null, saved: [], notSaved: { number: 1, why: "x" } }, was).asked, asked, "news about another");
  assert.equal(keepVersions({ open: { number: 2 }, saved: [], notSaved: { number: 2, why: "x" } }, was).asked, undefined);
  assert.deepEqual(keepVersions({ open: { number: 3 }, saved: [{ number: 2, at: AT }] }, was), { open: { number: 3 }, saved: [{ number: 2, at: AT, by: "u1" }] });
});
