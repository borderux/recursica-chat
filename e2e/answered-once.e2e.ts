// SPDX-License-Identifier: AGPL-3.0-only
// An answered question says it once (web/src/ui/questioncard.tsx): in the chat, under the agent's
// message that carried it, the chosen row says who chose it, by name, and when, and nothing else on the
// card repeats it. The record of questions and answers, and the task's answered line, say the decision
// as one sentence that stands alone, then who chose it and when (web/src/answersentence.ts). Generic
// names only.
// Run: npm run build && node --test e2e/answered-once.e2e.ts
// ANSWERED_SHOTS=<dir> also saves screenshots of the answered card and the record.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { startApp, Client, waitFor, type Harness } from "../test/helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SHOTS = process.env.ANSWERED_SHOTS ?? "";
const DIALOG = '.overlay [role="dialog"][aria-modal="true"]';
const DECIDED = "Save order shows that the order was saved in a toast.";
const TIME = "today at \\d{1,2}:\\d\\d(\\s[AP]M)?";
let h: Harness, browser: Browser, page: Page;
const ids: Record<string, string> = {};
const flat = (sel: string) => page.$eval(sel, (e) => (e as HTMLElement).innerText.replace(/\s+/g, " ").trim());
const shot = async (sel: string, name: string) => {
  if (SHOTS) await (await page.$(sel))!.screenshot({ path: join(SHOTS, `${name}.png`) as `${string}.png` });
};

before(async () => {
  h = await startApp();
  const owner = new Client(h.url);
  assert.equal((await owner.post("/api/setup", { email: "person-a@example.com", name: "Person A", password: "example-password-1", workspace: "Acme" })).status, 200);
  const me = (await owner.get("/api/me")).json.user.id;
  const designer = (await owner.post("/api/agents", { name: "Designer", handle: "designer", engine: "mock", sandbox: "local", roleTitle: "Agent", style: "twin", colour: "mint" })).json.agent.id as string;
  const db = h.app.db;
  serviceCommand(db, "service-create", ["example-service"]);
  serviceCommand(db, "service-drive", ["example-service", "designer"]);
  const token = serviceCommand(db, "service-token", ["example-service"]).stdout ?? "";
  const service = async (method: string, path: string, body: unknown) =>
    (await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) })).json() as Promise<any>;
  const chat = (await owner.post("/api/chats", { name: "acme plan", agents: [designer] })).json.chat.id as string;
  const task = h.app.svc.createTask({ chatId: chat, title: "Approve the brief of Week plan", assigneeType: "agent", assigneeId: designer, createdBy: me });
  h.app.svc.updateTask(task.id, { status: "needs_you" });
  const q = (await service("POST", `/api/service/tasks/${task.id}/comments`, { body: "**The brief of Week plan, for approval.**", choices: [{ value: "approve", label: "Approve" }, { value: "change", label: "Ask for a change", note: true }] })).comment;
  await service("POST", `/api/service/chats/${chat}/agent-messages`, { agent: "designer", text: 'I need you on the card "Approve the brief of Week plan".', question: { taskId: task.id, commentId: q.id } });
  // a question whose choice says its decision as one sentence
  const order = h.app.svc.createTask({ chatId: chat, title: "Design Save order", assigneeType: "agent", assigneeId: designer, createdBy: me });
  h.app.svc.updateTask(order.id, { status: "needs_you" });
  const choices = [
    { value: "toast", label: "Toast", description: "A short note at the foot of the screen.", decided: DECIDED },
    { value: "banner", label: "Banner", description: "A line across the top until it's closed.", decided: "Save order shows that the order was saved in a banner." },
  ];
  const qd = (await service("POST", `/api/service/tasks/${order.id}/comments`, { body: "Once the order is saved, how should Save order say so?", title: "How should Save order confirm?", choices })).comment;
  await service("POST", `/api/service/chats/${chat}/agent-messages`, { agent: "designer", text: 'I need you on the card "Design Save order".', question: { taskId: order.id, commentId: qd.id } });
  Object.assign(ids, { chat, task: task.id, q: q.id, order: order.id, qd: qd.id });

  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--window-size=1440,960"] });
  page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 960 });
  page.on("pageerror", (e) => console.error("PAGE ERROR", e.message));
  await page.goto(h.url, { waitUntil: "networkidle0" });
  await page.waitForSelector("#em");
  await page.type("#em", "person-a@example.com");
  await page.type("#pw", "example-password-1");
  await page.click("button.btn.primary.lg");
  await waitFor(async () => /Chats/.test(await page.evaluate(() => document.body.innerText)), "signed in", 20_000, 150);
  await page.goto(`${h.url}/chats/${chat}`, { waitUntil: "networkidle0" });
});
after(async () => {
  await browser?.close();
  await h?.close();
});

