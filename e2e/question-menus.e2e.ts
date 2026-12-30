// SPDX-License-Identifier: AGPL-3.0-only
// Small menus on a question's card (web/src/ui/questionmenus.tsx): one open at a time, a choice that can't
// be picked with its reason, the keyboard, and a pick that answers at once. Generic names only.
// Run: npm run build && node --test e2e/question-menus.e2e.ts
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { startApp, Client, waitFor, type Harness } from "../test/helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const ASKED = "Is this the page you want?";
let h: Harness, owner: Client, browser: Browser, page: Page, task: string;
const answered = async () => ((await owner.get(`/api/tasks/${task}/comments`)).json.comments as any[]).find((c) => c.choices)?.answer ?? null;
const rows = () => page.$$eval(".q-menu-row", (l) => l.length);

before(async () => {
  h = await startApp();
  owner = new Client(h.url);
  assert.equal((await owner.post("/api/setup", { email: "person-a@example.com", name: "Person A", password: "example-password-1", workspace: "Acme" })).status, 200);
  const designer = (await owner.post("/api/agents", { name: "Designer", handle: "designer", engine: "mock", sandbox: "local", roleTitle: "Agent" })).json.agent.id;
  const chat = (await owner.post("/api/chats", { name: "acme launch", agents: [designer] })).json.chat.id;
  serviceCommand(h.app.db, "service-create", ["example-service"]);
  serviceCommand(h.app.db, "service-drive", ["example-service", "designer"]);
  const token = serviceCommand(h.app.db, "service-token", ["example-service"]).stdout ?? "";
  task = h.app.svc.createTask({ chatId: chat, title: ASKED, assigneeType: "agent", assigneeId: designer, createdBy: designer }).id;
  const choices = [
    { value: "menu-top", label: "Across the top", menu: "Menu", now: true },
    { value: "menu-left", label: "Down the left side", menu: "Menu" },
    { value: "menu-none", label: "No menu", menu: "Menu", unavailable: "People couldn't get to the other pages." },
    { value: "header-with", label: "With search", menu: "Header", now: true },
    { value: "header-none", label: "No header", menu: "Header" },
    { value: "yes", label: "Yes, use this" },
  ];
  const r = await fetch(`${h.url}/api/service/tasks/${task}/comments`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ body: ASKED, title: ASKED, choices, ownAnswer: true }) });
  assert.equal(r.status, 201, await r.clone().text());
  const question = { taskId: task, commentId: ((await r.json()) as any).comment.id, title: ASKED };
  h.app.svc.insertMessage({ chatId: chat, authorType: "agent", authorId: designer, kind: "text", body: ASKED, meta: { question } });
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--window-size=1440,960"] });
  page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(h.url, { waitUntil: "networkidle0" });
  await page.evaluate(() => fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "person-a@example.com", password: "example-password-1" }) }));
  await page.goto(`${h.url}/chats/${chat}`, { waitUntil: "networkidle0" });
  await page.waitForSelector(".q-menu-open");
});
after(async () => {
  await browser?.close();
  await h?.close();
});

test("a menu opens under its row, and closes the other; a choice that can't be picked says why and answers nothing", async () => {
  assert.equal(await rows(), 0, "closed at first");
  await page.click('[data-menu="Header"] .q-menu-open');
  assert.equal(await rows(), 2);
  await page.click('[data-menu="Menu"] .q-menu-open');
  assert.equal(await rows(), 3, "one menu at a time");
  assert.match(await page.$eval('[data-choice="menu-none"]', (e) => (e as HTMLElement).innerText), /No menu\s+People couldn't get to the other pages\./);
  await page.click('[data-choice="menu-none"]');
  assert.equal(await rows(), 3, "it stays open");
  await page.click('[data-choice="menu-top"]');
  assert.equal(await rows(), 0, "the choice in use now only closes it");
  assert.equal(await answered(), null);
});

test("with the keyboard: the arrows move and answer nothing, Escape closes, Enter picks and answers at once", async () => {
  await page.focus('[data-menu="Menu"] .q-menu-open');
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-choice")), "menu-left");
  assert.equal(await answered(), null);
  await page.keyboard.press("Escape");
  assert.equal(await rows(), 0);
  assert.equal(await page.evaluate(() => document.activeElement?.className), "q-menu-open", "back on the menu");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await waitFor(async () => (await answered())?.choice === "menu-left", "the answer", 10_000, 100);
  await page.waitForSelector(".m.me [data-answers]");
  assert.equal(await page.$eval(".m.me [data-answers]", (e) => (e as HTMLElement).innerText.trim()), "Menu: Down the left side");
  await waitFor(async () => (await page.$(".q-menu-open")) === null, "the card goes", 10_000, 100);
  assert.equal(await page.$(".q-menu-open"), null);
});
