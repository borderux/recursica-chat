// SPDX-License-Identifier: AGPL-3.0-only
// A stopped task that needs an agent who isn't in the chat (server/src/missingagent.ts), seen from the
// chat: the button is under the agent's message, a click adds the agent and leaves one small line, and
// nothing is ever written in the person's name. Generic names only.
// Run: npm run build && node --test e2e/added-agent.e2e.ts
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { startApp, Client, waitFor, type Harness } from "../test/helpers.ts";
import { stopTask } from "../server/src/taskstopped.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
let h: Harness, browser: Browser, page: Page, chat: string, task: string, wren: string;
const thread = () => page.evaluate(() => document.querySelector(".convo")?.textContent ?? "");
const adds = () => page.$$eval(".add-in-chat [data-add-agent]", (l) => l.map((e) => (e as HTMLElement).innerText));

before(async () => {
  h = await startApp();
  const owner = new Client(h.url);
  assert.equal((await owner.post("/api/setup", { email: "person-a@example.com", name: "Person A", password: "example-password-1", workspace: "Acme" })).status, 200);
  const agent = async (name: string, handle: string) => (await owner.post("/api/agents", { name, handle, engine: "mock", sandbox: "local", roleTitle: "Agent" })).json.agent.id as string;
  const designer = await agent("Designer", "designer");
  wren = await agent("Wren", "wren");
  chat = (await owner.post("/api/chats", { name: "acme launch", agents: [designer] })).json.chat.id;
  const svc = h.app.svc;
  task = svc.createTask({ chatId: chat, title: "Review the prototype", assigneeType: "agent", assigneeId: designer, createdBy: designer }).id;
  svc.updateTask(task, { status: "working" });
  svc.insertMessage({ chatId: chat, authorType: "agent", authorId: designer, kind: "text", body: "I stopped the review.", meta: {} });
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

test("the button in the chat adds the agent: one small line, nothing in the person's name, and the button goes", async () => {
  await waitFor(async () => /I stopped the review/.test(await thread()), "the chat", 10_000, 100);
  assert.deepEqual(await adds(), []);
  stopTask(h.app, task, { summary: "{agent} isn't in this chat, so I can't ask for the review.", reason: "", retry: "build landing-page", missing: { agent: "wren", job: "the reviewer" } });
  h.app.svc.bus.emitEvent({ type: "task", chatId: chat, task: h.app.svc.task(task) });
  await waitFor(async () => (await adds()).length === 1, "the button, live", 10_000, 100);
  assert.deepEqual(await adds(), ["Add Wren to this chat"]);
  await page.click(".add-in-chat [data-add-agent]");
  await waitFor(async () => /Person A added Wren\./.test(await thread()), "the line", 10_000, 100);
  await waitFor(async () => (await adds()).length === 0, "the button goes", 10_000, 100);
  assert.equal(h.app.svc.isMember(chat, "agent", wren), true);
  assert.equal(h.app.svc.messages(chat).filter((m: any) => m.authorType === "user").length, 0);
  assert.doesNotMatch(await thread(), /build landing-page|asked Designer to try again/);
});
