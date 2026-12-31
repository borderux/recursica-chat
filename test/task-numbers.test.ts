// SPDX-License-Identifier: AGPL-3.0-only
// A whole number on a card (server/src/questiongroups.ts) and in a task's window (server/src/tasknumbers.ts), the
// question's own time when it counts again (takesagain.ts), and a question taken at once (questionclosed.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { AGAIN_AFTER_MS, countAgain } from "../server/src/takesagain.ts";
import { numberIn, numberNeed, numberTyped } from "../web/src/numberfield.ts";
import { canSend, choicesAlone, firstMissing, groupsBody, needs, startOf } from "../web/src/questiongroups.ts";

const WAIT = { id: "wait", label: "How long should the designer wait for your answers?", number: { min: 0, max: 60, start: 1, after: "minutes. With 0, the designer decides by itself." } };
const ASKED = { ...WAIT, choices: [] };
const START = [{ value: "start", label: "Start" }];
const LIMITS = { label: WAIT.label, min: 0, max: 60, after: "minutes" };

async function seed() {
  const h = await startApp();
  const owner = await setupOwner(h);
  const designer = await mockAgent(owner, "designer");
  const other = await mockAgent(owner, "reviewer");
  const db = h.app.db;
  const drives = (name: string, agent: string) => {
    serviceCommand(db, "service-create", [name]);
    serviceCommand(db, "service-drive", [name, agent]);
    const token = serviceCommand(db, "service-token", [name]).stdout ?? "";
    return async (method: string, path: string, body?: unknown) => {
      const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, json: (await r.json()) as any };
    };
  };
  const service = drives("example-service", "designer");
  const second = drives("second-service", "reviewer");
  const chat = (await owner.post("/api/chats", { name: "acme launch", agents: [designer.id, other.id] })).json.chat;
  const plan = async (key?: string, chatId = chat.id) => (await service("POST", `/api/service/chats/${chatId}/plans`, { agent: "designer", title: "Page", steps: ["Plan the page"], ...(key ? { planGroup: { key, name: key } } : {}) })).json.tasks[0];
  const me = (await owner.get("/api/me")).json.user.id as string;
  return { h, db, owner, me, designer, service, second, chat, plan };
}
const withApp = (f: (s: Awaited<ReturnType<typeof seed>>) => Promise<void>) => async () => {
  const s = await seed();
  try {
    await f(s);
  } finally {
    await s.h.close();
  }
};

test("the field takes digits up to the largest, and nothing else", () => {
  const l = WAIT.number;
  for (const [was, next, stands] of [["1", "15", "15"], ["6", "61", "6"], ["1", "1.5", "1"], ["1", "-1", "1"], ["1", "1e1", "1"], ["1", "two", "1"], ["1", " 30 ", "30"], ["1", "05", "5"], ["1", "", ""], ["1", "0", "0"]] as const) assert.equal(numberTyped(l, was, next), stands, next);
  assert.deepEqual([numberIn(l, ""), numberIn(l, "0"), numberIn(l, "60"), numberIn({ min: 5, max: 60 }, "4")], [undefined, 0, 60, undefined]);
  assert.equal(numberNeed(l), "Enter a number from 0 to 60");
});

test("on the card: the start stands in it, an empty field says so, and it's sent as a number", () => {
  const now = startOf([ASKED]);
  assert.equal(now.wait.text, "1");
  assert.ok(canSend([ASKED], now, false) && choicesAlone([ASKED], now));
  assert.equal(canSend([ASKED], now, true), false, "from a window, nothing changed yet");
  assert.deepEqual(groupsBody([ASKED], { wait: { values: [], text: "0", files: 0 } }, {}), { wait: { values: [], number: 0 } });
  const empty = { wait: { values: [], text: "", files: 0 } };
  assert.equal(firstMissing([ASKED], empty)?.id, "wait");
  assert.equal(needs(ASKED, empty.wait), "Enter a number from 0 to 60");
  assert.equal(needs({ ...ASKED, need: "Say how long" }, empty.wait), "Say how long");
});

