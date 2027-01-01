// SPDX-License-Identifier: AGPL-3.0-only
// The list of pages on a card, and changing it there (server/src/pagelist.ts, web/src/pagelist.ts). Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { changePages } from "../server/src/pagelist.ts";
import { setAgentVoice } from "../web/src/agentvoice.ts";
import { opensFrom, pageCount, pageRows, type PageRow } from "../web/src/pagelist.ts";
import { countOf } from "../web/src/rowsteps.ts";

const PNG = Buffer.from("89504e470d0a1a0a0000000d494844520000002800000014080200000000000000", "hex");

const PAGES = [
  { id: "tools", name: "Tools", level: 1, can: ["remove"] },
  { id: "tool", name: "Tool detail", level: 2, can: ["remove", "dialog"] },
  { id: "reserve", name: "Reserve a tool", level: 3, dialog: true, can: ["remove", "page"] },
  { id: "add", name: "Add a tool", level: 2, dialog: true, mark: "new", note: "Opens from Tools" },
  { id: "old", name: "Old page", level: 1, mark: "removed" },
  { id: "mine", name: "Bookings", level: 1 },
];

async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const designer = await mockAgent(owner, "designer");
  for (const c of [["service-create", "example-service"], ["service-drive", "example-service", "designer"]]) serviceCommand(h.app.db, c[0], c.slice(1));
  const token = serviceCommand(h.app.db, "service-token", ["example-service"]).stdout ?? "";
  const service = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  const chat = (await owner.post("/api/chats", { name: "acme tools", agents: [designer.id] })).json.chat.id as string;
  const task = (await service("POST", `/api/service/chats/${chat}/plans`, { agent: "designer", title: "Tools", steps: ["Wireframe the layouts"] })).json.tasks[0].id as string;
  const ask = (more: object = {}) => service("POST", `/api/service/tasks/${task}/comments`, { title: "Is this layout right?", body: "Is this layout right?", choices: [{ value: "approve", label: "Accept layout" }, { value: "change", label: "Ask for a change", note: true }], pages: PAGES, pagesEdit: true, stays: true, ...more });
  const question = async (id: string) => ((await owner.get(`/api/tasks/${task}/comments`)).json.comments as any[]).find((c) => c.id === id);
  const change = (id: string, body: unknown) => owner.post(`/api/tasks/${task}/comments/${id}/pages`, body);
  const reply = (id: string, body: unknown) => service("POST", `/api/service/page-changes/${id}`, body);
  const me = (h.app.db.prepare("SELECT id FROM users LIMIT 1").get() as { id: string }).id;
  return { owner, service, chat, task, ask, question, change, reply, me };
}

test("a list that can't be is refused, with the reason, and nothing is asked", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const [a, b] = PAGES;
    for (const [more, why] of [
      [{ pages: [] }, /list of 1 to 60/],
      [{ pages: [b] }, /page 1: level 2 needs a page of level 1 above it/],
      [{ pages: [a, { ...b, level: 3 }] }, /page 2: level 3 needs/],
      [{ pages: [a, { ...a }] }, /twice/],
      [{ pages: [{ ...a, name: " " }] }, /page 1: name/],
      [{ pages: [{ ...a, can: ["approve"] }] }, /can is a list of/],
      [{ pages: [{ ...a, mark: "moved" }] }, /mark must be/],
      [{ pages: [{ ...a, url: "x" }] }, /has url/],
      [{ pages: undefined }, /pagesEdit is for a question with pages/],
      [{ asMessage: true, optional: true, stays: undefined }, /not for asMessage/],
      [{ choices: undefined, title: undefined, stays: undefined }, /for a question/],
    ] as const) {
      const r = await s.ask(more);
      assert.equal(r.status, 400, JSON.stringify(more));
      assert.match(r.json.error, why);
    }
    const shown = await s.ask({ asMessage: true, optional: true, stays: undefined, pagesEdit: undefined, choices: [{ value: "change", label: "Change", note: true }] });
    assert.equal(shown.status, 201, JSON.stringify(shown.json));
    assert.deepEqual([shown.json.comment.pages, shown.json.comment.pagesEdit], [PAGES, undefined], "a message can show one");
  } finally {
    await h.close();
  }
});

