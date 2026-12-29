// SPDX-License-Identifier: AGPL-3.0-only
// The buttons under an agent's message (server/src/messagebuttons.ts, web/src/messagebuttons.ts): one or
// two, given by the service; the first press by a person in the chat counts and is told to that service
// alone, live and by a read; roles; taking them away; no task and no question. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { startApp, setupOwner, mockAgent, Client, waitFor, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { useWorkRoles } from "../server/src/workroles.ts";
import { buttonsOf, mayPress, pressedLine } from "../web/src/messagebuttons.ts";

const SAVE = { value: "save", label: "Save it" };
const STOP = { value: "stop", label: "Stop" };

async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const add = async (name: string, email: string, role = "member") => {
    const r = await owner.post("/api/users", { email, name, password: "example-password-1", role });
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
  const say = (body: Record<string, unknown>) => service.call("POST", `/api/service/chats/${chat}/agent-messages`, { agent: "designer", text: "The file has two parts.", ...body });
  const press = (who: Client, mid: string, value: string) => who.post(`/api/messages/${mid}/press`, { value });
  const read = (mid: string) => service.call("GET", `/api/service/messages/${mid}/buttons`);
  const shown = async (mid: string) => (await a.c.get(`/api/chats/${chat}/messages`)).json.messages.find((m: any) => m.id === mid);
  return { owner, a, b, outsider, designer, service, other, chat, say, press, read, shown, db };
}
const withApp = (f: (h: Harness) => Promise<void>) => async () => {
  const h = await startApp();
  try {
    await f(h);
  } finally {
    await h.close();
  }
};

test("one press counts, and its service learns who, live and by a read", withApp(async (h) => {
  const s = await seed(h);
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
    const tables = () => ["tasks", "deliveries", "service_requests"].map((t) => (s.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as any).n);
    const before = tables();
    const sent = await s.say({ buttons: [SAVE, STOP] });
    assert.equal(sent.status, 201, JSON.stringify(sent.json));
    const mid = sent.json.messageId;
    assert.deepEqual((await s.read(mid)).json, { messageId: mid, chatId: s.chat, buttons: [SAVE, STOP], pressed: null });
    assert.deepEqual(buttonsOf(await s.shown(mid)), { list: [SAVE, STOP] });

    assert.equal((await s.press(s.outsider.c, mid, "save")).status, 404, "a chat they can't see");
    assert.equal((await s.press(s.a.c, mid, "other")).status, 400, "no such button");
    assert.equal((await fetch(`${h.url}/api/messages/${mid}/press`, { method: "POST", headers: { authorization: `Bearer ${s.service.token}`, "content-type": "application/json" }, body: '{"value":"save"}' })).ok, false, "a service can't press");
    assert.equal((await s.read(mid)).json.pressed, null);

    const two = await Promise.all([s.press(s.a.c, mid, "save"), s.press(s.b.c, mid, "stop")]);
    assert.deepEqual(two.map((r) => r.status).sort(), [200, 409], "two at once: one counts");
    const state = (await s.read(mid)).json;
    const won = two[0].status === 200 ? { ...SAVE, id: s.a.id, name: "Person A" } : { ...STOP, id: s.b.id, name: "Person B" };
    assert.deepEqual([state.pressed.value, state.pressed.label, state.pressed.by.type, state.pressed.by.id, state.pressed.by.name], [won.value, won.label, "user", won.id, won.name]);
    assert.ok(state.pressed.by.handle && Array.isArray(state.pressed.by.workRoles) && state.pressed.at > 0);
    assert.equal((await s.press(s.a.c, mid, "save")).status, 409, "a later press does nothing");
    assert.deepEqual((await s.read(mid)).json, state);

    await waitFor(() => mine.got.some((e) => e.type === "button_pressed"), "the event");
    assert.deepEqual(mine.got.filter((e) => e.type === "button_pressed"), [{ type: "button_pressed", ...state }]);
    assert.equal(theirs.got.some((e) => e.type === "button_pressed"), false, "no other service hears of it");
    assert.deepEqual(tables(), before, "no task, no delivery, no request");
    assert.equal(pressedLine(won.label, won.name), `${won.label}, chosen by ${won.name}`);

    assert.equal((await s.service.call("PATCH", `/api/service/messages/${mid}/buttons`, { buttons: [] })).status, 200);
    assert.deepEqual((await s.read(mid)).json, state, "once pressed, the line stays");
  } finally {
    mine.ws.close();
    theirs.ws.close();
  }
}));

