// SPDX-License-Identifier: AGPL-3.0-only
// One question, one card, in the browser: each kind of question shows once in the chat and once on the
// board, before and after its answer. Its window (web/src/ui/questionwindow.tsx) has none of a task's rows,
// its buttons carry their own words, nothing says "done" after a no, and work keeps its task list and its
// window. Generic names only.
// Run: npm run build && node --test e2e/question-one-card.e2e.ts
// ONE_CARD_SHOTS=<dir> also saves screenshots.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { startApp, Client, waitFor, type Harness } from "../test/helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SHOTS = process.env.ONE_CARD_SHOTS ?? "";
const OVERLAY = '.overlay:has([role="dialog"])';
let h: Harness, browser: Browser, page: Page, owner: Client;
let service: (method: string, path: string, body: unknown) => Promise<any>;
let designer = "";

const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const inner = (sel: string) => page.$eval(sel, (e) => (e as HTMLElement).innerText).then(flat);
const count = (text: string, what: string) => text.split(what).length - 1;
const thread = () => page.$$eval("[data-msg-id]", (l) => l.map((e) => (e as HTMLElement).innerText).join("\n")).then(flat);
const shot = async (name: string) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `one-card-${name}.png`) as `${string}.png` });
};
const say = (chat: string, body: string, question?: unknown) => h.app.svc.insertMessage({ chatId: chat, authorType: "agent", authorId: designer, kind: "text", body, meta: question ? { question } : {} });
/** What no question's window or card may say. */
const NOT_A_TASK = /Task list|Progress|Model use|Cancel task|Choose this|Assignee|Show the task|\bTask\b|Open the card|Open tasks|Archive/;

interface Kind {
  name: string;
  title: string;
  ask: Record<string, unknown>;
  /** answers in the chat, inside the question's card */
  answer: (card: string) => Promise<void>;
  /** the one line after the answer, in the chat and in the window under the question */
  line: RegExp;
  short: RegExp;
  closes: "done" | "cancelled";
}
const WHO = "Person A chose this, today at \\d{1,2}:\\d\\d(\\s[AP]M)?\\.";
const YES_NO = [
  { value: "yes", label: "Yes, start" },
  { value: "no", label: "No" },
];
const click = (value: string) => (card: string) => page.click(`${card} button[data-choice="${value}"]`);
const KINDS: Kind[] = [
  { name: "a no", title: "Should I start a new design?", ask: { choices: YES_NO }, answer: click("no"), line: new RegExp(`^Should I start a new design\\? No\\. ${WHO}$`), short: new RegExp(`^No\\. ${WHO}$`), closes: "cancelled" },
  {
    name: "an approval with a change",
    title: "Is the brief of Week plan right?",
    ask: { body: "It has five screens.", choices: [{ value: "approve", label: "Approve the brief" }, { value: "change", label: "Ask for a change", note: true }], ownAnswer: true, link: { label: "Look at the brief", url: "https://example.com/acme/brief" } },
    answer: async (card) => {
      assert.deepEqual(await page.$$eval(`${card} button[data-choice]`, (l) => l.map((b) => (b as HTMLElement).innerText.trim())), ["Approve the brief"], "the change has its field, no button");
      assert.equal(await page.$$(`${card} textarea`).then((l) => l.length), 1, "one text field");
      assert.equal(await inner(`${card} form label`), "Ask for a change");
      await page.type(`${card} textarea`, "Make the headline shorter.");
      await page.click(`${card} form button`);
    },
    line: new RegExp(`^Is the brief of Week plan right\\? Ask for a change\\. ${WHO} "Make the headline shorter\\."$`),
    short: new RegExp(`^Ask for a change\\. ${WHO} "Make the headline shorter\\."$`),
    closes: "done",
  },
  {
    name: "one of a series",
    title: "Should dates read Jan 5, 2030?",
    ask: { choices: [{ value: "fix", label: "Fix it" }, { value: "fine", label: "It's fine" }], series: { id: "week", at: 1, of: 1 } },
    answer: click("fine"),
    line: new RegExp(`^Should dates read Jan 5, 2030\\? It's fine\\. ${WHO}$`),
    short: new RegExp(`^It's fine\\. ${WHO}$`),
    closes: "done",
  },
  {
    name: "small menus",
    title: "Is this the page you want?",
    ask: { choices: [{ value: "header-with", label: "With search", menu: "Header", now: true }, { value: "header-none", label: "No header", menu: "Header" }, { value: "use", label: "Use this page" }] },
    answer: click("use"),
    line: new RegExp(`^Is this the page you want\\? Use this page\\. ${WHO}$`),
    short: new RegExp(`^Use this page\\. ${WHO}$`),
    closes: "done",
  },
  {
    name: "a dropdown",
    title: "Which studies should this use?",
    ask: { choices: [{ value: "s1", label: "Example study one" }, { value: "s2", label: "Example study two" }], pick: { many: true } },
    answer: async (card) => {
      await page.click(`${card} .q-pick-open`);
      await page.click(`${card} .q-pick-row[data-choice="s2"]`);
      await page.click(`${card} .q-pick .btn.primary`);
    },
    line: new RegExp(`^Which studies should this use\\? Example study two\\. ${WHO}$`),
    short: new RegExp(`^Example study two\\. ${WHO}$`),
    closes: "done",
  },
  {
    name: "files or a choice",
    title: "Which colors should the page use?",
    ask: { choices: [{ value: "upload", label: "Upload a theme export", file: true }, { value: "default", label: "Use the default theme" }] },
    answer: click("default"),
    line: new RegExp(`^Which colors should the page use\\? Use the default theme\\. ${WHO}$`),
    short: new RegExp(`^Use the default theme\\. ${WHO}$`),
    closes: "done",
  },
  {
    name: "own words",
    title: "When should the plan change?",
    ask: { choices: YES_NO, ownAnswer: true },
    answer: async (card) => {
      assert.equal(await inner(`${card} form label`), "Or say it in your own words");
      await page.type(`${card} textarea`, "Only on Mondays.");
      await page.click(`${card} form button`);
    },
    line: /^Person A answered "When should the plan change\?" in their own words: "Only on Mondays\.", today at \d{1,2}:\d\d(\s[AP]M)?\.$/,
    short: /^Person A answered in their own words: "Only on Mondays\.", today at \d{1,2}:\d\d(\s[AP]M)?\.$/,
    closes: "done",
  },
];

