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
/** What the person's own message with their answer says. */
/** The person's own message, without the small line above it. */
const mine = (q: string) => page.$eval(`.m.me [data-answers="${q}"]`, (e) => { const c = e.cloneNode(true) as HTMLElement; c.querySelector(".answers-what")?.remove(); return c.textContent ?? ""; }).then(flat).catch(() => "");
const gone = async (card: string) => (await page.$(card)) === null || (await page.$$(`${card} button[data-choice], ${card} textarea`)).length === 0;
/** What no question's window or card may say. */
const NOT_A_TASK = /Task list|Progress|Model use|Cancel task|Choose this|Assignee|Show the task|\bTask\b|Open the card|Open tasks|Archive/;

interface Kind {
  name: string;
  title: string;
  ask: Record<string, unknown>;
  /** answers in the chat, inside the question's card */
  answer: (card: string) => Promise<void>;
  /** the person's own message in the chat after it; the window under the question says when, too */
  line: string;
  short: RegExp;
  closes: "done" | "cancelled";
}
const WHO = "Person A chose this, today at \\d{1,2}:\\d\\d(\\s[AP]M)?\\.";
const YES_NO = [
  { value: "yes", label: "Yes, start" },
  { value: "no", label: "No" },
];
/** Words for a card in a chat are written in its message field (web/src/ui/writeto.tsx). */
const write = async (button: string, line: string, words: string) => {
  await page.click(button);
  await waitFor(async () => (await inner(".write-to-what")) === line, line, 5_000, 50);
  await page.type('.composer textarea', words);
  await page.click('.composer [aria-label="Send"]');
};
const click = (value: string) => (card: string) => page.click(`${card} button[data-choice="${value}"]`);
const KINDS: Kind[] = [
  { name: "a no", title: "Should I start a new design?", ask: { choices: YES_NO }, answer: click("no"), line: "No", short: new RegExp(`^No\\. ${WHO}$`), closes: "cancelled" },
  {
    name: "an approval with a change",
    title: "Is the brief of Week plan right?",
    ask: { about: "the brief", body: "It has five screens.", choices: [{ value: "approve", label: "Approve the brief" }, { value: "change", label: "Ask for a change", note: true }], ownAnswer: true, link: { label: "Look at the brief", url: "https://example.com/acme/brief" } },
    answer: async (card) => {
      assert.deepEqual(await page.$$eval(`${card} button[data-choice]`, (l) => l.map((b) => (b as HTMLElement).innerText.trim())), ["Approve the brief"], "the change is none of them");
      assert.equal(await page.$$(`${card} textarea`).then((l) => l.length), 0, "no text field on the card");
      await write(`${card} [data-write="change"]`, "Changing: the brief", "Make the headline shorter.");
    },
    line: "Make the headline shorter.",
    short: new RegExp(`^Ask for a change\\. ${WHO} "Make the headline shorter\\."$`),
    closes: "done",
  },
  {
    name: "one of a series",
    title: "Should dates read Jan 5, 2030?",
    ask: { choices: [{ value: "fix", label: "Fix it" }, { value: "fine", label: "It's fine" }], series: { id: "week", at: 1, of: 1 } },
    answer: click("fine"),
    line: "It's fine",
    short: new RegExp(`^It's fine\\. ${WHO}$`),
    closes: "done",
  },
  {
    name: "small menus",
    title: "Is this the page you want?",
    ask: { choices: [{ value: "header-with", label: "With search", menu: "Header", now: true }, { value: "header-none", label: "No header", menu: "Header" }, { value: "use", label: "Use this page" }] },
    answer: click("use"),
    line: "Use this page",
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
    line: "Example study two",
    short: new RegExp(`^Example study two\\. ${WHO}$`),
    closes: "done",
  },
  {
    name: "files or a choice",
    title: "Which colors should the page use?",
    ask: { choices: [{ value: "upload", label: "Upload a theme export", file: true }, { value: "default", label: "Use the default theme" }] },
    answer: click("default"),
    line: "Use the default theme",
    short: new RegExp(`^Use the default theme\\. ${WHO}$`),
    closes: "done",
  },
  {
    name: "own words",
    title: "When should the plan change?",
    ask: { about: "the time of the change", choices: YES_NO, ownAnswer: true },
    answer: async (card) => {
      assert.equal(await inner(`${card} [data-write="own"]`), "Or say it in your own words");
      await write(`${card} [data-write="own"]`, "Answering: the time of the change", "Only on Mondays.");
    },
    line: "Only on Mondays.",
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
    await waitFor(async () => (await mine(q)) === k.line && (await gone(card)), `${k.name}: the person's own message in place of the card`, 10_000, 100);
    await service("PATCH", `/api/service/tasks/${task}`, { status: k.closes });
    await page.reload({ waitUntil: "networkidle0" });
    await waitFor(async () => (await mine(q)) === k.line && (await gone(card)), "the same after a reload", 15_000, 100);
    text = await thread();
    assert.equal(count(text, k.title), 1, `what was asked stays, once: ${text}`);
    assert.doesNotMatch(text, /\bdone\b|Open tasks|Open the card|chosen by/i, text);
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
  assert.match(await thread(), /Week plan\s*Draft the page[\s\S]*Check the page/, "real work has its list");

  await page.goto(`${h.url}/board?chat=${chat}&task=${draft}`, { waitUntil: "networkidle0" });
  await page.waitForSelector(`${OVERLAY} [data-open-question="${q}"]`, { timeout: 15_000 });
  let all = await inner(OVERLAY);
  assert.equal(count(all, title), 1, all);
  assert.doesNotMatch(all, /Task list|Progress|Cancel task|Assignee|Draft the page/, all);
  await page.click(`${OVERLAY} [data-show-task]`);
  await page.waitForSelector(`${OVERLAY} [data-cancel-task]`, { timeout: 5_000 });
  assert.match(await inner(OVERLAY), /Draft the page/, "the work, with its way to end it");
  await page.click(`${OVERLAY} button[data-choice="dark"]`);
  await waitFor(async () => /In progress/.test(await inner(OVERLAY)), "the work goes on", 10_000, 100);
  await page.$eval(`${OVERLAY} [data-task-details]`, (e) => ((e as HTMLDetailsElement).open = true));
  all = await inner(OVERLAY);
  assert.match(all, /Task list Week plan/, "in the task's window");
});

