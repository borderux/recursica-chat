// SPDX-License-Identifier: AGPL-3.0-only
// The Board in the browser (web/src/screens/Board.tsx): columns, filters in the address, back and
// forward, a card with no status control (a task moves in its open window), a refused move going back,
// live updates, a card opening its task, and the phone layout with its filter sheet. Run: npm run build && node --test e2e/board.e2e.ts
// BOARD_SHOTS=<dir> also saves the screenshots for docs/screenshots.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { startApp, Client, waitFor, type Harness } from "../test/helpers.ts";
import { attachPlan, ensureGroup, renameGroup } from "../server/src/plangroups.ts";
import { stopTask } from "../server/src/taskstopped.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SHOTS = process.env.BOARD_SHOTS ?? "";
let h: Harness, browser: Browser, page: Page;
const ids: Record<string, string> = {};

const text = (p: Page) => p.evaluate(() => document.body.innerText);
const waitText = (p: Page, re: RegExp, what: string, ms = 20_000) => waitFor(async () => re.test(await text(p)), what, ms, 150);
/** The column a task's card is in, or "" when it isn't on the board. */
const columnOf = (p: Page, id: string) => p.evaluate((id) => document.querySelector(`[data-task="${id}"]`)?.closest("[data-col]")?.getAttribute("data-col") ?? "", id);
const waitColumn = (p: Page, id: string, col: string, what: string) => waitFor(async () => (await columnOf(p, id)) === col, what, 10_000, 100);
const shot = async (name: string) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `board-${name}.png`) as `${string}.png` });
};

before(async () => {
  h = await startApp();
  const owner = new Client(h.url);
  assert.equal((await owner.post("/api/setup", { email: "person-a@example.com", name: "Person A", password: "example-password-1", workspace: "Acme" })).status, 200);
  const me = (await owner.get("/api/me")).json.user.id;
  const people: Record<string, string> = {};
  for (const [name, email] of [
    ["Person B", "person-b@example.com"],
    ["Person C", "person-c@example.com"],
  ])
    people[name] = (await owner.post("/api/users", { email, name, password: "example-password-1", role: "member" })).json.user.id;
  const agent = async (name: string, handle: string, style: string, colour: string) =>
    (await owner.post("/api/agents", { name, handle, engine: "mock", sandbox: "local", roleTitle: "Agent", style, colour })).json.agent.id as string;
  const designer = await agent("Designer", "designer", "twin", "mint");
  const writer = await agent("Writer", "writer", "halo", "lilac");
  const researcher = await agent("Researcher", "researcher", "curly", "sky");
  const svc = h.app.svc;
  const launch = (await owner.post("/api/chats", { name: "acme launch", users: [people["Person B"]], agents: [designer, writer] })).json.chat.id;
  const app = (await owner.post("/api/chats", { name: "example-app", users: [people["Person C"]], agents: [researcher] })).json.chat.id;
  const pair = svc.agentsChat(designer, writer);
  ids.launch = launch;
  ids.app = app;
  ids.designer = designer;

  const task = (chatId: string, title: string, by: string, to: [string, string] | null, status = "todo", planId = "") => {
    const t = svc.createTask({ chatId, title, assigneeType: to?.[0] ?? "", assigneeId: to?.[1] ?? "", planId, createdBy: by });
    if (status !== "todo") svc.updateTask(t.id, { status });
    return t.id as string;
  };
  const plan = (chatId: string, planId: string, title: string, by: string, steps: string[]) =>
    svc.insertMessage({ chatId, authorType: "agent", authorId: by, kind: "plan", body: title, meta: { planId, steps: steps.map((s) => svc.task(s)) } });
  const lp = [
    (ids.draft = task(launch, "Draft the landing page", designer, ["agent", designer], "working", "plan_launch")),
    task(launch, "Review the copy", designer, ["agent", writer], "checking", "plan_launch"),
    (ids.hero = task(launch, "Pick the hero image", designer, ["agent", designer], "needs_you", "plan_launch")),
    (ids.publish = task(launch, "Publish the page", designer, ["agent", designer], "todo", "plan_launch")),
  ];
  plan(launch, "plan_launch", "Launch plan", designer, lp);
  svc.setTaskProgress(ids.draft, "Step 3 of 8");
  const rp = [
    task(app, "Collect the changes", researcher, ["agent", researcher], "done", "plan_notes"),
    (ids.summary = task(app, "Write the summary", researcher, ["agent", researcher], "working", "plan_notes")),
    task(app, "Send the notes to Person C", researcher, ["user", people["Person C"]], "todo", "plan_notes"),
  ];
  plan(app, "plan_notes", "Release notes", researcher, rp);
  svc.setTaskProgress(ids.summary, "Section 2 of 5");
  ids.budget = task(launch, "Approve the budget", designer, ["user", me], "needs_you");
  task(launch, "Book the venue", people["Person B"], ["user", people["Person B"]], "cancelled");
  ids.analytics = task(app, "Check the analytics", me, ["user", people["Person C"]]);
  task(pair, "Agree on the tone of voice", designer, ["agent", writer]);
  task(launch, "Set up the repo", me, ["user", me], "done");
  ids.old = task(app, "Clean up old drafts", me, ["user", me], "done");
  // spread the last updates out, and one done task past the 14-day window
  const at = Date.now();
  const rows = h.app.db.prepare("SELECT id FROM tasks ORDER BY created_at").all() as any[];
  rows.forEach((r, i) => h.app.db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(at - (i * 37 + 3) * 60_000, r.id));
  h.app.db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(at - 20 * 86400_000, ids.old);

  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--window-size=1440,960"] });
  page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 960 });
  page.on("pageerror", (e) => console.error("PAGE ERROR", e.message));
  await page.goto(h.url, { waitUntil: "networkidle0" });
  await page.waitForSelector("#em");
  await page.type("#em", "person-a@example.com");
  await page.type("#pw", "example-password-1");
  await page.click("button.btn.primary.lg");
  await waitText(page, /Chats/, "signed in");
});
after(async () => {
  await browser?.close();
  await h?.close();
});

