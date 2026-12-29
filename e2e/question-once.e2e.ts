// SPDX-License-Identifier: AGPL-3.0-only
// An agent's question in the chat (web/src/questionsaid.ts): said once, on its card, when its message, its
// card's title and text all have the same words, with no link to the card it stands on. Generic names only.
// Run: npm run build && node --test e2e/question-once.e2e.ts
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { startApp, Client, waitFor, type Harness } from "../test/helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const ASKED = "Which theme should the page use?";
let h: Harness, browser: Browser, page: Page, chat: string;
const thread = () => page.$$eval("[data-msg-id]", (l) => l.map((e) => (e as HTMLElement).innerText).join("\n"));

before(async () => {
  h = await startApp();
  const owner = new Client(h.url);
  assert.equal((await owner.post("/api/setup", { email: "person-a@example.com", name: "Person A", password: "example-password-1", workspace: "Acme" })).status, 200);
  const designer = (await owner.post("/api/agents", { name: "Designer", handle: "designer", engine: "mock", sandbox: "local", roleTitle: "Agent" })).json.agent.id;
  chat = (await owner.post("/api/chats", { name: "acme launch", agents: [designer] })).json.chat.id;
  serviceCommand(h.app.db, "service-create", ["example-service"]);
  serviceCommand(h.app.db, "service-drive", ["example-service", "designer"]);
  const token = serviceCommand(h.app.db, "service-token", ["example-service"]).stdout ?? "";
  const svc = h.app.svc;
  const task = svc.createTask({ chatId: chat, title: ASKED, assigneeType: "agent", assigneeId: designer, createdBy: designer }).id;
  const r = await fetch(`${h.url}/api/service/tasks/${task}/comments`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ body: ASKED, title: ASKED, choices: [{ value: "light", label: "Light" }, { value: "dark", label: "Dark" }] }),
  });
  assert.equal(r.status, 201);
  const question = { taskId: task, commentId: ((await r.json()) as any).comment.id, title: ASKED };
  const say = (body: string) => svc.insertMessage({ chatId: chat, authorType: "agent", authorId: designer, kind: "text", body, meta: { question } });
  say("The page is drawn.");
  say(`A question for you: ${ASKED}`);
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

test("the question shows once, on one card, and the other message keeps its words", async () => {
  await waitFor(async () => (await page.$$("[data-open-question]")).length === 1, "one card", 10_000, 100);
  const text = await thread();
  assert.equal(text.split(ASKED).length - 1, 1, text);
  assert.match(text, /The page is drawn\./);
  assert.doesNotMatch(text, /Open the card/, "the card is right here");
  assert.doesNotMatch(text, /A question for you/);
});
