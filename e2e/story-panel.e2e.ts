// SPDX-License-Identifier: AGPL-3.0-only
// A chat's Story panel (web/src/ui/storypanel.tsx; the server: server/src/chatstory.ts): the header's
// Story button opens a panel beside the chat with the chat's status messages, oldest first, each with
// its agent, time and rows as the chat shows them; a quiet line (a service's quiet note, a hand-off) is
// in neither; live updates change the panel; a click on one older than the messages on screen loads
// them, scrolls the chat to it and highlights it; and a chat with none says so. Generic names only.
// Run: npm run build && node --test e2e/story-panel.e2e.ts
// STORY_PANEL_SHOTS=<dir> also saves screenshots.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { startApp, Client, waitFor, type Harness } from "../test/helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SHOTS = process.env.STORY_PANEL_SHOTS ?? "";
let h: Harness, browser: Browser, page: Page, owner: Client;
let service: (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any }>;
const ids: Record<string, string> = {};

const QUIET_NOTE = "Queued the review of example-app";
const HANDOFF = "@reviewer please check the hero section";
const text = (p: Page) => p.evaluate(() => document.body.innerText);
const waitText = (p: Page, re: RegExp, what: string, ms = 20_000) => waitFor(async () => re.test(await text(p)), what, ms, 150);
const panelIds = () => page.$$eval(".story-p [data-story]", (l) => l.map((e) => e.getAttribute("data-story")));
const itemText = (id: string) => page.$eval(`.story-p [data-story="${id}"]`, (e) => (e as HTMLElement).innerText.replace(/\s+/g, " ").trim());
const shot = async (name: string) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `story-panel-${name}.png`) as `${string}.png` });
};

/** A status message by the agent, posted through the service's route, then dated `ts`. */
async function status(agent: string, line: string, helpers: unknown[], ts: number): Promise<string> {
  const r = await service("POST", `/api/service/chats/${ids.chat}/status`, { agent, line, helpers });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  h.app.db.prepare("UPDATE messages SET ts = ? WHERE id = ?").run(ts, r.json.messageId);
  return r.json.messageId;
}

before(async () => {
  h = await startApp();
  owner = new Client(h.url);
  assert.equal((await owner.post("/api/setup", { email: "person-a@example.com", name: "Person A", password: "example-password-1", workspace: "Acme" })).status, 200);
  const me = (await owner.get("/api/me")).json.user.id;
  const agent = async (name: string, handle: string, colour: string) =>
    (await owner.post("/api/agents", { name, handle, engine: "mock", sandbox: "local", roleTitle: "Agent", style: "twin", colour })).json.agent.id as string;
  const designer = await agent("Designer", "designer", "mint");
  const reviewer = await agent("Reviewer", "reviewer", "sky");
  const db = h.app.db;
  serviceCommand(db, "service-create", ["example-service"]);
  serviceCommand(db, "service-drive", ["example-service", "designer"]);
  serviceCommand(db, "service-drive", ["example-service", "reviewer"]);
  const token = serviceCommand(db, "service-token", ["example-service"]).stdout ?? "";
  service = async (method, path, body) => {
    const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => ({})) };
  };
  Object.assign(ids, { me, designer, reviewer });
  ids.chat = (await owner.post("/api/chats", { name: "acme launch", agents: [designer, reviewer] })).json.chat.id;
  ids.empty = (await owner.post("/api/chats", { name: "acme notes", agents: [designer] })).json.chat.id;

  const base = Date.now() - 3 * 3600_000;
  const svc = h.app.svc;
  svc.insertMessage({ chatId: ids.chat, authorType: "user", authorId: me, kind: "text", body: "Please build the landing page for example-app.", meta: {}, ts: base - 60_000 });
  ids.s1 = await status(
    "designer",
    "I drafted the landing page",
    [
      { id: "hero", name: "Hero", line: "Headline and picture", state: "done" },
      { id: "pricing", name: "Pricing", line: "Three plans", state: "done" },
    ],
    base,
  );
  // lines for services only: the chat hides them, and so must the story
  assert.equal((await service("POST", `/api/service/chats/${ids.chat}/messages`, { note: QUIET_NOTE, quiet: true })).status, 200);
  assert.equal((await service("POST", `/api/service/chats/${ids.chat}/handoffs`, { agent: "designer", text: HANDOFF })).status, 201);
  db.prepare("UPDATE messages SET ts = ? WHERE chat_id = ? AND ts > ?").run(base + 60_000, ids.chat, base + 1000);
  // enough talk after it that it is older than the messages the chat loads at first
  for (let i = 0; i < 130; i++)
    svc.insertMessage({ chatId: ids.chat, authorType: i % 2 ? "agent" : "user", authorId: i % 2 ? designer : me, kind: "text", body: `Note ${i + 1} on the draft`, meta: {}, ts: base + 120_000 + i * 10_000 });
  ids.s2 = await status("reviewer", "I'm checking the draft against the brief", [{ id: "brief", name: "Brief", line: "Section 2 of 4", state: "running" }], base + 60 * 60_000);
  ids.s3 = await status(
    "designer",
    "I'm writing the summary",
    [
      { id: "summary", name: "Summary", line: "", state: "running" },
      { id: "links", name: "Links", line: "Waiting for the review", state: "waiting" },
    ],
    base + 90 * 60_000,
  );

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