const badge = () => page.evaluate(() => document.querySelector('.rail a[aria-label="Board"] .badge')?.textContent ?? "");

test("the rail: the Board icon carries the number of cards in Needs input, live; Needs input and Tasks have no icon", async () => {
  await waitFor(async () => (await badge()) === "2" || null, "two cards wait", 10_000, 100);
  assert.equal(await page.$('.rail a[aria-label="Needs input"], .rail a[aria-label="Tasks"]'), null);
  assert.match((await page.$eval('.rail a[aria-label="Board"]', (a) => a.getAttribute("title"))) ?? "", /^Board: 2 waiting under Needs input$/);
  h.app.svc.updateTask(ids.budget, { status: "working" });
  await waitFor(async () => (await badge()) === "1" || null, "one left the column", 10_000, 100);
  h.app.svc.updateTask(ids.budget, { status: "needs_you" });
  await waitFor(async () => (await badge()) === "2" || null, "and back", 10_000, 100);
});

test("old addresses lead on: /needs and /tasks to the whole board, a chat's tasks to its part, a task to its card", async () => {
  const at = async (from: string, to: string) => {
    await page.goto(`${h.url}${from}`, { waitUntil: "networkidle0" });
    await waitFor(() => page.url() === `${h.url}${to}`, `${from} leads to ${to}`);
    await page.waitForSelector("[data-col]");
    assert.equal(await page.evaluate(() => document.querySelector(".rail a.on")?.getAttribute("aria-label")), "Board", from);
  };
  await at("/needs", "/board");
  await at("/needs/ap_missing", "/board");
  await at("/tasks", "/board");
  assert.equal(await page.$$eval("[data-col]", (l) => l.length), 4, "no filter: every column");
  await at(`/tasks/${ids.launch}`, `/board?chat=${ids.launch}`);
  await waitFor(async () => (await columnOf(page, ids.hero)) !== "" && (await columnOf(page, ids.summary)) === "", "that chat's cards alone");
  await at(`/tasks/${ids.hero}`, `/board?task=${ids.hero}`);
  await page.waitForSelector("[role=dialog]");
  // from a chat: the button in its head, then Back is the chat again
  await page.goto(`${h.url}/chats/${ids.launch}`, { waitUntil: "networkidle0" });
  await (await page.waitForSelector('.main button[aria-label="Board"]'))!.click();
  await waitFor(() => page.url() === `${h.url}/board?chat=${ids.launch}`, "the chat's part of the board");
  await page.goBack({ waitUntil: "networkidle0" });
  await waitFor(() => page.url().startsWith(`${h.url}/chats/${ids.launch}`), "back in the chat");
  // a task found by the search opens its card
  await page.goto(`${h.url}/search?q=hero`, { waitUntil: "networkidle0" });
  const [row] = await page.$$("xpath/.//li[contains(., 'Pick the hero image')]");
  assert.ok(row, "the search finds the task");
  await row.click();
  await waitFor(() => page.url() === `${h.url}/board?chat=${ids.launch}&task=${ids.hero}`, "its card, over its chat's part of the board");
  await page.goto(`${h.url}/chats`, { waitUntil: "networkidle0" });
});

