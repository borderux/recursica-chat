// SPDX-License-Identifier: AGPL-3.0-only
// A question nobody answered in time (server/src/questionclosed.ts), closed while its page is open: its card
// in the chat becomes one line that says what was taken and that nobody answered. A question's own window keeps
// the choices and marks the one taken. No button and no text box is left. Generic names only.
// Run: npm run build && node --test e2e/question-closed.e2e.ts
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { startApp, Client, waitFor, type Harness } from "../test/helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SHOTS = process.env.E2E_SHOTS ?? "";
const ASKED = "How should saving an order show?";
let h: Harness, browser: Browser, page: Page, task: string, chat: string, asked: string;
let service: (path: string, body: unknown) => Promise<any>;
const card = () => page.$eval("[data-open-question]", (e) => (e as HTMLElement).innerText);
const shot = async (name: string) => void (SHOTS && (await page.screenshot({ path: join(SHOTS, `question-closed-${name}.png`) as `${string}.png` })));

before(async () => {
  h = await startApp();
  const owner = new Client(h.url);
  assert.equal((await owner.post("/api/setup", { email: "person-a@example.com", name: "Person A", password: "example-password-1", workspace: "Acme" })).status, 200);
  const designer = (await owner.post("/api/agents", { name: "Designer", handle: "designer", engine: "mock", sandbox: "local", roleTitle: "Agent" })).json.agent.id;
  chat = (await owner.post("/api/chats", { name: "acme launch", agents: [designer] })).json.chat.id;
  serviceCommand(h.app.db, "service-create", ["example-service"]);
  serviceCommand(h.app.db, "service-drive", ["example-service", "designer"]);
  const token = serviceCommand(h.app.db, "service-token", ["example-service"]).stdout ?? "";
  service = async (path, body) => {
    const r = await fetch(`${h.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.ok(r.ok, await r.clone().text());
    return r.json();
  };
  task = h.app.svc.createTask({ chatId: chat, title: "Design the order page", assigneeType: "agent", assigneeId: designer, createdBy: designer }).id;
  h.app.svc.updateTask(task, { status: "working" });
  const choices = [
    { value: "toast", label: "Show a toast", description: "People stay on the page.", recommended: true, reason: "It keeps people on the page." },
    { value: "page", label: "Open a page", description: "People see the whole order." },
  ];
  asked = (await service(`/api/service/tasks/${task}/comments`, { body: ASKED, title: ASKED, choices, ownAnswer: true })).comment.id;
  h.app.svc.insertMessage({ chatId: chat, authorType: "agent", authorId: designer, kind: "text", body: ASKED, meta: { question: { taskId: task, commentId: asked, title: ASKED } } });
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--window-size=1440,960"] });
  page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(h.url, { waitUntil: "networkidle0" });
  await page.evaluate(() => fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "person-a@example.com", password: "example-password-1" }) }));
  await page.goto(`${h.url}/chats/${chat}`, { waitUntil: "networkidle0" });
  await page.waitForSelector("[data-open-question] [data-choice]");
});
after(async () => {
  await browser?.close();
  await h?.close();
});

test("closed under an open page: the question stays, one line says why it is closed, and nothing left to answer with", async () => {
  assert.equal(await page.$$eval("[data-open-question] [data-choice]", (l) => l.length), 2, "open at first");
  await shot("before");
  await service(`/api/service/tasks/${task}/comments/${asked}/close`, { choice: "toast" });
  await page.waitForSelector("p[data-closed-question]");
  assert.equal(await page.$$eval("[data-open-question] :is([data-choice], textarea, input, form)", (l) => l.length), 0, "no button and no text box");
  const text = await page.$eval("[data-asked]", (e) => `${(e as HTMLElement).innerText} ${(document.querySelector("p[data-closed-question]") as HTMLElement).innerText}`);
  assert.match(text, /^How should saving an order show\?[\s\S]* Nobody answered in time, so "Show a toast" was taken\. To change it, write it in the chat\.$/);
  assert.doesNotMatch(text, /Person A|Chosen by|needs (you|input)/);
  await shot("after");
});

test("the task's window says the same in its record of questions, and the task no longer waits", async () => {
  await page.goto(`${h.url}/board?task=${task}`, { waitUntil: "networkidle0" });
  await waitFor(async () => !!(await page.$(`[data-record="${asked}"]`)), "the record", 10_000, 100);
  const said = await page.$eval(`[data-record="${asked}"]`, (e) => (e as HTMLElement).innerText);
  assert.match(said, /How should saving an order show\? Show a toast\. Nobody answered in time, so this was taken, /);
  assert.equal(await page.$("[data-open-question]"), null, "no question waits");
  await shot("window");
});

test("a question with a window of its own: the choices stay to read, and the one taken is marked", async () => {
  const t = h.app.svc.createTask({ chatId: chat, title: ASKED, assigneeType: "agent", assigneeId: h.app.svc.task(task)!.assigneeId, createdBy: h.app.svc.task(task)!.assigneeId }).id;
  const choices = [{ value: "toast", label: "Show a toast", description: "People stay on the page." }, { value: "page", label: "Open a page", description: "People see the whole order." }];
  const q = (await service(`/api/service/tasks/${t}/comments`, { body: ASKED, title: ASKED, choices, alone: true })).comment.id;
  await service(`/api/service/tasks/${t}/comments/${q}/close`, { choice: "toast" });
  await page.goto(`${h.url}/board?task=${t}`, { waitUntil: "networkidle0" });
  await page.waitForSelector("[data-question-window] ~ [data-open-question] table[data-closed-question]");
  assert.match(await card(), /Show a toast\s+Taken[\s\S]*Open a page[\s\S]*Nobody answered in time, so this was taken\./);
  assert.equal(await page.$$eval("[data-open-question] [data-choice]", (l) => l.length), 0);
  assert.match(await page.$eval("[data-question-window]", (e) => (e as HTMLElement).innerText), /Closed/i);
  await shot("own-window");
});