test("answered in the chat: the chosen row says who and when, once; no other line on the card repeats it", async () => {
  const card = `[data-chat-question="${ids.q}"] [data-open-question="${ids.q}"]`;
  await page.waitForSelector(`${card} button[data-choice="approve"]`, { timeout: 15_000 });
  await page.click(`${card} button[data-choice="approve"]`);
  await page.waitForSelector(`${card} [data-answered-by]`, { timeout: 10_000 });
  const said = await page.$$eval(`${card} [data-answered-by]`, (l) => l.map((e) => (e as HTMLElement).innerText.replace(/\s+/g, " ").trim()));
  assert.equal(said.length, 1, "one line says who answered");
  assert.match(said[0], /^Chosen by Person A today at \d{1,2}:\d\d(\s[AP]M)?$/, "by name, not @username");
  assert.equal(await page.$eval(`${card} tr.q-chosen`, (e) => e.getAttribute("data-option")), "approve", "the chosen row is the one marked");
  // what the card shows, without the line only a screen reader hears (the whole answered sentence)
  const all = await page.$eval(card, (e) => {
    const c = e.cloneNode(true) as HTMLElement;
    c.querySelectorAll(".q-live").forEach((x) => x.remove());
    return c.textContent ?? "";
  });
  assert.doesNotMatch(all, /goes on from here/);
  assert.equal(all.match(/Person A/g)?.length, 1, `the answerer named once on the card: ${all}`);
  assert.doesNotMatch(all, /@person-a/, "never by @username");
  assert.match((await page.$eval(`${card} .q-live`, (e) => (e as HTMLElement).textContent)) ?? "", new RegExp(`^The brief of Week plan, for approval: Approve\\. Person A chose this, ${TIME}\\.$`), "a screen reader hears the answered sentence");
  assert.deepEqual(await page.$eval(`${card} .q-live`, (e) => [e.getBoundingClientRect().width, e.getAttribute("aria-live")]), [1, "polite"], "hidden on screen");
});

test("a choice with its decision: the card's row names the person; the record and the task's line say the decision, then who and when", async () => {
  const card = `[data-chat-question="${ids.qd}"] [data-open-question="${ids.qd}"]`;
  await page.waitForSelector(`${card} button[data-choice="toast"]`, { timeout: 15_000 });
  await page.click(`${card} button[data-choice="toast"]`);
  await page.waitForSelector(`${card} [data-answered-by]`, { timeout: 10_000 });
  assert.match(await flat(`${card} [data-answered-by]`), /^Chosen by Person A today at \d{1,2}:\d\d(\s[AP]M)?$/);
  assert.equal(await page.$eval(`${card} tr.q-chosen`, (e) => e.getAttribute("data-option")), "toast");
  const sentence = new RegExp(`^${DECIDED.replace(/\./g, "\\.")} Person A chose this, ${TIME}\\.$`);
  assert.match((await page.$eval(`${card} .q-live`, (e) => e.textContent)) ?? "", sentence, "the live region says the sentence");
  await page.$eval(card, (e) => e.scrollIntoView({ block: "center" }));
  await shot(`[data-chat-question="${ids.qd}"]`, "answered-card");

  // the task's window: the record under the details, and the line that says the agent goes on
  await page.click('a[aria-label="Board"]');
  await page.waitForSelector(`[data-task="${ids.order}"] .board-card-t b`, { timeout: 15_000 });
  await page.click(`[data-task="${ids.order}"] .board-card-t b`);
  await page.waitForSelector(`${DIALOG} [data-record="${ids.qd}"]`, { timeout: 10_000 });
  assert.match(await flat(`${DIALOG} [data-record="${ids.qd}"]`), sentence, "the record: the decision, then who and when");
  await page.waitForSelector(`${DIALOG} .bt-answered`, { timeout: 10_000 });
  assert.match(await flat(`${DIALOG} .bt-answered`), new RegExp(`^${DECIDED.replace(/\./g, "\\.")} Person A chose this, ${TIME}\\. Designer is on it\\.$`));
  assert.doesNotMatch(await flat(DIALOG), /@person-a/, "never by @username in the window");
  await page.$eval(`${DIALOG} .q-record`, (e) => e.scrollIntoView({ block: "center" }));
  await shot(`${DIALOG} .q-record`, "record");
  await shot(DIALOG, "task-window");
});