test("a change on the card: its agent gives the new list, at once, one after another, and nothing is answered", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const asked: any[] = [];
    h.app.driven.pagesAsked = (_sid: string, a: object) => void asked.push(a);
    const features = (await s.service("GET", "/api/service/features")).json;
    assert.deepEqual([features.pageList, features.pageListEdit], [true, true]);
    const id = (await s.ask()).json.comment.id as string;
    const waits = async (n: number) => {
      for (let i = 0; asked.length < n && i < 200; i++) await new Promise((r) => setTimeout(r, 10));
      assert.equal(asked.length, n);
      return asked[n - 1];
    };
    const [one, two] = [s.change(id, { do: "remove", page: "tool" }), waits(1).then(() => s.change(id, { do: "add", name: " Map ", from: "tools" }))];
    const first = await waits(1);
    assert.deepEqual([first.commentId, first.by, first.change], [id, s.me, { do: "remove", page: "tool" }]);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(asked.length, 1, "the second waits for the first");
    assert.equal((await s.reply(first.changeId, { pages: [] })).status, 400, "a list that can't be isn't taken");
    const less = PAGES.map((p) => (p.id === "tool" ? { id: "tool", name: "Tool detail", level: 2, mark: "removed" } : p));
    assert.equal((await s.reply(first.changeId, { pages: less })).status, 200);
    const done = await one;
    assert.deepEqual([done.status, done.json.comment.pages], [200, less]);
    const second = await waits(2);
    assert.deepEqual(second.change, { do: "add", name: "Map", from: "tools" });
    assert.equal((await s.reply(second.changeId, { refused: "There's a map already." })).status, 200);
    const no = await two;
    assert.deepEqual([no.status, no.json], [409, { error: "There's a map already." }]);
    assert.equal((await s.reply(second.changeId, { pages: PAGES })).status, 404, "nobody waits for it any more");
    const q = await s.question(id);
    assert.deepEqual([q.answer, q.closed, q.pages], [null, undefined, less]);
    // the list and the card's picture together
    const file = async (name: string) => ((r) => (r.file ?? r.files[0]).id as string)((await s.service("POST", `/api/service/tasks/${s.task}/files`, { name, data: PNG.toString("base64") })).json);
    const drawn = s.change(id, { do: "remove", page: "tools" }), at = await waits(3);
    assert.equal((await s.reply(at.changeId, { pages: less, picture: { file: "f_none", alt: "The frame" } })).status, 400);
    const picture = { file: await file("frame.png"), alt: "The frame" };
    assert.equal((await s.reply(at.changeId, { pages: less, picture })).status, 200);
    assert.deepEqual((await drawn).json.comment.picture, picture);
    // it asks first, and the same again is sure
    const ask = s.change(id, { do: "remove", page: "tools" });
    await s.reply((await waits(4)).changeId, { confirm: "Nobody could borrow a tool any more.", button: "Remove it too" });
    const first3 = await ask;
    assert.deepEqual([first3.status, first3.json], [409, { error: "Nobody could borrow a tool any more.", confirm: "Remove it too" }]);
    const sure = s.change(id, { do: "remove", page: "tools", sure: true });
    const third = await waits(5);
    assert.deepEqual(third.change, { do: "remove", page: "tools", sure: true });
    await s.reply(third.changeId, { pages: PAGES });
    assert.equal((await sure).status, 200);
    assert.deepEqual((await s.question(id)).picture, picture, "it stays when none comes");
  } finally {
    await h.close();
  }
});