test("the Story button opens the panel: the status messages in order, each with its agent, time and rows as the chat shows them", async () => {
  await page.goto(`${h.url}/chats/${ids.chat}`, { waitUntil: "networkidle0" });
  await page.waitForSelector(`.thread [data-mid="${ids.s3}"]`);
  assert.equal(await page.$$(`.thread [data-mid="${ids.s1}"]`).then((l) => l.length), 0, "the first one is older than the messages on screen");
  assert.equal(await page.$$(".story-p").then((l) => l.length), 0, "closed at first");
  const btn = await page.waitForSelector("button.story-btn");
  assert.equal(await btn!.evaluate((e) => (e as HTMLElement).innerText.trim()), "Story");
  assert.equal(await btn!.evaluate((e) => e.getAttribute("aria-pressed")), "false");
  await btn!.click();
  await page.waitForSelector(".story-p [data-story]");
  assert.equal(await btn!.evaluate((e) => e.getAttribute("aria-pressed")), "true");
  assert.match(await page.$eval(".story-p .story-head", (e) => (e as HTMLElement).innerText), /^Story\s+The agents' status updates, oldest first\. Click one to see it in the chat\.$/);
  assert.deepEqual(await panelIds(), [ids.s1, ids.s2, ids.s3], "oldest first");
  assert.match(await itemText(ids.s1), /^Designer I drafted the landing page done Hero Headline and picture done Pricing Three plans \d{1,2}:\d\d(\s[AP]M)?$/);
  assert.match(await itemText(ids.s2), /^Reviewer I'm checking the draft against the brief working Brief Section 2 of 4 Stop \d{1,2}:\d\d(\s[AP]M)?$/);
  assert.match(await itemText(ids.s3), /^Designer I'm writing the summary working Summary Stop waiting Links Waiting for the review Stop \d{1,2}:\d\d(\s[AP]M)?$/);
  // the very drawing the chat uses: the same text, the same rows
  const inThread = await page.$eval(`.thread [data-mid="${ids.s3}"]`, (e) => (e as HTMLElement).innerHTML);
  const inPanel = await page.$eval(`.story-p [data-mid="${ids.s3}"]`, (e) => (e as HTMLElement).innerHTML);
  assert.equal(inPanel, inThread, "the panel draws a status message exactly as the chat");
  assert.equal(await page.$$eval(".story-p .when", (l) => l.length), 1, "one day, one day label");
  // the layout: the panel is a column beside the chat, not over it
  const box = await page.evaluate(() => {
    const r = (s: string) => {
      const b = document.querySelector(s)!.getBoundingClientRect();
      return { left: b.left, right: b.right, width: b.width };
    };
    return { convo: r(".convo"), panel: r(".story-p") };
  });
  assert.ok(box.panel.left >= box.convo.right - 1, "beside the chat");
  assert.ok(box.panel.width >= 300 && box.panel.width <= 400, `a drawer's width: ${box.panel.width}`);
  await shot("open");
});

test("a quiet note and a hand-off, for services only, are in neither the chat nor the story", async () => {
  const panel = await page.$eval(".story-p", (e) => (e as HTMLElement).innerText);
  const thread = await page.$eval(".thread", (e) => (e as HTMLElement).innerText);
  for (const hidden of [QUIET_NOTE, HANDOFF, "please check the hero"]) {
    assert.ok(!panel.includes(hidden), `not in the story: ${hidden}`);
    assert.ok(!thread.includes(hidden), `not in the chat: ${hidden}`);
  }
  // after loading the whole chat too (the first test's click comes later): the quiet lines stay out
  const r = await owner.get(`/api/chats/${ids.chat}/status-messages`);
  assert.deepEqual(
    r.json.messages.map((m: any) => m.id),
    [ids.s1, ids.s2, ids.s3],
  );
});

test("live: a status message's new rows and a new status message show in the panel as they arrive", async () => {
  const p = await service("PATCH", `/api/service/status/${ids.s2}`, { line: "I checked the draft against the brief", helpers: [{ id: "brief", name: "Brief", line: "All 4 sections", state: "done" }], done: true });
  assert.equal(p.status, 200, JSON.stringify(p.json));
  await waitFor(async () => /^Reviewer I checked the draft against the brief done Brief All 4 sections \d/.test(await itemText(ids.s2)), "the panel shows its new rows", 10_000, 100);
  const r = await service("POST", `/api/service/chats/${ids.chat}/status`, { agent: "designer", line: "I'm fixing the two notes from the review", helpers: [] });
  assert.equal(r.status, 201);
  ids.s4 = r.json.messageId;
  await waitFor(async () => (await panelIds()).length === 4, "the new one joins", 10_000, 100);
  assert.deepEqual(await panelIds(), [ids.s1, ids.s2, ids.s3, ids.s4], "at the end");
  assert.ok(!(await page.$eval(".story-p", (e) => (e as HTMLElement).innerText)).includes(QUIET_NOTE));
});

test("a click jumps to the message in the chat, loading earlier messages, and highlights it; the panel stays open", async () => {
  await page.click(`.story-p [data-story="${ids.s1}"] .voice-line`);
  const inView = () =>
    page.evaluate((id) => {
      const el = document.querySelector(`.thread [data-mid="${id}"]`);
      if (!el) return false;
      const t = document.querySelector(".thread")!.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return r.top >= t.top && r.bottom <= t.bottom;
    }, ids.s1);
  await waitFor(inView, "the first status message, scrolled into view", 15_000, 100);
  assert.equal(await page.$eval(`.thread [data-mid="${ids.s1}"]`, (e) => e.classList.contains("story-flash")), true, "highlighted");
  assert.equal(await page.$eval(`.story-p [data-story="${ids.s1}"]`, (e) => e.getAttribute("aria-current")), "true", "marked in the panel");
  assert.equal(await page.$$(".story-p").then((l) => l.length), 1, "the panel stays open beside the chat");
  assert.ok((await page.$$eval(".thread .m", (l) => l.length)) > 130, "earlier messages loaded");
  await new Promise((r) => setTimeout(r, 400)); // the highlight at its strongest, for the picture
  await shot("jumped");
  await waitFor(async () => !(await page.$eval(`.thread [data-mid="${ids.s1}"]`, (e) => e.classList.contains("story-flash"))), "the highlight fades", 6_000, 200);
  // the keyboard: Enter on an item jumps too
  await page.focus(`.story-p [data-story="${ids.s3}"]`);
  await page.keyboard.press("Enter");
  await waitFor(() => page.$eval(`.thread [data-mid="${ids.s3}"]`, (e) => e.classList.contains("story-flash")), "Enter jumps", 10_000, 100);
});

test("Info takes the panel's place, Close closes it; a chat with no status messages says so", async () => {
  await page.click('button[aria-label="Info"]');
  await waitFor(async () => (await page.$$(".story-p").then((l) => l.length)) === 0, "Info closes the story", 10_000, 100);
  await page.click("button.story-btn");
  await page.waitForSelector(".story-p");
  assert.equal(new URL(page.url()).search, "", "and the story closes Info");
  await page.click('.story-p button[aria-label="Close the story"]');
  await waitFor(async () => (await page.$$(".story-p").then((l) => l.length)) === 0, "closed", 10_000, 100);

  await page.goto(`${h.url}/chats/${ids.empty}`, { waitUntil: "networkidle0" });
  await page.click("button.story-btn");
  await page.waitForSelector(".story-p [data-story-empty]");
  assert.equal(await page.$eval(".story-p [data-story-empty]", (e) => (e as HTMLElement).innerText.trim()), "No status updates in this chat yet. When an agent posts one about its work, it shows up here.");
  assert.equal(await page.$$(".story-p [data-story]").then((l) => l.length), 0);
  await shot("empty");
});
