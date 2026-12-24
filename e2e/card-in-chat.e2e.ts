// SPDX-License-Identifier: AGPL-3.0-only
// A link to a card in a chat (web/src/ui/cardinchat.tsx): the card opens over the chat; Escape and Back
// lead to the same spot; the Board from there shows only the card's goal, one click shows everything, and
// the Board icon always does. Generic names only.
// Run: npm run build && node --test e2e/card-in-chat.e2e.ts
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { startApp, Client, waitFor, type Harness } from "../test/helpers.ts";
import { planGroupTables } from "../server/src/plangroups.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const DIALOG = '.overlay [role="dialog"][aria-modal="true"]';
const LINK = '[data-msg-id] a[href*="task="]';
let h: Harness, browser: Browser, page: Page, chat: string, task: string;
const at = () => page.url().slice(h.url.length);
const open = () => page.evaluate((s) => !!document.querySelector(s), DIALOG);
const cards = () => page.$$eval("[data-task]", (l) => l.map((e) => e.querySelector("b")?.textContent ?? "").sort());
/** Where the link sits on the screen: the same number means the same spot in the chat. */
const spot = () => page.$eval(LINK, (e) => Math.round(e.getBoundingClientRect().top));
const follow = async () => {
  await page.click(LINK);
  await waitFor(open, "the card opens", 10_000, 50);
  assert.equal(at(), `/chats/${chat}?task=${task}`);
  await waitFor(async () => /Draft the landing page/.test(await page.$eval(DIALOG, (e) => (e as HTMLElement).innerText)), "the card's title", 10_000, 50);
};

before(async () => {
  h = await startApp();
  const owner = new Client(h.url);
  assert.equal((await owner.post("/api/setup", { email: "person-a@example.com", name: "Person A", password: "example-password-1", workspace: "Acme" })).status, 200);
  const designer = (await owner.post("/api/agents", { name: "Designer", handle: "designer", engine: "mock", sandbox: "local", roleTitle: "Agent" })).json.agent.id;
  chat = (await owner.post("/api/chats", { name: "acme launch", agents: [designer] })).json.chat.id;
  const svc = h.app.svc;
  const make = (title: string, planId = "") => svc.createTask({ chatId: chat, title, assigneeType: "agent", assigneeId: designer, createdBy: designer, planId });
  const steps = [make("Draft the landing page", "plan_1"), make("Check the landing page", "plan_1")];
  make("Another goal's task");
  task = steps[0].id;
  svc.insertMessage({ chatId: chat, authorType: "agent", authorId: designer, kind: "plan", body: "Landing page", meta: { planId: "plan_1", steps } });
  planGroupTables(h.app.db);
  h.app.db.prepare("INSERT INTO plan_groups(id, key, name, created_at) VALUES('pg_1', 'landing', 'Landing page', 1)").run();
  h.app.db.prepare("INSERT INTO plan_group_plans(plan_id, group_id, chat_id, added_at) VALUES('plan_1', 'pg_1', ?, 1)").run(chat);
  for (let i = 1; i <= 40; i++) svc.insertMessage({ chatId: chat, authorType: "agent", authorId: designer, kind: "text", body: i === 20 ? `See [the card](${h.url}/board?task=${task}).` : `Note ${i} on the landing page.`, meta: {} });
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--window-size=1440,960"] });
  page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(h.url, { waitUntil: "networkidle0" });
  await page.evaluate(() => fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "person-a@example.com", password: "example-password-1" }) }));
  await page.goto(`${h.url}/chats/${chat}`, { waitUntil: "networkidle0" });
  await page.$eval(LINK, (e) => e.scrollIntoView({ block: "center" }));
});
after(async () => {
  await browser?.close();
  await h?.close();
});

test("the card opens over the chat, and Escape and Back lead to the same spot", async () => {
  const start = await spot();
  await follow();
  await page.keyboard.press("Escape");
  await waitFor(async () => !(await open()), "Escape closes it", 10_000, 50);
  assert.equal(at(), `/chats/${chat}`);
  assert.equal(await spot(), start, "the same spot");
  await follow();
  await page.goBack();
  await waitFor(async () => !(await open()), "Back closes it", 10_000, 50);
  assert.equal(at(), `/chats/${chat}`);
  assert.equal(await spot(), start, "the same spot");
});

test("on to the Board: only this goal, one click for everything, and the Board icon has no filter", async () => {
  await follow();
  await waitFor(async () => (await page.$eval(`${DIALOG} .modal-f a`, (a) => a.getAttribute("href"))) === "/board?group=pg_1", "the goal's Board", 10_000, 50);
  await page.click(`${DIALOG} .modal-f a`);
  await waitFor(async () => (await cards()).length === 2, "this goal's cards", 10_000, 50);
  assert.equal(at(), "/board?group=pg_1");
  assert.deepEqual(await cards(), ["Check the landing page", "Draft the landing page"]);
  const [all] = await page.$$("xpath/.//div[contains(@class,'board-filters')]//button[contains(., 'Show everything')]");
  await all.click();
  await waitFor(async () => (await cards()).length === 3, "everything", 10_000, 50);
  await page.goto(`${h.url}/chats/${chat}`, { waitUntil: "networkidle0" });
  await page.click('.rail a[aria-label="Board"]');
  await waitFor(async () => (await cards()).length === 3, "the Board icon opens everything", 10_000, 50);
  assert.equal(at(), "/board");
});

test("an address with a card opens it over the chat, and closing it leaves the chat", async () => {
  await page.goto(`${h.url}/chats/${chat}?task=${task}`, { waitUntil: "networkidle0" });
  await waitFor(open, "open from the address", 10_000, 50);
  await page.keyboard.press("Escape");
  await waitFor(async () => !(await open()) && at() === `/chats/${chat}`, "the chat", 10_000, 50);
});