before(async () => {
  h = await startApp();
  owner = new Client(h.url);
  assert.equal((await owner.post("/api/setup", { email: "person-a@example.com", name: "Person A", password: "example-password-1", workspace: "Acme" })).status, 200);
  designer = (await owner.post("/api/agents", { name: "Designer", handle: "designer", engine: "mock", sandbox: "local", roleTitle: "Agent" })).json.agent.id;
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
  await page.setViewport({ width: 1440, height: 960 });
  page.on("pageerror", (e) => console.error("PAGE ERROR", (e as Error).message));
  await page.goto(h.url, { waitUntil: "networkidle0" });
  await page.evaluate(() => fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "person-a@example.com", password: "example-password-1" }) }));
});
after(async () => {
  await browser?.close();
  await h?.close();
});

const newChat = async (name: string) => (await owner.post("/api/chats", { name, agents: [designer] })).json.chat.id as string;
const plan = async (chat: string, title: string, steps: string[]) => (await service("POST", `/api/service/chats/${chat}/plans`, { agent: "designer", title, steps })).tasks.map((t: any) => t.id as string) as string[];
const ask = async (task: string, body: Record<string, unknown>) => (await service("POST", `/api/service/tasks/${task}/comments`, body)).comment.id as string;

/** The question on the board: one card, its title once; its window, the question once, and nothing of a task. */
async function onTheBoard(k: Kind, chat: string, task: string, state: string) {
  await page.goto(`${h.url}/board?chat=${chat}`, { waitUntil: "networkidle0" });
  await page.waitForSelector(`[data-task="${task}"]`, { timeout: 15_000 });
  assert.equal(await page.$$("[data-task]").then((l) => l.length), 1, "one card on the board");
  const card = await inner(`[data-task="${task}"]`);
  assert.equal(count(card, k.title), 1, card);
  assert.doesNotMatch(card, /Task list|\bDone\b|Canceled/, card);
  await page.click(`[data-task="${task}"] .board-card-t b`);
  await waitFor(async () => new RegExp(state).test(await inner(OVERLAY).catch(() => "")), `${k.name}: the window says ${state}`, 10_000, 100);
  await page.waitForSelector(`${OVERLAY} [data-open-question]`, { timeout: 10_000 });
  const all = await inner(OVERLAY);
  assert.equal(count(all, k.title), 1, `the question once in its window: ${all}`);
  assert.doesNotMatch(all, NOT_A_TASK, all);
  assert.doesNotMatch(all, /\bdone\b|Canceled/i, all);
  return all;
}