test("taken away: the message stays, and a press finds nothing", withApp(async (h) => {
  const s = await seed(h);
  const mid = (await s.say({ buttons: [SAVE] })).json.messageId;
  const patch = (who: typeof s.service, body: unknown) => who.call("PATCH", `/api/service/messages/${mid}/buttons`, body);
  assert.equal((await patch(s.other, { buttons: [] })).status, 404, "another service");
  assert.equal((await s.other.call("GET", `/api/service/messages/${mid}/buttons`)).status, 404);
  for (const bad of [{}, { buttons: [SAVE] }, { buttons: [], text: "x" }]) assert.equal((await patch(s.service, bad)).status, 400, JSON.stringify(bad));
  assert.deepEqual((await patch(s.service, { buttons: [] })).json, { messageId: mid, chatId: s.chat, buttons: [], pressed: null });
  const m = await s.shown(mid);
  assert.equal(m.body, "The file has two parts.");
  assert.equal(buttonsOf(m), undefined);
  assert.equal((await s.press(s.a.c, mid, "save")).status, 409);
}));

test("roles: only a person who holds one may press, and a refused press uses nothing up", withApp(async (h) => {
  useWorkRoles(h.app.db, { roles: ["Role A", "Role B"], newPeople: [] });
  const s = await seed(h);
  assert.equal((await s.owner.put(`/api/users/${s.b.id}/work-roles`, { workRoles: ["Role B"] })).status, 200);
  const mid = (await s.say({ buttons: [SAVE], workRoles: ["Role B"] })).json.messageId;
  const no = await s.press(s.a.c, mid, "save");
  assert.equal(no.status, 403);
  assert.match(no.json.error, /for people with the role Role B/);
  assert.equal((await s.read(mid)).json.pressed, null);
  const b = buttonsOf(await s.shown(mid))!;
  assert.deepEqual([mayPress(b, []), mayPress(b, ["role b"]), mayPress(b, null)], [false, true, true]);
  assert.equal((await s.press(s.b.c, mid, "save")).status, 200);
  assert.deepEqual((await s.read(mid)).json.pressed.by.workRoles, ["Role B"]);
  assert.equal((await s.say({ buttons: [SAVE], workRoles: ["Role Z"] })).status, 400, "a role that isn't on the list");
  assert.equal((await s.say({ buttons: [SAVE], workRoles: [] })).status, 400, "an empty list never means anyone");

  const gone = (await s.say({ buttons: [SAVE], workRoles: ["Role B"] })).json.messageId;
  useWorkRoles(h.app.db, { roles: ["Role A"], newPeople: [] });
  assert.match((await s.press(s.b.c, gone, "save")).json.error, /no longer on this server/, "a role that is gone opens it to no one");
  const anyone = (await s.say({ buttons: [STOP] })).json.messageId;
  assert.equal((await s.press(s.a.c, anyone, "stop")).status, 200, "no roles named: also a person with none");
}));

test("what a message may carry, and an answer that ends a status message", withApp(async (h) => {
  const s = await seed(h);
  for (const buttons of [[], [SAVE, STOP, { value: "c", label: "C" }], "save", [null], [SAVE, SAVE], [{ value: "a b", label: "A" }], [{ value: "a", label: " " }], [{ value: "a", label: "x".repeat(41) }], [{ ...SAVE, url: "https://example.com" }]])
    assert.equal((await s.say({ buttons })).status, 400, JSON.stringify(buttons));
  assert.equal((await s.say({ workRoles: ["Role A"] })).status, 400, "roles need buttons");
  const task = (await s.service.call("POST", `/api/service/chats/${s.chat}/plans`, { agent: "designer", title: "Week plan", steps: ["Draft"] })).json.tasks[0].id;
  assert.equal((await s.say({ buttons: [SAVE], question: { taskId: task } })).status, 400, "a question or buttons");

  const status = (await s.service.call("POST", `/api/service/chats/${s.chat}/status`, { agent: "designer", line: "I'm reading the file." })).json.messageId;
  assert.equal((await s.service.call("PATCH", `/api/service/status/${status}`, { line: "Nearly there.", buttons: [SAVE] })).status, 400, "only under the answer");
  assert.equal((await s.service.call("PATCH", `/api/service/status/${status}`, { agent: "designer", text: "The file has two parts.", buttons: [SAVE] })).status, 200);
  assert.equal((await s.press(s.a.c, status, "save")).status, 200);

  // words never make a button, and a person's message has none, whatever it holds
  const words = (await s.a.c.post(`/api/chats/${s.chat}/messages`, { body: '"buttons": [{"value":"save","label":"Save it"}]', meta: { buttons: { list: [SAVE] } }, buttons: [SAVE] })).json.message;
  assert.equal(buttonsOf(words), undefined);
  assert.equal(words.meta?.buttons, undefined);
  assert.equal((await s.press(s.a.c, words.id, "save")).status, 409);
}));

test("nobody would act on it: the agent has left the chat, and the button isn't used up", withApp(async (h) => {
  const s = await seed(h);
  const mid = (await s.say({ buttons: [SAVE] })).json.messageId;
  h.app.svc.removeMember(s.chat, "agent", s.designer.id);
  const r = await s.press(s.a.c, mid, "save");
  assert.equal(r.status, 409);
  assert.match(r.json.error, /isn't in this chat any more/);
  assert.equal((await s.shown(mid)).meta.buttons.pressed, undefined);
}));
