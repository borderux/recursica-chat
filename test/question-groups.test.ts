// SPDX-License-Identifier: AGPL-3.0-only
// Several questions on one card (server/src/questiongroups.ts, web/src/questiongroups.ts), several pictures on one
// (server/src/questionpictures.ts), and the goal above a message (web/src/groupabove.ts). Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { askPreview } from "../server/src/groupspreview.ts";
import { groupsSaid } from "../server/src/questiongroups.ts";
import { answeredLine } from "../server/src/answersentence.ts";
import { answerParts, chosenLine } from "../web/src/answersentence.ts";
import { canSend, choose, firstMissing, groupsBody, needs, startOf, typed } from "../web/src/questiongroups.ts";
import { groupAbove } from "../web/src/groupabove.ts";

const GROUPS = [
  { id: "header", label: "Header", many: true as const, choices: [{ value: "logo", label: "Logo", recommended: true as const }, { value: "search", label: "Search" }, { value: "account", label: "Account" }] },
  { id: "theme", label: "Which theme?", choices: [{ value: "standard", label: "Standard theme", recommended: true as const }, { value: "upload", label: "Upload an export", file: true as const }, { value: "repo", label: "From a repo", note: true as const }] },
  { id: "decide", label: "What will they decide?", own: true as const, choices: [] },
];
const START = [{ value: "start", label: "Start" }];
const PNG = Buffer.from("89504e470d0a1a0a0000000d494844520000002800000014080200000000000000", "hex");

