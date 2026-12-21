// SPDX-License-Identifier: AGPL-3.0-only
// An agent the repository sets up, on its page (web/src/screens/Agent.tsx; the server: server/src/managed.ts):
// its instructions as Markdown, with the repository's hard line breaks joined into paragraphs; its
// job, instructions, autonomy, model and sandbox as plain text, with no box, Save or toggle, under one line
// that says the repository sets them. Its name is an admin's to change there, and the mention follows it. And the Chats page's one way to start a chat, "+": a chat with
// one agent needs no name. Generic names and data only.
// Run: npm run build && node --test e2e/agent-page.e2e.ts
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { startApp, Client, waitFor, type Harness } from "../test/helpers.ts";
import { manage } from "../server/src/managed.ts";
import { setAgentKey } from "../server/src/agentnames.ts";
import { addComment } from "../server/src/taskcomments.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
let h: Harness, browser: Browser, page: Page, owner: Client;
const ids: Record<string, string> = {};
const text = (p: Page) => p.evaluate(() => document.body.innerText);
const waitText = (p: Page, re: RegExp, what: string, ms = 20_000) => waitFor(async () => re.test(await text(p)), what, ms, 150);

const INSTRUCTIONS = "You draft screens for the team.\nKeep each screen to one task, and\nname every button with a verb.\n\nNever invent data.";