test("the board shows every chat's tasks in four columns, from the rail", async () => {
  await page.click('a[aria-label="Board"]');
  await page.waitForSelector("[data-col=done] [data-task]");
  await waitText(page, /Launch plan[\s\S]*Release notes|Release notes[\s\S]*Launch plan/, "plan titles on the cards");
  const t = await text(page);
  for (const label of ["To do", "Needs input", "In progress", "Done"]) assert.ok(t.includes(label), label);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("[data-col]")].map((c) => c.getAttribute("data-col"))), ["todo", "needs_you", "progress", "done"], "Needs you between To do and In progress");
  assert.equal(await columnOf(page, ids.hero), "needs_you");
  assert.equal(await columnOf(page, ids.publish), "todo");
  assert.equal(await columnOf(page, ids.draft), "progress");
  assert.match(t, /Step 3 of 8/, "the progress line");
  assert.match(t, /Checking/, "a checking task's mark");
  assert.match(t, /Canceled/, "a canceled task's mark");
  assert.doesNotMatch(t, /Cancelled/, "American English");
  assert.match(t, /Agree on the tone of voice/, "an agents-only chat's task");
  assert.equal(await columnOf(page, ids.old), "", "a done task older than 14 days is left out");
  assert.match(t, /Show all \(1 older\)/);
  assert.ok(!(await page.content()).includes("—"), "no em dashes in the UI");
  const wide = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  assert.ok(wide, "no sideways page scroll");
  await shot("desktop");
});

test("filters live in the address: reload and back and forward keep them", async () => {
  await page.select('select[aria-label="Chat"]', ids.app);
  await waitFor(() => page.url().includes(`chat=${ids.app}`), "chat in the address");
  await waitFor(async () => (await columnOf(page, ids.hero)) === "", "other chats' cards leave");
  assert.equal(await columnOf(page, ids.summary), "progress");
  await page.select('select[aria-label="Agent"]', ids.designer);
  await waitFor(() => page.url().includes(`agent=${ids.designer}`), "agent in the address");
  await waitFor(async () => (await columnOf(page, ids.summary)) === "", "no designer tasks in that chat");
  await page.goBack();
  await waitColumn(page, ids.summary, "progress", "back: the chat filter alone");
  assert.ok(!page.url().includes("agent="));
  await page.reload({ waitUntil: "networkidle0" });
  await waitColumn(page, ids.summary, "progress", "after a reload");
  assert.equal(await page.$eval('select[aria-label="Chat"]', (e) => (e as HTMLSelectElement).value), ids.app);
  await page.goForward();
  await waitFor(async () => (await columnOf(page, ids.summary)) === "", "forward: both filters again");
  await page.goto(`${h.url}/board?done=all`, { waitUntil: "networkidle0" });
  await waitColumn(page, ids.old, "done", "done=all shows the older done task");
  const [recent] = await page.$$("xpath/.//button[contains(., 'Last 14 days')]");
  await recent.click();
  await waitFor(() => !page.url().includes("done="), "the default stays out of the address");
});

const DIALOG = '.overlay [role="dialog"]';
/** Opens a card's task and picks a status in its window's menu. */
const moveInWindow = async (id: string, status: string) => {
  await page.click(`[data-task="${id}"] .board-card-t b`);
  await page.waitForSelector(`${DIALOG} select[aria-label="Status"]`);
  await page.select(`${DIALOG} select[aria-label="Status"]`, status);
};
const closeWindow = async () => {
  await page.keyboard.press("Escape");
  await waitFor(() => page.url().endsWith("/board"), "closed");
};

test("a card has no status control and doesn't drag: a task moves in its open window", async () => {
  await page.goto(`${h.url}/board`, { waitUntil: "networkidle0" });
  await page.waitForSelector(`[data-task="${ids.analytics}"]`);
  for (const id of [ids.analytics, ids.publish]) {
    assert.equal(await page.$$(`[data-task="${id}"] select, [data-task="${id}"] button`).then((l) => l.length), 0, "no menu or button on the card");
    assert.equal(await page.$eval(`[data-task="${id}"]`, (e) => e.getAttribute("draggable")), null, "not draggable");
  }
  await moveInWindow(ids.analytics, "done");
  await waitFor(() => h.app.svc.task(ids.analytics).status === "done", "saved as done");
  await waitColumn(page, ids.analytics, "done", "the card moves to Done behind the window");
  await closeWindow();
});

