// SPDX-License-Identifier: AGPL-3.0-only
// The number on the rail's Board icon in the browser (web/src/ui/needsyoubadge.tsx): a count of the Board's
// cards in Needs input, live as tasks move in and out; the board it opens, with no filter; one column and
// back; the old Needs you screen's addresses leading on; no count at 0; the phone. Generic names only.
// Run: npm run build && node --test e2e/needs-you-badge.e2e.ts
// NEEDS_YOU_SHOTS=<dir> also saves screenshots.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { startApp, Client, waitFor, type Harness } from "../test/helpers.ts";
import { setArchived } from "../server/src/archive.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SHOTS = process.env.NEEDS_YOU_SHOTS ?? "";
let h: Harness, browser: Browser, page: Page;
const ids: Record<string, string> = {};

const ICON = '.rail a[aria-label="Board"]';
const text = (p: Page) => p.evaluate(() => document.body.innerText);
const waitText = (p: Page, re: RegExp, what: string, ms = 20_000) => waitFor(async () => re.test(await text(p)), what, ms, 150);
/** The number on the icon, or 0 when it shows none. */
const badge = () => page.evaluate(() => Number(document.querySelector(".rail-numbered .badge")?.textContent ?? 0));
const waitBadge = (n: number, what: string) => waitFor(async () => (await badge()) === n || null, `${what} (badge ${n})`, 10_000, 100);
const columns = () => page.evaluate(() => [...document.querySelectorAll("[data-col]")].map((c) => c.getAttribute("data-col")));
const cards = (col: string) => page.evaluate((col) => [...document.querySelectorAll(`[data-col="${col}"] [data-task]`)].map((c) => c.getAttribute("data-task")), col);
const railOn = () => page.evaluate(() => document.querySelector(".rail a.on")?.getAttribute("aria-label") ?? "");
const shot = async (name: string, full = false) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `needs-you-${name}.png`) as `${string}.png`, fullPage: full });
};