before(async () => {
  h = await startApp();
  owner = new Client(h.url);
  assert.equal((await owner.post("/api/setup", { email: "person-a@example.com", name: "Person A", password: "example-password-1", workspace: "Acme" })).status, 200);
  const designer = (await owner.post("/api/agents", { name: "Designer", handle: "designer", engine: "mock", sandbox: "local", roleTitle: "Agent", style: "twin", colour: "mint", instructions: INSTRUCTIONS, autonomy: "ask", model: "example-model" })).json.agent;
  ids.designer = designer.id;
  assert.equal(manage(h.app.db, "designer", true), "managed");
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

test("an agent the repository sets: plain text, Markdown paragraphs, one line that says so", async () => {
  await page.goto(`${h.url}/agents/${ids.designer}`, { waitUntil: "networkidle0" });
  await page.waitForSelector("[data-from-repo-note]");
  assert.equal(await page.$eval("[data-from-repo-note]", (e) => (e as HTMLElement).innerText), "The repository sets this agent's job, instructions, how much it does on its own, its model, sandbox and monthly budget.");
  const paras = await page.$$eval(".agent-instructions .md p", (l) => l.map((e) => (e as HTMLElement).innerText));
  assert.deepEqual(paras, ["You draft screens for the team. Keep each screen to one task, and name every button with a verb.", "Never invent data."], "hard line breaks joined, paragraphs kept");
  assert.equal(await page.$$("textarea").then((l) => l.length), 0, "no instructions box");
  assert.equal(await page.$$('input[aria-label="Model"]').then((l) => l.length), 0, "no model box");
  assert.match(await page.$eval(".engine-model", (e) => (e as HTMLElement).innerText), /^example-model$/);
  const all = await text(page);
  assert.match(all, /How much Designer does on its own\s*Asks first/, "autonomy as text");
  assert.match(all, /Sandbox[\s\S]*Local/, "sandbox as text");
  assert.doesNotMatch(all, /Changes here are refused/, "no control that refuses");
  const buttons = await page.$$eval(".seg button, .seg [role=radio]", (l) => l.map((e) => (e as HTMLElement).innerText));
  for (const b of ["Asks first", "Does it, then tells me", "Fully on its own", "Docker"]) assert.ok(!buttons.includes(b), `no ${b} toggle`);
  // the job is plain text, with no Save for it; the name is a box for an admin, with a Save of its own
  const saves = await page.$$eval("button", (l) => l.filter((b) => (b as HTMLElement).innerText.trim() === "Save").length);
  assert.equal(saves, 0, "no Save for the job");
  assert.deepEqual(await page.$$eval(".field-row input", (l) => l.map((e) => e.getAttribute("aria-label"))), ["Name"], "a box for the name alone");
  assert.deepEqual(await page.$$eval(".field-row [data-from-repo]", (l) => l.map((e) => (e as HTMLElement).innerText)), ["Agent"], "the job as text");
});

test("Chats: \"+\" is the one way to start a chat, and a chat with one agent needs no name", async () => {
  await page.goto(`${h.url}/chats`, { waitUntil: "networkidle0" });
  await page.waitForSelector(".list-top h2 button");
  assert.deepEqual(await page.$$eval(".list-top h2 button", (l) => l.map((b) => b.getAttribute("aria-label"))), ["New chat"], "one button: +");
  await page.click('.list-top h2 button[aria-label="New chat"]');
  await page.waitForSelector("#cn");
  await page.click('.pickbox [role="checkbox"]');
  assert.equal(await page.$eval("#cn", (e) => e.getAttribute("placeholder")), "Designer", "the agent's name stands in");
  const start = await page.waitForSelector("xpath/.//button[normalize-space()='Start the chat']");
  assert.equal(await start!.evaluate((b) => (b as HTMLButtonElement).disabled), false, "no name needed");
  await start!.click();
  await waitFor(async () => page.url().includes("/chats/"), "the new chat opens", 10_000, 100);
  const chats = (await owner.get("/api/chats")).json.chats as any[];
  const made = chats.find((c) => c.name === "Designer");
  assert.ok(made, "named after the agent");
  assert.equal(made.kind, "group", "an ordinary group with one member");
});

test("a rename shows on a page that was already open, and an old mention keeps its text, with the new name as its tooltip", async () => {
  const chat = (await owner.post("/api/chats", { name: "Launch", agents: [ids.designer] })).json.chat;
  await owner.post(`/api/chats/${chat.id}/messages`, { body: "@designer please start" });
  // a task comment with the same mention, as a person's plain text and as an agent's Markdown
  const t = h.app.svc.createTask({ chatId: chat.id, title: "Draft the landing page", assigneeType: "agent", assigneeId: ids.designer, createdBy: ids.designer });
  await owner.post(`/api/tasks/${t.id}/comments`, { body: "@designer use the blue palette" });
  addComment(h.app, t.id, { type: "agent", id: ids.designer }, "Noted by @designer.");
  const card = await browser.newPage();
  await card.goto(`${h.url}/board?task=${t.id}`, { waitUntil: "networkidle0" });
  await card.waitForSelector(".tc-body .mention");
  const other = await browser.newPage();
  await other.goto(`${h.url}/chats/${chat.id}`, { waitUntil: "networkidle0" });
  // the test agent repeats the message in its reply, so the chat has the mention twice
  await waitFor(async () => (await other.$$(".mention")).length === 2, "the message and the reply", 20_000, 100);
  // in front again: a click waits for the button to show, which a tab behind another never reports
  await page.bringToFront();
  // managed and with no key yet: the page says why it can't be renamed, before Save
  await page.goto(`${h.url}/agents/${ids.designer}`, { waitUntil: "networkidle0" });
  const first = await page.waitForSelector('input[aria-label="Name"]');
  await first!.click({ count: 3 });
  await first!.type("Kit Two");
  assert.match(await (await page.waitForSelector("[data-rename-needs-key]"))!.evaluate((e) => (e as HTMLElement).innerText), /^@designer has no permanent key yet/);
  setAgentKey(h.app.db, "designer", "page-designer");
  await page.goto(`${h.url}/agents/${ids.designer}`, { waitUntil: "networkidle0" });
  const box = await page.waitForSelector('input[aria-label="Name"]');
  await box!.click({ count: 3 });
  await box!.type("Kit Two");
  assert.equal(await page.$eval("[data-new-mention]", (e) => (e as HTMLElement).innerText), "People will mention it as @kit-two.");
  assert.equal(await page.$("[data-rename-needs-key]"), null, "keyed: no warning");
  await (await page.waitForSelector("xpath/.//button[normalize-space()='Save name']"))!.click();
  await waitText(page, /@kit-two · joined/, "the new mention on the agent's page");
  await waitText(other, /Kit Two/, "the new name on the open chat");
  assert.deepEqual(await other.$$eval(".mention", (l) => l.map((e) => [(e as HTMLElement).innerText, e.getAttribute("title")])), [["@designer", "Kit Two (Agent)"], ["@designer", "Kit Two (Agent)"]]);
  const inComments = () => card.$$eval(".tc-body .mention", (l) => l.map((e) => [(e as HTMLElement).innerText, e.getAttribute("title")]));
  await waitFor(async () => (await inComments()).every(([, tip]) => tip === "Kit Two (Agent)"), "the new name on the open task's comments", 10_000, 100);
  assert.deepEqual(await inComments(), [["@designer", "Kit Two (Agent)"], ["@designer", "Kit Two (Agent)"]]);
  // the old name goes to another agent: the old comments still mean the first one
  const second = await owner.post("/api/agents", { name: "Designer", handle: "designer", engine: "mock", sandbox: "local", roleTitle: "Agent" });
  assert.equal(second.status, 200, JSON.stringify(second.json));
  await card.bringToFront();
  await card.reload({ waitUntil: "networkidle0" });
  await card.waitForSelector(".tc-body .mention");
  assert.deepEqual(await inComments(), [["@designer", "Kit Two (Agent)"], ["@designer", "Kit Two (Agent)"]], "after someone else takes the name");
  await card.close();
  await other.close();
});