test("a move the server refuses goes back", async () => {
  await page.setRequestInterception(true);
  const refuse = (r: any) => (r.method() === "PATCH" && r.url().includes("/api/tasks/") ? r.respond({ status: 404, contentType: "application/json", body: '{"error":"no such task"}' }) : r.continue());
  page.on("request", refuse);
  try {
    await moveInWindow(ids.budget, "done");
    await waitText(page, /No such task/, "the error shows");
    await waitColumn(page, ids.budget, "needs_you", "back in Needs you");
    assert.equal(h.app.svc.task(ids.budget).status, "needs_you");
  } finally {
    page.off("request", refuse);
    await page.setRequestInterception(false);
  }
  await closeWindow();
});

test("live: a change on the server moves the card, and a new task appears", async () => {
  h.app.svc.updateTask(ids.hero, { status: "todo" });
  await waitColumn(page, ids.hero, "todo", "moved live");
  const t = h.app.svc.createTask({ chatId: ids.launch, title: "A task added just now", createdBy: ids.designer });
  await waitColumn(page, t.id, "todo", "new task live");
});

test("a card says its plan, then its plan group once it's in one, live; a task on its own says neither", async () => {
  const part = (id: string) => page.$eval(`[data-task="${id}"] .board-card-plan`, (e) => `${e.previousElementSibling?.textContent}: ${e.textContent}`).catch(() => "");
  assert.equal(await part(ids.publish), "Task list: Launch plan");
  assert.equal(await part(ids.budget), "", "a task in no plan");
  const name = "The spring launch of the example app, with its landing page and its emails";
  const g = ensureGroup(h.app.db, { key: "example:launch", name }).group;
  attachPlan(h.app, g.id, "plan_launch", ids.launch);
  await waitFor(async () => (await part(ids.publish)) === `Goal: ${name}`, "the group, live", 10_000, 100);
  assert.match((await page.$eval(`[data-task="${ids.publish}"]`, (e) => e.getAttribute("aria-label"))) ?? "", /^Publish the page\. Goal: The spring launch/, "a screen reader hears it too");
  const line = await page.$eval(`[data-task="${ids.publish}"] .board-card-plan`, (e) => ({ cut: e.scrollWidth > e.clientWidth, title: e.getAttribute("title"), inside: e.getBoundingClientRect().right <= e.closest("[data-task]")!.getBoundingClientRect().right }));
  assert.deepEqual(line, { cut: true, title: name, inside: true }, "a long name is cut to one line, whole on hover");
  await shot("card-goal");
  renameGroup(h.app, g.id, "Spring launch");
  await waitFor(async () => (await part(ids.publish)) === "Goal: Spring launch", "its new name, live", 10_000, 100);
});

test("a task that needs an agent who isn't in the chat: the card names it; one button adds it, with no Try again, and the work goes on", async () => {
  stopTask(h.app, ids.publish, { summary: "{agent} isn't in this chat, so I can't ask for the review.", reason: "", retry: "build landing-page", missing: { agent: "researcher", job: "the researcher" } });
  const t = h.app.svc.task(ids.publish);
  h.app.svc.bus.emitEvent({ type: "task", chatId: t.chatId, task: t });
  const words = (sel: string) => page.$eval(sel, (e) => (e as HTMLElement).innerText.replace(/\s+/g, " ").trim()).catch(() => "");
  await waitFor(async () => (await words(`[data-task="${ids.publish}"] [data-stopped-card]`)) === "Stopped Researcher isn't in this chat, so I can't ask for the review.", "the card's sentence", 10_000, 100);
  await page.click(`[data-task="${ids.publish}"] .board-card-t b`);
  await page.waitForSelector(`${DIALOG} [data-stopped]`);
  assert.equal(await words(`${DIALOG} [data-stopped]`), "Stopped Researcher isn't in this chat, so I can't ask for the review. Add Researcher to this chat");
  await shot("missing-agent");
  await page.click(`${DIALOG} [data-add-agent]`);
  await page.waitForSelector(`${DIALOG} [data-retrying]`, { timeout: 10_000 });
  const last = h.app.db.prepare("SELECT body FROM messages WHERE chat_id = ? AND author_type = 'system' ORDER BY ts DESC LIMIT 1").get(ids.launch) as { body: string };
  assert.equal(last.body, "Person A added Researcher.");
  assert.ok(h.app.svc.chatAgents(ids.launch).some((x) => x.handle === "researcher"), "added");
  await closeWindow();
});

test("clicking a card opens its task over the board, not its chat (more in board-task.e2e.ts)", async () => {
  await page.click(`[data-task="${ids.draft}"] .board-card-t b`);
  await waitFor(() => page.url().endsWith(`/board?task=${ids.draft}`), "the task in the address");
  await page.waitForSelector(`${DIALOG} .bt`);
  await closeWindow();
});