// ---- a question about a file a person sent, in the shape a service sends it: its title in the text again

const USES = [
  { value: "read", label: "Just read it", description: "Your questions about it are answered here. Nothing is kept." },
  { value: "add", label: "Put it with an old one", description: "Say which one, in a few words.", note: true },
  { value: "new", label: "Start a new one", description: "Say its name.", note: true },
];
const FILES = { "a file's name": "example_notes-week.one.txt", "a long name, cut in the title": `example_notes_${"week.".repeat(18)}one_two.txt` };

/** The chat's messages, from the first to the last, as a picture. */
async function chatPicture(): Promise<string> {
  await new Promise((r) => setTimeout(r, 400)); // its images and fonts
  const clip = await page.evaluate(() => {
    const box = document.querySelector(".thread")!.getBoundingClientRect();
    const all = [...document.querySelectorAll("[data-msg-id]")].map((e) => e.getBoundingClientRect());
    const top = Math.max(box.top, Math.min(...all.map((r) => r.top)) - 16);
    return { x: box.left, y: top, width: box.width, height: Math.min(box.bottom, Math.max(...all.map((r) => r.bottom)) + 16) - top };
  });
  return page.screenshot({ clip, encoding: "base64" }) as Promise<string>;
}

/** Two pictures of the app, one below the other, each with its name above it. QUESTION_CARD_PNG=<file> keeps it. */
async function savePicture(path: string, shots: [string, string][], width: number) {
  const sheet = await browser.newPage();
  await sheet.setViewport({ width: width + 64, height: 600, deviceScaleFactor: 2 });
  await sheet.setContent(
    `<body style="margin:0;padding:24px 32px 32px;background:#d9dce1;font:600 20px system-ui,sans-serif;color:#1d2129">${shots
      .map(([name, png]) => `<h1 style="font-size:20px;margin:8px 0 12px">${name}</h1><img style="display:block;width:${width}px;margin-bottom:28px;border:1px solid #9aa1ab" src="data:image/png;base64,${png}">`)
      .join("")}</body>`,
    { waitUntil: "load" },
  );
  await sheet.screenshot({ path: path as `${string}.png`, fullPage: true });
  await sheet.close();
}

