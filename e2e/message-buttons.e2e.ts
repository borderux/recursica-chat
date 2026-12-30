// SPDX-License-Identifier: AGPL-3.0-only
// The buttons under an agent's message, in the browser: under the answer, the person's own message after a press, live for
// everyone, nothing on the Board, and gone when the service takes them away. And "Save version" above the
// message box, with the goal's versions in a task's window (groupversions.ts). Generic names only.
// Run: npm run build && node --test e2e/message-buttons.e2e.ts
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { startApp, Client, waitFor, type Harness } from "../test/helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
let h: Harness, browser: Browser, page: Page, owner: Client, chat: string;
let service: (method: string, path: string, body: unknown) => Promise<any>;
const text = (sel: string) => page.$eval(sel, (e) => (e as HTMLElement).innerText.replace(/\s+/g, " ").trim());

before(async () => {
  process.env.CIRCLECHAT_GROUP_VERSIONS = "on";
  h = await startApp();
  owner = new Client(h.url);
  assert.equal((await owner.post("/api/setup", { email: "person-a@example.com", name: "Person A", password: "example-password-1", workspace: "Acme" })).status, 200);
  const designer = (await owner.post("/api/agents", { name: "Designer", handle: "designer", engine: "mock", sandbox: "local", roleTitle: "Agent" })).json.agent.id;
  chat = (await owner.post("/api/chats", { name: "acme launch", agents: [designer] })).json.chat.id;
  serviceCommand(h.app.db, "service-create", ["example-service"]);
  serviceCommand(h.app.db, "service-drive", ["example-service", "designer"]);
  const token = serviceCommand(h.app.db, "service-token", ["example-service"]).stdout ?? "";
  service = async (method, path, body) => {
    const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    const json = (await r.json()) as any;
    assert.ok(r.ok, JSON.stringify(json));
    return json;
  };
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--window-size=1440,960"] });
  page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(h.url, { waitUntil: "networkidle0" });
  await page.evaluate(() => fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "person-a@example.com", password: "example-password-1" }) }));
  await page.goto(`${h.url}/chats/${chat}`, { waitUntil: "networkidle0" });
});
after(async () => {
  await browser?.close();
  await h?.close();
});
const say = async (words: string, buttons: unknown) => (await service("POST", `/api/service/chats/${chat}/agent-messages`, { agent: "designer", text: words, buttons })).messageId as string;

test("a button under the answer: one press, the person's own message, the same after a reload, and no task", async () => {
  const id = await say("The file has two parts.", [{ value: "save", label: "Save it" }]);
  const at = `[data-msg-id="${id}"]`;
  await page.waitForSelector(`${at} button[data-press="save"]`, { timeout: 10_000 });
  assert.equal(await text(`${at} [data-message-buttons]`), "Save it");
  await page.click(`${at} button[data-press="save"]`);
  const mine = `.m.me [data-answers="${id}"]`;
  await page.waitForSelector(mine, { timeout: 10_000 });
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector(mine, { timeout: 10_000 });
  assert.equal(await text(mine), "Save it");
  assert.equal(await page.$(`${at} [data-button-pressed]`), null, "said once");
  assert.equal(await page.$(`${at} button[data-press]`), null);
  assert.match(await text(at), /The file has two parts\./);
  await page.goto(`${h.url}/board?chat=${chat}`, { waitUntil: "networkidle0" });
  assert.equal((await page.$$("[data-task]")).length, 0, "nothing on the board");
  await page.goto(`${h.url}/chats/${chat}`, { waitUntil: "networkidle0" });
});

test("taken away by the service: gone from the open page, the message stays", async () => {
  const id = await say("I'm starting now.", [{ value: "stop", label: "Stop" }]);
  const at = `[data-msg-id="${id}"]`;
  await page.waitForSelector(`${at} button[data-press="stop"]`, { timeout: 10_000 });
  await service("PATCH", `/api/service/messages/${id}/buttons`, { buttons: [] });
  await waitFor(async () => (await page.$(`${at} [data-message-buttons]`)) === null, "the button goes", 10_000, 100);
  assert.match(await text(at), /I'm starting now\./);
});

test("Save version: one press, on a phone too, and the goal's versions in a task's window", async () => {
  const key = "design:example-page";
  const plan = await service("POST", `/api/service/chats/${chat}/plans`, { agent: "designer", title: "Example page", steps: ["Draft the page"], planGroup: { key, name: "Example page" } });
  const send = (body: Record<string, unknown>) => service("PUT", "/api/service/plan-groups/versions", { key, chatId: chat, agent: "designer", ...body });
  const line = "[data-version-line]";
  await send({ open: { number: 1 }, saved: [] });
  await page.waitForSelector(`${line} button[data-save-version]`, { timeout: 10_000 });
  await page.setViewport({ width: 390, height: 800 });
  await waitFor(async () => (await page.$eval(`${line} button[data-save-version]`, (e) => e.getBoundingClientRect().height)) >= 44, "the button's height on a phone", 10_000, 100);
  assert.ok(await page.$eval(line, (e) => [e, ...e.querySelectorAll("*")].every((x) => x.getBoundingClientRect().right <= 391)), "nothing runs out of the window");
  assert.equal(await text(line), '"Example page", version 1 Save version Save with a name');
  await page.click(`${line} button[data-name-version]`);
  await page.type(`${line} input`, "For Thursday's review");
  await page.click(`${line} button[data-save-version]`);
  await waitFor(async () => (await text(line)) === 'Saving version 1 of "Example page"', "the press", 10_000, 100);
  await send({ open: { number: 2 }, saved: [{ number: 1, at: Date.now(), approved: true, url: "https://example.com/v1" }] });
  await waitFor(async () => (await text(line)).startsWith('"Example page", version 2'), "the next version", 10_000, 100);
  await page.setViewport({ width: 1440, height: 900 });
  const task = plan.tasks?.[0]?.id ?? (h.app.db.prepare("SELECT id FROM tasks WHERE title = 'Draft the page'").get() as any).id;
  await page.goto(`${h.url}/board?chat=${chat}&task=${task}`, { waitUntil: "networkidle0" });
  await page.waitForSelector("[data-version-list] [data-version='1']", { timeout: 10_000 });
  assert.match(await text("[data-version-list]"), /Version 2, not saved yet Save version Save with a name Version 1, For Thursday's review ?Approved Saved by Person A, just now/i);
  await page.click("[data-version-list] button[data-save-version]");
  await waitFor(async () => /Saving version 2/.test(await text("[data-version-list]")), "saved from the task's window", 10_000, 100);
});