test("a number beside four other questions: checked by the server, kept in the answer and said with its unit", withApp(async (s) => {
  const features = (await s.service("GET", "/api/service/features")).json;
  for (const k of ["groupNumbers", "taskNumbers", "takesAgainSame", "tookAtOnce"]) assert.equal(features[k], true, k);
  const t = await s.plan("example-page");
  const ask = (groups: unknown[]) => s.service("POST", `/api/service/tasks/${t.id}/comments`, { body: "Ready?", title: "Ready?", choices: START, groups });
  for (const [number, more, why] of [
    [{ min: 0, max: 60 }, {}, /start/],
    [{ min: 0, max: 60, start: 61 }, {}, /from 0 to 60/],
    [{ min: 10, max: 5, start: 6 }, {}, /max/],
    [{ min: 0.5, max: 5, start: 1 }, {}, /min/],
    [{ min: 0, max: 5, start: 1, step: 1 }, {}, /step/],
    [WAIT.number, { own: true }, /asks for a number/],
    [WAIT.number, { choices: [] }, /asks for a number/],
  ] as const) {
    const r = await ask([{ ...WAIT, number, ...more }]);
    assert.equal(r.status, 400);
    assert.match(r.json.error, why);
  }
  const four = ["a", "b", "c", "d"].map((id) => ({ id, label: id.toUpperCase(), choices: [{ value: "yes", label: "Yes", recommended: true }, { value: "no", label: "No" }] }));
  const q = (await ask([...four, WAIT])).json.comment;
  assert.deepEqual(q.groups.at(-1), ASKED);
  const rest = Object.fromEntries(four.map((g) => [g.id, { values: ["yes"] }]));
  const answer = (wait: unknown) => s.owner.post(`/api/tasks/${t.id}/comments/${q.id}/answer`, { choice: "start", groups: { ...rest, ...(wait === undefined ? {} : { wait }) } });
  for (const wait of [undefined, { values: [] }, { number: 61 }, { number: -1 }, { number: 1.5 }, { number: "3" }]) {
    const r = await answer(wait);
    assert.deepEqual([r.status, r.json.error], [400, "Enter a number from 0 to 60"], JSON.stringify(wait));
  }
  assert.equal((await answer({ number: 3, text: "3" })).status, 400);
  assert.equal((await answer({ number: 3 })).status, 201);
  const got = ((await s.service("GET", `/api/service/tasks/${t.id}/comments`)).json.comments as any[]).find((c) => c.id === q.id).answer;
  assert.deepEqual(got.groups.wait, { values: [], number: 3 });
  assert.match(got.said, /wait for your answers: 3 minutes$/);
}));

test("a goal's number is the same on all of its tasks in the chat, and a person's value stays", withApp(async (s) => {
  const one = await s.plan("example-page"), two = await s.plan("example-page"), alone = await s.plan();
  const at = (t: any) => `/api/service/tasks/${t.id}/numbers`;
  const of = async (t: any) => (await s.service("GET", at(t))).json.numbers;
  assert.deepEqual(await of(one), []);
  const events: any[] = [];
  s.h.app.bus.on("event", (e: any) => ["plan_group", "task"].includes(e.type) && events.push(e.type));
  const put = (t: any, body: object, who = s.service) => who("PUT", `${at(t)}/wait`, { ...LIMITS, value: 1, ...body });
  assert.deepEqual((await put(one, {})).json.number, { key: "wait", ...LIMITS, value: 1 });
  assert.deepEqual(events, ["plan_group"]);
  await put(one, {});
  assert.equal(events.length, 1, "the same again is no change");
  assert.equal((await put(one, { value: 2 })).json.number.value, 2, "the agent's own, until a person chooses");
  assert.deepEqual(await of(alone), [], "another goal has its own");

  // a person changes it on the other task
  const mine = await s.owner.put(`/api/tasks/${two.id}/numbers/wait`, { value: 10 });
  assert.deepEqual([mine.status, mine.json.number.value, mine.json.number.by], [200, 10, s.me]);
  assert.equal((await of(one))[0].value, 10);
  assert.equal((await put(one, { value: 1, after: "minutes, then the designer goes on" })).json.number.value, 10, "sent again, it keeps the person's");
  assert.equal((await put(one, { value: 5, by: s.me })).json.number.value, 5, "unless a person chose the new one");
  for (const value of [61, -1, 1.5, "3", null, undefined]) assert.deepEqual((await s.owner.put(`/api/tasks/${two.id}/numbers/wait`, { value })).json.error, "Enter a number from 0 to 60");
  assert.equal((await s.owner.put(`/api/tasks/${two.id}/numbers/other`, { value: 1 })).status, 404);

  // refused
  assert.equal((await put(one, { by: "u_nobody" })).status, 400);
  assert.equal((await put(one, { max: 4, value: 1 })).status, 400, "a person's 5 doesn't fit");
  assert.equal((await put(one, { value: 61 })).status, 400);
  assert.equal((await put(one, { label: "" })).status, 400);
  assert.equal((await put(one, {}, s.second)).status, 403);
  assert.equal((await s.second("GET", at(one))).json.numbers[0].value, 5, "another agent in the chat reads it");
  assert.equal((await of(one))[0].value, 5);

  // a task in no goal
  await put(alone, { value: 7 });
  assert.equal((await s.owner.get(`/api/tasks/${alone.id}/numbers`)).json.numbers[0].value, 7);
}));

