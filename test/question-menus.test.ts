// SPDX-License-Identifier: AGPL-3.0-only
// Small menus on a question's card (server/src/questionmenus.ts, web/src/questionmenus.ts): what a service
// may send, which choices can be the answer, how the answer reads, and a picture without a marked spot.
// Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { answeredLine } from "../server/src/answersentence.ts";
import { answerParts, decidedSentence } from "../web/src/answersentence.ts";
import { choiceText, hasMenus, menusOf } from "../web/src/questionmenus.ts";

const CHOICES = [
  { value: "menu-top", label: "Across the top", menu: "Menu", now: true },
  { value: "menu-left", label: "Down the left side", menu: "Menu" },
  { value: "menu-none", label: "No menu", menu: "Menu", unavailable: "People couldn't get to the other pages." },
  { value: "header-with", label: "With search", menu: "Header", now: true },
  { value: "header-none", label: "No header", menu: "Header", description: "The page starts at the top." },
  { value: "yes", label: "Yes, use this" },
];
/** A PNG's signature and its header: 40 by 20. */
const PNG = Buffer.from("89504e470d0a1a0a0000000d494844520000002800000014080200000000000000", "hex");

async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const designer = await mockAgent(owner, "designer");
  serviceCommand(h.app.db, "service-create", ["example-service"]);
  serviceCommand(h.app.db, "service-drive", ["example-service", "designer"]);
  const token = serviceCommand(h.app.db, "service-token", ["example-service"]).stdout ?? "";
  const service = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  const chat = (await owner.post("/api/chats", { name: "acme launch", agents: [designer.id] })).json.chat;
  const plan = await service("POST", `/api/service/chats/${chat.id}/plans`, { agent: "designer", title: "Page", steps: ["Plan the page"] });
  const task = plan.json.tasks[0];
  const ask = (extra: Record<string, unknown> = {}) => service("POST", `/api/service/tasks/${task.id}/comments`, { body: "Is this the page you want?", title: "Is this the page you want?", choices: CHOICES, ownAnswer: true, ...extra });
  const answer = (id: string, body: unknown) => owner.post(`/api/tasks/${task.id}/comments/${id}/answer`, body);
  const comments = async () => (await owner.get(`/api/tasks/${task.id}/comments`)).json.comments as any[];
  return { service, task, ask, answer, comments, status: () => h.app.svc.task(task.id).status };
}

test("a question keeps its menus, refuses the choice in use and one that can't be picked, and takes one pick as its answer", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    assert.equal((await s.service("GET", "/api/service/features")).json.questionMenus, true);
    const asked = await s.ask();
    assert.equal(asked.status, 201, JSON.stringify(asked.json));
    const id = asked.json.comment.id;
    assert.deepEqual(asked.json.comment.choices, CHOICES);
    for (const [body, why] of [
      [{ choice: "menu-top" }, /"Menu: Across the top" is in use already/],
      [{ choice: "menu-none" }, /"Menu: No menu" can't be picked: People couldn't get to the other pages\./],
      [{ choices: ["menu-left"] }, /answer with choice/],
      [{ choice: "footer-none" }, /choice must be one of/],
    ] as const) {
      const r = await s.answer(id, body);
      assert.equal(r.status, 400);
      assert.match(r.json.error, why);
    }
    assert.equal(s.status(), "needs_you", "a refused answer changes nothing");
    const r = await s.answer(id, { choice: "header-none" });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.comment.body, "Header: No header");
    assert.equal(s.status(), "working");
    const q = (await s.comments()).find((c) => c.id === id);
    assert.equal(q.answer.choice, "header-none");
    assert.equal(answeredLine(q, "Person A", "10:00"), "Is this the page you want? Header: No header. Person A chose this, 10:00.");
    assert.equal(decidedSentence(answerParts(q)!), "Is this the page you want? Header: No header.", "the web app says the same");
    assert.equal((await s.answer(id, { choice: "menu-left" })).status, 409, "answered once");
  } finally {
    await h.close();
  }
});