for (const k of KINDS)
  test(`${k.name}: once in the chat and once on the board, before and after the answer`, async () => {
    const chat = await newChat(`acme ${k.name}`);
    const [task] = await plan(chat, k.title, [k.title]);
    const q = await ask(task, { title: k.title, body: k.title, ...k.ask });
    say(chat, `A question for you: ${k.title}`, { taskId: task, commentId: q, title: k.title });

    // before, on the board
    const open = await onTheBoard(k, chat, task, "Needs input");
    assert.match(open, /Anyone in the chat/, "who may answer");
    const card = `[data-open-question="${q}"]`;
    for (const c of (k.ask.choices as { value: string; label: string; note?: boolean; menu?: string }[]).filter((c) => !c.menu && !k.ask.pick && !c.note)) assert.equal(await inner(`${OVERLAY} button[data-choice="${c.value}"]`), c.label, "the button carries its action");
    if (k.ask.link) assert.deepEqual(await page.$eval(`${OVERLAY} [data-question-link]`, (a) => [(a as HTMLElement).innerText.trim(), a.getAttribute("href"), a.getAttribute("target"), a.getAttribute("rel")]), ["Look at the brief", "https://example.com/acme/brief", "_blank", "noopener noreferrer nofollow"]);
    await shot(`${k.name.replaceAll(" ", "-")}-window`);

    // before, in the chat
    await page.goto(`${h.url}/chats/${chat}`, { waitUntil: "networkidle0" });
    await page.waitForSelector(card, { timeout: 15_000 });
    let text = await thread();
    assert.equal(count(text, k.title), 1, text);
    assert.equal(await page.$$("[data-open-question]").then((l) => l.length), 1);
    assert.doesNotMatch(text, /\d of \d done|Open tasks|Open the card|Choose this|Add my own answer/, text);
    await shot(`${k.name.replaceAll(" ", "-")}-chat`);

    await k.answer(card);
    await waitFor(async () => k.line.test(await inner(card).catch(() => "")), `${k.name}: one line in place of the card`, 10_000, 100);
    await service("PATCH", `/api/service/tasks/${task}`, { status: k.closes });
    await page.reload({ waitUntil: "networkidle0" });
    await page.waitForSelector(card, { timeout: 15_000 });
    await waitFor(async () => k.line.test(await inner(card).catch(() => "")), "the same after a reload", 10_000, 100);
    text = await thread();
    assert.equal(count(text, k.title), 1, text);
    assert.equal(await page.$$(`${card} button, ${card} textarea`).then((l) => l.length), 0, "nothing left to answer");
    assert.doesNotMatch(text, /\bdone\b|Open tasks|Open the card/i, text);
    await shot(`${k.name.replaceAll(" ", "-")}-answered`);

    // after, on the board
    await onTheBoard(k, chat, task, "Answered");
    assert.match(await inner(`${OVERLAY} [data-answered-by]`), k.short);
  });

test("work keeps its task list; while its question waits, the question has its window, and the task is one click behind", async () => {
  const chat = await newChat("acme work");
  const [draft] = await plan(chat, "Week plan", ["Draft the page", "Check the page"]);
  const title = "Which theme should the page use?";
  const q = await ask(draft, { title, body: title, choices: [{ value: "light", label: "Use the light one" }, { value: "dark", label: "Use the dark one" }] });
  say(chat, `A question for you: ${title}`, { taskId: draft, commentId: q, title });
  await page.goto(`${h.url}/chats/${chat}`, { waitUntil: "networkidle0" });
  await page.waitForSelector(`[data-open-question="${q}"]`, { timeout: 15_000 });
  assert.match(await thread(), /Week plan\s*0 of 2 done/, "real work has its list");

  await page.goto(`${h.url}/board?chat=${chat}&task=${draft}`, { waitUntil: "networkidle0" });
  await page.waitForSelector(`${OVERLAY} [data-open-question="${q}"]`, { timeout: 15_000 });
  let all = await inner(OVERLAY);
  assert.equal(count(all, title), 1, all);
  assert.doesNotMatch(all, /Task list|Progress|Cancel task|Assignee|Draft the page/, all);
  await page.click(`${OVERLAY} [data-show-task]`);
  await page.waitForSelector(`${OVERLAY} [data-cancel-task]`, { timeout: 5_000 });
  assert.match(await inner(OVERLAY), /Draft the page/, "the work, with its way to end it");
  await page.click(`${OVERLAY} button[data-choice="dark"]`);
  await waitFor(async () => /Designer is on it\./.test(await inner(OVERLAY)), "the work goes on", 10_000, 100);
  all = await inner(OVERLAY);
  assert.match(all, /Task list Week plan/, "in the task's window");
});