test("phone: one column under tabs, short cards, and the filters in a sheet", async () => {
  // put the board back as it was seeded, for the screenshots
  h.app.svc.updateTask(ids.hero, { status: "needs_you" });
  h.app.db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(Date.now() - 63 * 60_000, ids.hero);
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.goto(`${h.url}/board`, { waitUntil: "networkidle0" });
  await page.waitForSelector("[data-col=needs_you] [data-task]");
  const m = await page.evaluate(() => {
    const cols = document.querySelector(".board-cols")!;
    return { page: document.documentElement.scrollWidth, view: window.innerWidth, inner: cols.scrollWidth, box: cols.clientWidth };
  });
  assert.ok(m.page <= m.view, `no sideways page scroll (${m.page} > ${m.view})`);
  assert.ok(m.inner > m.box, "the columns stand side by side, to swipe");
  const tab = () => page.$eval('.board-tabs [aria-pressed="true"]', (e) => e.getAttribute("data-tab"));
  const seen = () => page.evaluate(() => [...document.querySelectorAll("[data-col]")].filter((e) => Math.abs(e.getBoundingClientRect().left) < 2 && Math.abs(e.getBoundingClientRect().width - window.innerWidth) < 2).map((e) => e.getAttribute("data-col")));
  assert.equal(await tab(), "needs_you", "a card waits, so it opens there");
  assert.deepEqual(await seen(), ["needs_you"], "one column, over the full width");
  assert.equal(await page.$eval('.board-tabs [data-tab="needs_you"] .board-tab-n', (e) => e.textContent), String(await page.$$eval("[data-col=needs_you] [data-task]", (l) => l.length)), "its count");
  const words = await page.$eval(`[data-task="${ids.hero}"]`, (e) => (e as HTMLElement).innerText);
  assert.match(words, /Designer/);
  assert.doesNotMatch(words, /Task list|Goal|Assignee|Updated/, "those stand in the open card");
  await page.tap('.board-tabs [data-tab="progress"]');
  await waitFor(async () => (await seen())[0] === "progress" && (await tab()) === "progress", "a tap goes to it", 5000, 100);
  await page.$eval(".board-cols", (e) => e.scrollTo({ left: e.scrollLeft + window.innerWidth, behavior: "instant" }));
  await waitFor(async () => (await tab()) === "done", "swiping moves the tab", 5000, 100);
  const low = await page.$$eval(".board-top button, .board-tabs button, .rail a, .rail button, .board-col button", (l) => l.filter((e) => e.getClientRects().length && e.getBoundingClientRect().height < 44).map((e) => (e as HTMLElement).innerText || e.getAttribute("aria-label")));
  assert.deepEqual(low, [], "big enough for a thumb");
  await shot("phone");
  const btn = await page.waitForSelector(".board-filter-btn", { visible: true });
  await btn!.click();
  await page.waitForSelector(".board-sheet select[aria-label=Chat]", { visible: true });
  await page.select(".board-sheet select[aria-label=Chat]", ids.launch);
  await waitFor(() => page.url().includes(`chat=${ids.launch}`), "the sheet's filter in the address");
  await shot("phone-filters");
  const [done] = await page.$$("xpath/.//div[contains(@class,'modal-f')]//button[contains(., 'Done')]");
  await done.click();
  await waitText(page, /Filters \(1\)/, "the button counts the filter");
});

test("tablet: the same tabs, with the cards two side by side; from 1024 pixels on, four columns", async () => {
  await page.setViewport({ width: 768, height: 1024, isMobile: true, hasTouch: true });
  await page.goto(`${h.url}/board`, { waitUntil: "networkidle0" });
  await page.waitForSelector('.board-tabs [data-tab="todo"]');
  await page.tap('.board-tabs [data-tab="todo"]');
  await waitFor(() => page.$eval('.board-tabs [data-tab="todo"]', (e) => e.getAttribute("aria-pressed") === "true"), "To do", 5000, 100);
  const tops = await page.$$eval("[data-col=todo] [data-task]", (l) => l.map((e) => Math.round(e.getBoundingClientRect().top)));
  assert.ok(tops.length > 1 && tops[0] === tops[1], `two side by side: ${tops}`);
  await page.setViewport({ width: 1024, height: 768 });
  await page.goto(`${h.url}/board`, { waitUntil: "networkidle0" });
  await page.waitForSelector("[data-col=done] [data-task]");
  assert.equal(await page.$(".board-tabs"), null);
  const rights = await page.$$eval("[data-col]", (l) => l.map((e) => e.getBoundingClientRect().right));
  assert.ok(rights.length === 4 && rights.every((r) => r <= 1024), `all four fit: ${rights}`);
});