for (const [what, file] of Object.entries(FILES))
  test(`a question about a file, ${what}: said once, no task list, and one short line after the answer`, async () => {
    const cut = file.length > 80;
    const title = `How should I use ${cut ? `${file.slice(0, 79)}…` : file}?`;
    const chat = await newChat(`acme files ${cut ? "two" : "one"}`);
    const me = (await owner.get("/api/me")).json.user.id;
    h.app.svc.insertMessage({ chatId: chat, authorType: "user", authorId: me, kind: "text", body: "Can you look at this file?", meta: { files: [{ id: `file_example_${cut ? 2 : 1}`, name: file, size: 2048 }] } });
    const [task] = await plan(chat, title, [title]);
    const q = await ask(task, { title, body: `How should I use ${file}? There are none yet.`, choices: USES });
    say(chat, `A question for you: ${title}`, { taskId: task, commentId: q, title });
    if (cut) {
      // as a server before this one stored the list: no word that it is only a question
      const row = h.app.db.prepare("SELECT id, meta FROM messages WHERE kind = 'plan' AND chat_id = ?").get(chat) as any;
      const meta = JSON.parse(row.meta);
      for (const t of meta.steps) delete t.asks;
      h.app.db.prepare("UPDATE messages SET meta = ? WHERE id = ?").run(JSON.stringify(meta), row.id);
    }

    // it waits on the board, under Needs input
    await page.goto(`${h.url}/board?chat=${chat}`, { waitUntil: "networkidle0" });
    await page.waitForSelector(`[data-col="needs_you"] [data-task="${task}"]`, { timeout: 15_000 });

    await page.setViewport({ width: 1100, height: 960, deviceScaleFactor: 2 });
    await page.goto(`${h.url}/chats/${chat}`, { waitUntil: "networkidle0" });
    const card = `[data-open-question="${q}"]`;
    await page.waitForSelector(`${card} button[data-choice="read"]`, { timeout: 15_000 });
    let text = await thread();
    assert.equal(count(text, "How should I use"), 1, text);
    assert.equal(await inner(`${card} .q-title`), `How should I use ${file}?`, "the whole question, also when its title came cut");
    assert.equal(await inner(`${card} .q-body`), "There are none yet.");
    assert.doesNotMatch(text, /\d of \d done|Task list|Open the card|Choose this/, text);
    const width = await page.$eval(".thread", (e) => e.getBoundingClientRect().width);
    const spill = await page.$$eval(`${card} button[data-choice]`, (l) => l.filter((b) => b.scrollHeight > b.clientHeight || b.scrollWidth > b.clientWidth).map((b) => (b as HTMLElement).innerText));
    assert.deepEqual(spill, [], "each button is as tall as its words");
    const open = await chatPicture();

    await page.click(`${card} button[data-choice="read"]`);
    await waitFor(async () => (await inner(card).catch(() => "")) === "" && (await mine(q)) === "Just read it", "the person's own message", 10_000, 100);
    await service("PATCH", `/api/service/tasks/${task}`, { status: "done" });
    await page.reload({ waitUntil: "networkidle0" });
    await page.waitForSelector(`.asked[data-asked="${q}"]`, { timeout: 15_000 });
    text = await thread();
    assert.equal(count(text, "How should I use"), 1, text);
    assert.doesNotMatch(text, /\bdone\b|Task list|Open the card/i, text);
    await page.mouse.move(5, 5);
    const answered = await chatPicture();
    const to = process.env.QUESTION_CARD_PNG;
    if (to && !cut) await savePicture(to, [["Before the answer", open], ["After the answer", answered]], width);

    // what it was about stands there whole, with nothing to press; the details are in the task's window
    assert.match(await inner(`.asked[data-asked="${q}"]`), /There are none yet\./);
    assert.equal(await page.$$eval(`.asked[data-asked="${q}"] :is(button, input, textarea)`, (l) => l.length), 0);
    await page.goto(`${h.url}/board?task=${task}`, { waitUntil: "networkidle0" });
    await page.waitForSelector(`${OVERLAY} [data-answered-by]`, { timeout: 10_000 });
    const all = await inner(OVERLAY);
    assert.equal(count(all, `How should I use ${file}?`), 1, all);
    assert.equal(count(all, "How should I use"), 1, all);
    assert.match(all, /Just read it\. Person A chose this, today at \d/);
    assert.doesNotMatch(all, NOT_A_TASK, all);
    await page.setViewport({ width: 1440, height: 960 });
  });