test("what can't be done with a page never reaches its agent; an answer that's late still counts, unless a newer change came", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const asked: any[] = [];
    h.app.driven.pagesAsked = (_sid: string, a: object) => void asked.push(a);
    const id = (await s.ask()).json.comment.id as string, plain = (await s.ask({ pagesEdit: undefined })).json.comment.id as string;
    for (const [body, status] of [
      [{ do: "remove", page: "mine" }, 409],
      [{ do: "dialog", page: "tools" }, 409],
      [{ do: "remove", page: "old" }, 409],
      [{ do: "back", page: "tools" }, 409],
      [{ do: "remove", page: "nothing" }, 400],
      [{ do: "add", name: "" }, 400],
      [{ do: "add", name: "Map", from: "add" }, 400],
      [{ do: "add", name: "Map", from: "old" }, 400],
      [{ do: "publish" }, 400],
    ] as const) assert.equal((await s.change(id, body)).status, status, JSON.stringify(body));
    assert.equal((await s.change(plain, { do: "remove", page: "tools" })).status, 400, "a list only to look at");
    assert.equal(asked.length, 0);
    const late = (page: string) => changePages(h.app, s.task, id, s.me, { do: "remove", page }, 20);
    assert.equal(await late("tool"), "late");
    assert.deepEqual((await s.question(id)).pages, PAGES);
    const less = PAGES.slice(0, 1);
    assert.equal((await s.reply(asked[0].changeId, { pages: less })).status, 200);
    assert.deepEqual((await s.question(id)).pages, less);
    assert.equal(await late("tools"), "late");
    assert.equal(await late("tools"), "late");
    assert.equal((await s.reply(asked[1].changeId, { pages: PAGES })).status, 404, "a newer one came");
    // answered: its list is what it was answered with
    await s.owner.post(`/api/tasks/${s.task}/comments/${id}/answer`, { choice: "approve" });
    assert.equal((await s.reply(asked[2].changeId, { pages: PAGES })).status, 409);
    assert.equal((await s.change(id, { do: "remove", page: "tools" })).status, 409);
    assert.deepEqual((await s.question(id)).pages, less);
  } finally {
    await h.close();
  }
});

test("nothing came of a person's words: the same card opens again, and no second one comes", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    setAgentVoice(true);
    const q1 = (await s.ask()).json.comment.id as string;
    await s.service("POST", `/api/service/chats/${s.chat}/agent-messages`, { agent: "designer", text: "Is this layout right?", question: { taskId: s.task, commentId: q1 } });
    await s.owner.post(`/api/tasks/${s.task}/comments/${q1}/answer`, { choice: "change", note: "Please keep the tools first." });
    assert.equal((await s.ask({ unchanged: true })).status, 400, "only beside replaces");
    const q2 = (await s.ask({ replaces: q1, unchanged: true })).json.comment.id as string;
    const carried = (h.app.svc.messages(s.chat) as any[]).filter((m) => m.meta.question).map((m) => m.meta.question.commentId);
    assert.deepEqual(carried, [q2]);
    assert.equal((await s.question(q2)).answer, null);
  } finally {
    await h.close();
  }
});

test("the web app: numbers, what stands below what, the count, and what a page can open from", () => {
  const said = (rows: PageRow[]): any[] => rows.map((r) => [r.number, r.page.id, ...(r.below.length ? [said(r.below)] : [])]);
  assert.deepEqual(said(pageRows(PAGES as any)), [["1", "tools", [["1.1", "tool", [["1.1.1", "reserve"]]], ["1.2", "add"]]], ["", "old"], ["2", "mine"]]);
  assert.equal(pageCount(PAGES as any), "5 screens", "a dialog counts like any other, a removed one doesn't");
  assert.equal(pageCount(PAGES.slice(0, 1) as any), "1 screen");
  // the step that works through the same ones says the same number
  const rows = [{ id: "pages", name: "Design pages", line: "", state: "done" }, ...PAGES.filter((p) => p.mark !== "removed").map((p, i) => ({ id: p.id, name: p.name, line: "", state: "done", under: "pages", number: String(i + 1) }))] as any;
  assert.equal(countOf(rows[0], rows), pageCount(PAGES as any));
  assert.deepEqual(opensFrom(PAGES as any).map((p) => p.id), ["tools", "tool", "mine"]);
});