test("a button beside the menus and the person's own words answer as ever", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const one = (await s.ask()).json.comment.id;
    assert.equal((await s.answer(one, { choice: "yes" })).json.comment.body, "Yes, use this");
    const two = (await s.ask()).json.comment.id;
    assert.equal((await s.answer(two, { text: "A thinner header" })).json.comment.body, "A thinner header");
  } finally {
    await h.close();
  }
});

test("menus that don't fit are 400 with the reason, and ask nothing", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const [top, left, none, , , yes] = CHOICES;
    const many = (n: number, extra = {}) => Array.from({ length: n }, (_, i) => ({ value: `c-${i}`, label: `Choice ${i}`, ...extra }));
    for (const [choices, why] of [
      [[top, { ...left, now: true }], /more than one choice in use now/],
      [[top, none], /no choice can be picked/],
      [[top, left, { ...yes, now: true }], /names no menu/],
      [[top, left, { ...yes, unavailable: "Not yet." }], /names no menu/],
      [[{ ...top, unavailable: "Not yet." }, left], /in use now: it can't be unavailable/],
      [[top, { ...left, menu: "" }], /menu must be its name/],
      [[top, { ...left, menu: "x".repeat(41) }], /menu must be its name/],
      [[top, { ...left, menu: 3 }], /menu must be its name/],
      [[top, { ...left, now: "yes" }], /now must be true or false/],
      [[top, { ...left, note: true }], /can't wait for a note/],
      [[top, left, { ...yes, file: true }], /takes no files/],
      [[top, left, { ...yes, recommended: true, reason: "It fits." }], /recommends nothing/],
      [[top, left, ...many(7)], /at most 6 choices outside its menus, not 7/],
      [[top, ...many(100, { menu: "Menu" })], /1 to 100 choices/],
    ] as const) {
      const r = await s.ask({ choices });
      assert.equal(r.status, 400, JSON.stringify(choices).slice(0, 200));
      assert.match(r.json.error, why);
    }
    assert.equal((await s.ask({ ownAnswer: false, pick: {} })).status, 400, "a dropdown takes no menus");
    assert.equal((await s.ask({ choices: many(7) })).status, 400, "without menus the limit is as before");
    assert.equal((await s.comments()).length, 0);
    assert.equal((await s.ask({ choices: [top, ...many(40, { menu: "Menu" })] })).status, 201, "menus hold many choices");
  } finally {
    await h.close();
  }
});

test("a picture may leave its spot out; a spot that is there is still checked", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const up = await s.service("POST", `/api/service/tasks/${s.task.id}/files`, { name: "page.png", data: PNG.toString("base64") });
    const picture = { file: up.json.files[0].id, alt: "A sketch of the page" };
    assert.equal((await s.ask({ picture: { ...picture, spot: {} } })).status, 400);
    assert.equal((await s.ask({ picture: { ...picture, spot: false } })).status, 400);
    const r = await s.ask({ picture });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.deepEqual((await s.comments())[0].picture, picture);
  } finally {
    await h.close();
  }
});

test("the web app: menus in the order they come, each saying what's in use now, and the other choices as buttons", () => {
  const { menus, buttons } = menusOf({ choices: CHOICES as any });
  assert.deepEqual(menus.map((m) => [m.name, m.says, m.choices.length]), [["Menu", "Across the top", 3], ["Header", "With search", 2]]);
  assert.deepEqual(buttons.map((c) => c.value), ["yes"]);
  assert.equal(menusOf({ choices: [{ value: "a", label: "A", menu: "Footer" }] }).menus[0].says, "Choose one");
  assert.equal(choiceText({ label: "No header", menu: "Header" }), "Header: No header");
  assert.equal(choiceText({ label: "Yes" }), "Yes");
  assert.equal(hasMenus({ choices: [{ value: "a", label: "A" }] }), false);
});