before(async () => {
  h = await startApp();
  const owner = new Client(h.url);
  assert.equal((await owner.post("/api/setup", { email: "person-a@example.com", name: "Person A", password: "example-password-1", workspace: "Acme" })).status, 200);
  const me = (await owner.get("/api/me")).json.user.id;
  const other = (await owner.post("/api/users", { email: "person-b@example.com", name: "Person B", password: "example-password-1", role: "member" })).json.user.id;
  const designer = (await owner.post("/api/agents", { name: "Designer", handle: "designer", engine: "mock", sandbox: "local", roleTitle: "Agent", style: "twin", colour: "mint" })).json.agent.id;
  const svc = h.app.svc;
  const launch = (await owner.post("/api/chats", { name: "acme launch", agents: [designer] })).json.chat.id;
  // a chat Person A isn't in: as an admin they get its live events, but their board leaves it out
  const theirs = svc.createChat("group", "example-app", other, [{ type: "user", id: other }, { type: "agent", id: designer }]);
  const task = (chatId: string, title: string, status: string, to: [string, string] = ["agent", designer]) => {
    const t = svc.createTask({ chatId, title, assigneeType: to[0], assigneeId: to[1], planId: "", createdBy: designer });
    if (status !== "todo") svc.updateTask(t.id, { status });
    return t.id as string;
  };
  ids.hero = task(launch, "Pick the hero image", "needs_you");
  ids.budget = task(launch, "Approve the budget", "needs_you", ["user", me]);
  ids.draft = task(launch, "Draft the landing page", "working");
  ids.publish = task(launch, "Publish the page", "todo");
  ids.theirs = task(theirs, "A question in another chat", "todo");
  ids.launch = launch;
  ids.designer = designer;
  ids.me = me;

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

test("the rail's Board icon counts the board's cards in Needs you", async () => {
  await waitBadge(2, "two tasks wait on people");
  assert.equal(await page.$eval(ICON, (a) => a.getAttribute("href")), "/board");
  await shot("rail-badge");
});

test("the count follows tasks in and out of Needs you, live", async () => {
  h.app.svc.updateTask(ids.publish, { status: "needs_you" });
  await waitBadge(3, "a task moved into Needs you");
  h.app.svc.updateTask(ids.hero, { status: "working" });
  await waitBadge(2, "a task left Needs you");
  // a task in a chat Person A isn't in: their board doesn't show it, so the count doesn't either
  h.app.svc.updateTask(ids.theirs, { status: "needs_you" });
  await new Promise((r) => setTimeout(r, 1200)); // the reload after the event comes 300 ms later
  assert.equal(await badge(), 2, "not counted: it isn't on Person A's board");
  // an archived task leaves the board, and the count
  setArchived(h.app, "task", ids.publish, true, ids.me);
  await waitBadge(1, "an archived task left the board");
  h.app.svc.updateTask(ids.hero, { status: "needs_you" });
  await waitBadge(2, "back in");
});

test("a click opens the whole board; its Needs input column has the same cards as the count", async () => {
  await page.click(ICON);
  await waitFor(() => page.url().endsWith("/board"), "no filter in the address");
  await waitFor(async () => (await columns()).length === 4 || null, "four columns");
  await page.select('select[aria-label="Column"]', "needs_you");
  await page.waitForSelector("[data-col=needs_you] [data-task]");
  assert.deepEqual(await columns(), ["needs_you"], "only the Needs you column");
  await waitFor(async () => (await cards("needs_you")).length === (await badge()) || null, "the board shows as many cards as the icon counts");
  assert.ok((await cards("needs_you")).includes(ids.hero));
  assert.ok(!(await cards("needs_you")).includes(ids.theirs), "another chat's task isn't on it");
  assert.equal(await railOn(), "Board", "the icon shows where you are");
  assert.equal(await page.$eval('select[aria-label="Column"]', (s) => (s as HTMLSelectElement).value), "needs_you", "the Column menu says so");
  // a task that leaves Needs you leaves the filtered board and the count together
  const before = await badge();
  h.app.svc.updateTask(ids.budget, { status: "working" });
  await waitBadge(before - 1, "the count goes down");
  await waitFor(async () => !(await cards("needs_you")).includes(ids.budget) || null, "the card leaves the filtered board");
  assert.equal((await cards("needs_you")).length, await badge());
  h.app.svc.updateTask(ids.budget, { status: "needs_you" });
  await waitBadge(before, "and back");
  await waitFor(async () => (await cards("needs_you")).includes(ids.budget) || null, "the card comes back");
  assert.ok(!(await page.content()).includes("—"), "no em dashes in the UI");
  await shot("filtered-board");
});

test("Show everything brings back every column", async () => {
  const [clear] = await page.$$("xpath/.//div[contains(@class,'board-filters')]//button[contains(., 'Show everything')]");
  assert.ok(clear, "a Show everything button");
  await clear.click();
  await waitFor(() => page.url().endsWith("/board"), "the plain board's address");
  await waitFor(async () => (await columns()).length === 4 || null, "four columns");
  assert.deepEqual(await columns(), ["todo", "needs_you", "progress", "done"]);
  assert.equal(await railOn(), "Board");
  // and the Column menu filters to any one column
  await page.select('select[aria-label="Column"]', "progress");
  await waitFor(() => page.url().endsWith("/board?column=progress"), "the column in the address");
  await waitFor(async () => JSON.stringify(await columns()) === '["progress"]' || null, "only In progress");
  await page.select('select[aria-label="Column"]', "");
  await waitFor(() => page.url().endsWith("/board"), "All columns");
});

test("old Needs you addresses lead on: /needs to the board, an approval to its chat", async () => {
  await page.goto(`${h.url}/needs`, { waitUntil: "networkidle0" });
  await waitFor(() => page.url().endsWith("/board"), "/needs goes to the board");
  await page.waitForSelector("[data-col=needs_you]");
  await page.goto(`${h.url}/needs/ap_missing`, { waitUntil: "networkidle0" });
  await waitFor(() => page.url().endsWith("/board"), "an approval that isn't there: the board");
  const ap = h.app.svc.createApproval({ agentId: ids.designer, chatId: ids.launch, source: "gateway", title: "Designer wants to run a command", detail: { tool: "example.tool" }, options: [] });
  await page.goto(`${h.url}/needs/${ap.id}`, { waitUntil: "networkidle0" });
  await waitFor(() => page.url().endsWith(`/chats/${ids.launch}`), "an approval: its chat");
  // Back doesn't land on the old address again
  await page.goBack({ waitUntil: "networkidle0" });
  assert.ok(!page.url().includes("/needs/"), `back skips the old address (${page.url()})`);
});

test("at 0 the icon shows no count, and the filtered board says nothing needs you", async () => {
  for (const id of [ids.hero, ids.budget, ids.publish]) h.app.svc.updateTask(id, { status: "done" });
  await page.goto(`${h.url}/board?column=needs_you`, { waitUntil: "networkidle0" });
  await waitBadge(0, "nothing waits");
  assert.equal(await page.$(`${ICON} .badge`), null, "no badge at all");
  await waitText(page, /Nothing needs input right now/, "the empty column says so");
  await shot("badge-zero");
});

test("phone: the icon counts, and the filtered board fills the screen", async () => {
  h.app.svc.updateTask(ids.hero, { status: "needs_you" });
  h.app.svc.updateTask(ids.budget, { status: "needs_you" });
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.goto(`${h.url}/board`, { waitUntil: "networkidle0" });
  await waitBadge(2, "phone count");
  await shot("phone-rail-badge");
  // the columns are tabs here, so an address with a column opens that tab, and it is no filter
  await page.goto(`${h.url}/board?column=done`, { waitUntil: "networkidle0" });
  await waitFor(async () => (await page.$('.board-tabs [data-tab="done"][aria-pressed="true"]')) !== null || null, "Done is open", 10_000, 100);
  assert.equal((await cards("needs_you")).length, 2);
  const m = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, view: window.innerWidth }));
  assert.ok(m.page <= m.view, `no sideways page scroll (${m.page} > ${m.view})`);
  await shot("phone-filtered-board");
  const btn = await page.waitForSelector(".board-filter-btn", { visible: true });
  await btn!.click();
  await page.waitForSelector(".board-sheet select[aria-label=Agent]", { visible: true });
  assert.equal(await page.$(".board-sheet select[aria-label=Column]"), null, "no Column: the columns stand at the top");
  const agent = await page.$eval(".board-sheet select[aria-label=Agent]", (e) => (e as HTMLSelectElement).options[1].value);
  await page.select(".board-sheet select[aria-label=Agent]", agent);
  await waitText(page, /Filters \(1\)/, "the filter button counts it");
  await shot("phone-filters");
  const [clear] = await page.$$("xpath/.//div[contains(@class,'modal-f')]//button[contains(., 'Clear all')]");
  await clear.click();
  await waitFor(() => page.url().endsWith("/board"), "cleared from the sheet");
});