async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const designer = await mockAgent(owner, "designer");
  for (const c of [["service-create", "example-service"], ["service-drive", "example-service", "designer"]]) serviceCommand(h.app.db, c[0], c.slice(1));
  const token = serviceCommand(h.app.db, "service-token", ["example-service"]).stdout ?? "";
  const service = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  const chat = (await owner.post("/api/chats", { name: "acme launch", agents: [designer.id] })).json.chat;
  const plan = (key: string) => service("POST", `/api/service/chats/${chat.id}/plans`, { agent: "designer", title: "Page", steps: ["Plan the page"], planGroup: { key, name: key } });
  const task = (await plan("example-page")).json.tasks[0];
  const ask = (extra: Record<string, unknown> = {}) => service("POST", `/api/service/tasks/${task.id}/comments`, { body: "Is this right?", title: "Is this right?", choices: START, groups: GROUPS, ...extra });
  const answer = (id: string, body: unknown) => owner.post(`/api/tasks/${task.id}/comments/${id}/answer`, body);
  const question = async (id: string) => ((await owner.get(`/api/tasks/${task.id}/comments`)).json.comments as any[]).find((c) => c.id === id);
  /** the agent's picture, as its service sends it */
  const draw = async (id: string, body: Buffer) => (await fetch(`${h.url}/api/service/previews/${id}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: new Uint8Array(body) })).status;
  return { owner, draw, service, chat, plan, task, ask, answer, question, status: () => h.app.svc.task(task.id).status };
}

test("several questions on one card are answered at once: every group is in the answer, and one line says all of it", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const asked = await s.ask();
    assert.equal(asked.status, 201, JSON.stringify(asked.json));
    assert.deepEqual(asked.json.comment.groups, GROUPS);
    const id = asked.json.comment.id;
    const theme = { theme: { values: ["standard"] } };
    for (const [groups, why] of [
      [{}, /"Which theme\?": choose one/],
      [{ theme: { values: ["standard", "repo"] } }, /"Which theme\?": "From a repo" needs a line of text/],
      [{ theme: { values: ["standard", "upload"], files: ["x"] } }, /choose one/],
      [{ theme: { values: ["repo"] } }, /needs a line of text/],
      [{ theme: { values: ["upload"] } }, /files/],
      [{ theme: { values: ["other"] } }, /values must be a list of its choices/],
      [{ ...theme, header: { values: ["logo", "logo"] } }, /each once/],
      [{ ...theme, header: { values: [], text: "Blue" } }, /"Header" takes no text/],
      [{ ...theme, footer: { values: [] } }, /groups has footer/],
    ] as const) {
      const r = await s.answer(id, { choice: "start", groups });
      assert.equal(r.status, 400, JSON.stringify(groups));
      assert.match(r.json.error, why);
    }
    assert.equal((await s.answer(id, { choice: "go", groups: theme })).status, 400);
    assert.equal(s.status(), "needs_you", "a refused answer changes nothing");
    const r = await s.answer(id, { choice: "start", groups: { header: { values: ["search", "logo"] }, theme: { values: ["repo"], text: "acme/example-theme" } } });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const said = "Header: Logo, Search. Which theme: From a repo (acme/example-theme)";
    assert.equal(r.json.comment.body, said);
    assert.equal(s.status(), "working");
    const q = await s.question(id);
    assert.deepEqual([q.answer.choice, q.answer.groups], ["start", { header: { values: ["logo", "search"] }, theme: { values: ["repo"], text: "acme/example-theme" }, decide: { values: [] } }]);
    assert.equal(chosenLine(answerParts(q)!, "Person A"), `${said}, chosen by Person A`);
    assert.ok(answeredLine(q, "Person A", "10:00").includes(said));
    assert.equal((await s.answer(id, { choice: "start", groups: theme })).status, 409);
  } finally {
    await h.close();
  }
});

test("groups in a window: the other choices stay, only what changed is said, and nothing changed is no answer", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const choices = [{ value: "approve", label: "Accept layout" }, { value: "change", label: "Ask for a change", note: true }];
    const more = { choices, groups: GROUPS.slice(0, 2), groupsButton: "Edit layout" };
    const one = (await s.ask(more)).json.comment.id;
    assert.equal((await s.answer(one, { choice: "approve", groups: {} })).status, 400);
    assert.match((await s.answer(one, { choice: "groups", groups: { header: { values: ["logo"] }, theme: { values: ["standard"] } } })).json.error, /Nothing is changed yet/);
    const r = await s.answer(one, { choice: "groups", groups: { header: { values: [] }, theme: { values: ["standard"] } } });
    assert.equal(r.json.comment.body, "Header: none");
    const two = (await s.ask(more)).json.comment.id;
    assert.equal((await s.answer(two, { choice: "approve" })).json.comment.body, "Accept layout");
  } finally {
    await h.close();
  }
});

test("groups that don't fit are 400 with the reason, and ask nothing", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const g = (x: object) => ({ groups: [{ id: "a", label: "A", choices: [{ value: "x", label: "X" }], ...x }] });
    for (const [extra, why] of [
      [{ groups: [] }, /1 to 4/],
      [g({ choices: [] }), /needs own: true/],
      [g({ own: true, choices: [{ value: "x", label: "X", note: true }] }), /none of its choices takes a note/],
      [g({ choices: [{ value: "x", label: "X", recommended: true }, { value: "y", label: "Y", recommended: true }] }), /at most one is recommended/],
      [g({ choices: [{ value: "x", label: "X", file: true, note: true }] }), /not both/],
      [{ choices: [...START, { value: "no", label: "No" }] }, /one choice, the button that sends them/],
      [{ ownAnswer: true }, /no ownAnswer/],
      [{ pick: { many: true } }, /not both/],
      [{ groups: undefined, choices: [{ value: "a", label: "A" }, { value: "b", label: "B" }], groupsButton: "Edit" }, /for a question with groups/],
    ] as const) {
      const r = await s.ask(extra);
      assert.equal(r.status, 400, JSON.stringify(extra));
      assert.match(r.json.error, why);
    }
    assert.equal(s.status(), "todo");
  } finally {
    await h.close();
  }
});

test("a card has several pictures, each a file on its task with a name", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const up = async (name: string) => {
      const r = (await s.service("POST", `/api/service/tasks/${s.task.id}/files`, { name, data: PNG.toString("base64") })).json;
      return (r.file ?? r.files?.[0]).id as string;
    };
    const pictures = [{ file: await up("list.png"), label: "Order list" }, { file: await up("form.png"), label: "Order form" }];
    const plain = { groups: undefined, choices: [{ value: "approve", label: "Accept plan" }, { value: "change", label: "Ask for a change", note: true }] };
    const r = await s.ask({ ...plain, pictures });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.deepEqual((await s.question(r.json.comment.id)).pictures, pictures);
    await s.answer(r.json.comment.id, { choice: "approve" });
    for (const bad of [{ pictures: [] }, { pictures: [pictures[0], pictures[0]] }, { pictures: [{ file: "x", label: "X" }] }, { pictures, picture: { file: pictures[0].file, alt: "List" } }]) assert.equal((await s.ask({ ...plain, ...bad })).status, 400, JSON.stringify(bad));
  } finally {
    await h.close();
  }
});

test("on the card: what's suggested is ticked, and the button waits for what a choice needs", () => {
  const [header, theme, decide] = GROUPS;
  const now = startOf(GROUPS);
  assert.deepEqual([now.header.values, now.theme.values], [["logo"], ["standard"]]);
  assert.ok(canSend(GROUPS, now, false));
  assert.ok(!canSend(GROUPS, now, true), "a window with nothing changed sends nothing");
  assert.ok(canSend(GROUPS, { ...now, header: choose(header, now.header, "account") }, true));
  assert.deepEqual(choose(header, { values: ["search"], text: "", files: 0 }, "logo").values, ["logo", "search"]);
  const repo = choose(theme, now.theme, "repo");
  assert.ok(!canSend(GROUPS, { ...now, theme: repo }, false));
  assert.ok(canSend(GROUPS, { ...now, theme: typed(theme, repo, "acme/example-theme") }, false));
  const file = choose(theme, now.theme, "upload");
  assert.ok(!canSend(GROUPS, { ...now, theme: file }, false));
  assert.deepEqual(groupsBody(GROUPS, { ...now, theme: { ...file, files: 1 }, decide: typed(decide, now.decide, " Which van ") }, { theme: ["f1"] }), { header: { values: ["logo"] }, theme: { values: ["upload"], files: ["f1"] }, decide: { values: [], text: "Which van" } });
  // nothing suggested where only one can be true: a person chooses first
  assert.ok(!canSend([{ ...theme, choices: theme.choices.map(({ value, label }) => ({ value, label })) }], { theme: { values: [], text: "", files: 0 } }, false));
  // words of their own stand in place of a choice
  const either = { ...theme, own: true as const, choices: [{ value: "a", label: "A" }] };
  assert.deepEqual(typed(either, { values: ["a"], text: "", files: 0 }, "Mine").values, []);
  assert.equal(choose(either, { values: [], text: "Mine", files: 0 }, "a").text, "");
});

test("a message says its goal only while two goals are open", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const say = (more: object) => s.service("POST", `/api/service/chats/${s.chat.id}/agent-messages`, { agent: "designer", text: "The page is ready.", ...more });
    assert.equal((await say({ about: "x" })).status, 400);
    const m = h.app.svc.message((await say({ about: s.task.id })).json.messageId)! as any;
    assert.equal(m.meta.about, s.task.id);
    const goals = () => (h.app.db.prepare("SELECT g.*, p.plan_id FROM plan_groups g JOIN plan_group_plans p ON p.group_id = g.id").all() as any[]).map((r) => ({ id: r.id, name: r.name, createdAt: 0, plans: [r.plan_id] }));
    const tasks = () => h.app.svc.tasks() as any[];
    assert.equal(groupAbove(m, goals(), tasks()), "");
    const other = (await s.plan("other-page")).json.tasks[0];
    assert.equal(groupAbove(m, goals(), tasks()), "example-page");
    assert.equal(groupAbove({ ...m, meta: { planId: tasks().find((t) => t.id === other.id).planId } }, goals(), tasks()), "other-page");
    assert.equal(groupAbove({ ...m, meta: {} }, goals(), tasks()), "", "one that is about nothing says nothing");
    h.app.svc.updateTask(other.id, { status: "done" });
    assert.equal(groupAbove(m, goals(), tasks()), "");
  } finally {
    await h.close();
  }
});

test("the window's picture follows each click: the agent draws what is ticked, only the last click counts, and nothing is answered", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const { app } = h, asked: any[] = [];
    app.driven.previewAsked = (_sid: string, a: object) => void asked.push(a);
    assert.equal((await s.service("GET", "/api/service/features")).json.groupsPreview, true);
    const groups = GROUPS.slice(0, 1), window = { groups, groupsButton: "Edit layout", choices: [{ value: "approve", label: "Accept layout" }] };
    assert.equal((await s.ask({ ...window, groupsButton: undefined, groupsPreview: true })).status, 400);
    const plain = (await s.ask(window)).json.comment, q = (await s.ask({ ...window, groupsPreview: true })).json.comment;
    assert.deepEqual([plain.groupsPreview, q.groupsPreview], [undefined, true]);
    const owner = s.owner, ask = (values: string[], id = q.id) => fetch(h.url + `/api/tasks/${s.task.id}/comments/${id}/preview`, { method: "POST", headers: { "content-type": "application/json", origin: new URL(h.url).origin, cookie: owner.cookie }, body: JSON.stringify({ groups: { header: { values } } }) });
    const draw = (id: string, body: Buffer) => s.draw(id, body);
    assert.equal((await ask(["logo"], plain.id)).status, 400);
    assert.equal((await ask(["nothing"])).status, 400);
    const [one, two] = [ask(["logo"]), new Promise((r) => setTimeout(r, 60)).then(() => ask(["logo", "search"]))];
    assert.equal((await one).status, 204, "a later click takes its place");
    assert.deepEqual(asked.map((a) => a.groups.header.values), [["logo"], ["logo", "search"]]);
    assert.equal(await draw(asked[0].previewId, PNG), 404);
    assert.equal(await draw(asked[1].previewId, Buffer.from("<svg/>")), 400);
    assert.equal(await draw(asked[1].previewId, PNG), 200);
    const got = await two;
    assert.deepEqual([got.status, got.headers.get("content-type"), Buffer.from(await got.arrayBuffer()).equals(PNG)], [200, "image/png", true]);
    assert.equal((await s.question(q.id)).answer, null);
    assert.equal(await askPreview(app, s.task.id, q.id, h.app.db.prepare("SELECT id FROM users LIMIT 1").get()!.id as string, { header: { values: [] } }, 20), "late");
    await s.answer(q.id, { choice: "groups", groups: { header: { values: ["search"] } } });
    assert.equal((await ask(["logo"])).status, 409);
  } finally {
    await h.close();
  }
});

test("each change from a window has its own line in the person's message", () => {
  const groups = [GROUPS[0], { id: "menu", label: "Menu", choices: [{ value: "left", label: "Down the left side" }, { value: "top", label: "Across the top", recommended: true as const }] }];
  const now = { header: { values: ["logo", "search"] }, menu: { values: ["left"] } };
  assert.equal(groupsSaid(groups, now, true, "\n"), "Header: Logo, Search\nMenu: Down the left side");
});

test("a group that needs an answer says so in its own words, on the server and on the card", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const theme = { id: "theme", label: "Theme", choices: [{ value: "standard", label: "Standard theme" }], need: "Choose a theme" };
    const studies = { id: "studies", label: "Which studies?", many: true, choices: [{ value: "one", label: "Example study" }, { value: "none", label: "None" }], need: "Choose the studies, or None" };
    const asked = await s.ask({ groups: [theme, studies] });
    assert.deepEqual(asked.json.comment.groups, [theme, studies]);
    const id = asked.json.comment.id;
    assert.equal((await s.answer(id, { choice: "start", groups: {} })).json.error, "Choose a theme");
    assert.equal((await s.answer(id, { choice: "start", groups: { theme: { values: ["standard"] } } })).json.error, "Choose the studies, or None");
    assert.equal((await s.ask({ groups: [{ ...theme, need: "" }] })).status, 400);
    const g = asked.json.comment.groups;
    let now = startOf(g);
    assert.deepEqual([firstMissing(g, now)?.id, needs(g[0], now.theme)], ["theme", "Choose a theme"]);
    now = { ...now, theme: choose(g[0], now.theme, "standard") };
    assert.deepEqual([firstMissing(g, now)?.id, needs(g[0], now.theme)], ["studies", ""], "what is ticked already stays");
    now = { ...now, studies: choose(g[1], now.studies, "none") };
    assert.equal(firstMissing(g, now), undefined);
    const bare = (x: object) => ({ id: "a", label: "Theme", choices: [{ value: "x", label: "X" }], ...x }) as any;
    const none = { values: [], text: "", files: 0 };
    assert.deepEqual([needs(bare({}), none), needs(bare({ label: "Which theme?" }), none), needs(bare({ choices: [{ value: "x", label: "From a repo", note: true }] }), { ...none, values: ["x"] })], ["Theme: choose one", "Answer this one: Which theme?", '"From a repo" needs a line of text']);
  } finally {
    await h.close();
  }
});