test("a choice that waits for words: a second click gives the field back; chosen without them, its box still shows", async () => {
  const chat = await newChat("acme words");
  const title = "Where should this go?";
  const [task] = await plan(chat, title, [title]);
  const q = await ask(task, { title, body: title, choices: USES, ownAnswer: true });
  say(chat, `A question for you: ${title}`, { taskId: task, commentId: q, title });
  await page.goto(`${h.url}/chats/${chat}`, { waitUntil: "networkidle0" });
  const card = `[data-open-question="${q}"]`;
  const line = () => inner(".write-to-what");
  await page.waitForSelector(`${card} [data-write="own"]`, { timeout: 15_000 });
  await page.click(`${card} [data-write="own"]`);
  await waitFor(async () => /^Answering: /.test(await line()), "the message field answers in own words", 5_000, 50);
  await page.click(`${card} button[data-choice="new"]`);
  await waitFor(async () => /^Changing: /.test(await line()), "the message field is the choice's", 5_000, 50);
  await page.click(".write-to button");

  // answered elsewhere with the choice alone: it waits for the words
  assert.equal((await owner.post(`/api/tasks/${task}/comments/${q}/answer`, { choice: "new" })).status, 201);
  await page.waitForSelector(`[data-note-for="${q}"] [data-write]`, { timeout: 10_000 });
  await page.click(`[data-note-for="${q}"] [data-write]`);
  await page.type(".composer textarea", "Week plan");
  await page.click('.composer [aria-label="Send"]');
  await waitFor(async () => (await page.$$eval(".m.me [data-answers]", (l) => l.map((e) => (e as HTMLElement).innerText.trim()).join("|"))) === "Start a new one|Week plan", "the choice, then the words", 10_000, 100);
});

test("a question nobody answered on a finished task: closed, with nothing to answer, in the chat and in its window", async () => {
  const chat = await newChat("acme closed");
  const title = "Should I go on?";
  const [task] = await plan(chat, title, [title]);
  const first = await ask(task, { title, body: title, choices: YES_NO });
  assert.equal((await owner.post(`/api/tasks/${task}/comments/${first}/answer`, { choice: "yes" })).status, 201);
  const second = await ask(task, { title: "In blue or in green?", body: "In blue or in green?", choices: [{ value: "blue", label: "Blue" }, { value: "green", label: "Green" }], ownAnswer: true });
  say(chat, "A question for you: In blue or in green?", { taskId: task, commentId: second, title });
  await page.goto(`${h.url}/chats/${chat}`, { waitUntil: "networkidle0" });
  const card = `[data-open-question="${second}"]`;
  await page.waitForSelector(`${card} button[data-choice="blue"]`, { timeout: 15_000 });
  await service("PATCH", `/api/service/tasks/${task}`, { status: "cancelled" });
  const over = async (at: string) => {
    await page.waitForSelector(`${at}${card} [data-question-closed]`, { timeout: 10_000 });
    assert.equal(await inner(`${at}${card} [data-question-closed]`), "This question is closed. Nobody answered it.");
    assert.equal(await page.$$(`${at}${card} button, ${at}${card} textarea`).then((l) => l.length), 0, "nothing to answer");
  };
  // live, with no reload: the question whole, with why nobody can answer it any more
  await page.waitForSelector(`[data-closed-question="${second}"]`, { timeout: 10_000 });
  assert.equal(await inner(`[data-closed-question="${second}"]`), "This question is closed. Nobody answered it.");
  assert.match(await inner(`.asked[data-asked="${second}"]`), /In blue or in green\?/);
  assert.equal(await page.$(card), null, "nothing to answer");

  await page.goto(`${h.url}/board?chat=${chat}&task=${task}`, { waitUntil: "networkidle0" });
  await over(`${OVERLAY} `);
  const all = await inner(OVERLAY);
  assert.match(all, /Closed/);
  assert.doesNotMatch(all, /Answered|Needs input/, all);
  const board = await inner(`[data-task="${task}"]`);
  assert.match(board, /Canceled/, board);
  assert.doesNotMatch(board, /Answered/i, board);
});