test("nobody went on for five minutes: it counts again from the question's own time", withApp(async (s) => {
  const t = await s.plan("example-page");
  const choices = [{ value: "a", label: "A" }, { value: "b", label: "B" }];
  const q = (await s.service("POST", `/api/service/tasks/${t.id}/comments`, { body: "A or B?", title: "A or B?", choices, takes: { choice: "a", inMs: 60 * 60_000, strict: true } })).json.comment;
  assert.equal(q.takes.inMs, undefined, "the server's own");
  let at = Date.now();
  for (let k = 0; k < 2; k++) {
    await s.owner.post(`/api/tasks/${t.id}/comments/${q.id}/begin`, {});
    at = Date.now() + AGAIN_AFTER_MS + 1000;
    assert.equal(countAgain(s.h.app, at), 1);
    const now = ((await s.service("GET", `/api/service/tasks/${t.id}/comments`)).json.comments as any[]).find((c) => c.id === q.id).takes;
    assert.deepEqual(now, { choice: "a", strict: true, at: at + 60 * 60_000, again: true });
  }
}));

test("taken at once: closed from the start, the task never waits, and Change asks it", withApp(async (s) => {
  const t = await s.plan("example-page");
  s.h.app.svc.updateTask(t.id, { status: "working" });
  const choices = [{ value: "owner", label: "Only the owner" }, { value: "all", label: "Everybody" }];
  const text = 'I took "Only the owner" for "Who can cancel a booking?".';
  const ask = (more: object) => s.service("POST", `/api/service/tasks/${t.id}/comments`, { body: "Who can cancel a booking?", title: "Who can cancel a booking?", choices, ...more });
  for (const [more, why] of [
    [{ took: { choice: "owner", text }, takes: { choice: "owner", inMs: 60_000 } }, /not both/],
    [{ took: { text } }, /what is taken/],
    [{ took: { choice: "owner" } }, /./],
    [{ took: { choice: "nobody", text } }, /one of/],
    [{ took: { choice: "approve", text }, choices: [{ value: "approve", label: "Approve" }, { value: "no", label: "No" }] }, /approval/i],
  ] as const) {
    const r = await ask(more);
    assert.equal(r.status, 400, JSON.stringify(r.json));
    assert.match(r.json.error, why);
  }
  const statuses: string[] = [];
  s.h.app.bus.on("event", (e: any) => e.type === "task" && statuses.push(e.task.status));
  const r = await ask({ took: { choice: "owner", text } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.deepEqual([r.json.comment.closed.choice, r.json.comment.closed.text, r.json.comment.answer, r.json.comment.takes], ["owner", text, null, undefined]);
  assert.ok(statuses.length && statuses.every((x) => x === "working"), "it never waited");
  assert.deepEqual([s.h.app.svc.task(t.id).openQuestions, s.h.app.svc.task(t.id).openQuestion], [0, null]);
  const id = r.json.comment.id;
  assert.equal((await s.owner.post(`/api/tasks/${t.id}/comments/${id}/change`, {})).status, 200);
  assert.equal(s.h.app.svc.task(t.id).status, "working");
  assert.equal((await s.owner.post(`/api/tasks/${t.id}/comments/${id}/answer`, { choice: "all" })).status, 201);
}));
