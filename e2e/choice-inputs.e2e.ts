// SPDX-License-Identifier: AGPL-3.0-only
// A question whose choices open a list or a text field on its card (server/src/choiceinputs.ts), in the
// browser: the buttons in one row, the list, the field, what's missing, the line after each answer, the
// keyboard, a long list, and a phone. Made-up words only, from question-words.json.
// Run: npm run build && node --test e2e/choice-inputs.e2e.ts
// CHOICE_INPUTS_PNG=<file> keeps a picture of each state. QUESTION_WORDS=<file> takes the words from another
// file of the same shape, so that a team can look at its own agent's words without putting them here.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { startApp, Client, waitFor, type Harness } from "../test/helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const WORDS = JSON.parse(readFileSync(process.env.QUESTION_WORDS || join(import.meta.dirname, "question-words.json"), "utf8"));
const ASK = WORDS.question;
const LIST = ASK.choices.find((c: any) => c.list);
const FIELD = ASK.choices.find((c: any) => c.field);
const PLAIN = ASK.choices.find((c: any) => !c.list && !c.field);
const WHO = "Person A";
/** What the person's own message says after a list or a field. */
const line = (c: any, label: string) => `${c.label}: ${label}`;

let h: Harness, browser: Browser, page: Page, owner: Client, agent = "";
let service: (method: string, path: string, body: unknown) => Promise<any>;
const shots: [string, string][] = [];
const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const inner = (sel: string) => page.$eval(sel, (e) => (e as HTMLElement).innerText).then(flat);
const button = (card: string, c: any) => `${card} button[data-choice="${c.value}"]`;
const focused = () => page.evaluate(() => { const e = document.activeElement as HTMLInputElement; return { type: e.type, choice: e.dataset.choice ?? "", item: (e.closest("[data-item]") as HTMLElement | null)?.dataset.item ?? "" }; });

before(async () => {
  h = await startApp();
  owner = new Client(h.url);
  assert.equal((await owner.post("/api/setup", { email: "person-a@example.com", name: WHO, password: "example-password-1", workspace: "Acme" })).status, 200);
  agent = (await owner.post("/api/agents", { ...WORDS.agent, engine: "mock", sandbox: "local", roleTitle: "Agent" })).json.agent.id;
  serviceCommand(h.app.db, "service-create", ["example-service"]);
  serviceCommand(h.app.db, "service-drive", ["example-service", WORDS.agent.handle]);
  const token = serviceCommand(h.app.db, "service-token", ["example-service"]).stdout ?? "";
  service = async (method, path, body) => {
    const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    const json = (await r.json()) as any;
    assert.ok(r.ok, JSON.stringify(json));
    return json;
  };
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox"] });
  page = await browser.newPage();
  page.on("pageerror", (e) => console.error("PAGE ERROR", (e as Error).message));
  await page.setViewport({ width: 1100, height: 900, deviceScaleFactor: 2 });
  await page.goto(h.url, { waitUntil: "networkidle0" });
  await page.evaluate(() => fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "person-a@example.com", password: "example-password-1" }) }));
});
after(async () => {
  const to = process.env.CHOICE_INPUTS_PNG;
  if (to && shots.length && browser) {
    const sheet = await browser.newPage();
    await sheet.setViewport({ width: 900, height: 600, deviceScaleFactor: 2 });
    await sheet.setContent(`<body style="margin:0;padding:24px 32px;background:#d9dce1;font:600 20px system-ui,sans-serif;color:#1d2129">${shots.map(([name, png]) => `<h1 style="font-size:20px;margin:8px 0 12px">${name}</h1><img style="display:block;max-width:836px;max-height:900px;margin-bottom:26px;border:1px solid #9aa1ab" src="data:image/png;base64,${png}">`).join("")}</body>`, { waitUntil: "load" });
    await sheet.screenshot({ path: to as `${string}.png`, fullPage: true });
  }
  await browser?.close();
  await h?.close();
});

let n = 0;
/** The question's window, over the Board. */
let windowAt = "";
/** The question in a chat of its own, open in the browser: its card. */
async function asked(ask: any = ASK): Promise<string> {
  const chat = (await owner.post("/api/chats", { name: `files ${++n}`, agents: [agent] })).json.chat.id as string;
  const task = (await service("POST", `/api/service/chats/${chat}/plans`, { agent: WORDS.agent.handle, title: ask.title, steps: [ask.title] })).tasks[0].id as string;
  const q = (await service("POST", `/api/service/tasks/${task}/comments`, ask)).comment.id as string;
  h.app.svc.insertMessage({ chatId: chat, authorType: "agent", authorId: agent, kind: "text", body: `A question for you: ${ask.title}`, meta: { question: { taskId: task, commentId: q, title: ask.title } } });
  windowAt = `${h.url}/board?chat=${chat}&task=${task}`;
  await page.goto(`${h.url}/chats/${chat}`, { waitUntil: "networkidle0" });
  const card = `[data-open-question="${q}"]`;
  await page.waitForSelector(`${card} button[data-choice]`, { timeout: 15_000 });
  return card;
}
/** Keeps the chat's messages as a picture, under this name. */
async function shot(name: string) {
  if (!process.env.CHOICE_INPUTS_PNG) return;
  await page.mouse.move(5, 5);
  await new Promise((r) => setTimeout(r, 400));
  const clip = await page.evaluate(() => {
    const box = document.querySelector(".thread")!.getBoundingClientRect();
    const all = [...document.querySelectorAll("[data-msg-id]")].map((e) => e.getBoundingClientRect());
    const top = Math.max(box.top, Math.min(...all.map((r) => r.top)) - 12);
    return { x: box.left, y: top, width: box.width, height: Math.min(box.bottom, Math.max(...all.map((r) => r.bottom)) + 12) - top };
  });
  shots.push([name, (await page.screenshot({ clip, encoding: "base64" })) as string]);
}
/** Answered: the card is gone, and the person's own message says this. */
const answered = (card: string, text: string) => waitFor(async () => (await page.$(card)) === null && (await page.$$eval(".m.me [data-answers]", (l) => (l.at(-1) as HTMLElement | undefined)?.innerText ?? "").then(flat)) === text, text, 10_000, 100);
/** Buttons and fields that stick out of the card, or whose words don't fit. */
const spills = (card: string) => page.$eval(card, (c) => [...c.querySelectorAll<HTMLElement>("button,input,.q-more-list")].filter((e) => e.getBoundingClientRect().right > c.getBoundingClientRect().right + 1 || (e.tagName === "BUTTON" && (e.scrollWidth > e.clientWidth || e.scrollHeight > e.clientHeight))).map((e) => e.outerHTML.slice(0, 80)));

test("the card: the question once, its buttons in one row, nothing beside them; a plain choice answers at once", async () => {
  const card = await asked();
  assert.equal(await inner(card), flat([ASK.title, ...ASK.choices.map((c: any) => c.label)].join(" ")));
  const tops = await page.$$eval(`${card} button[data-choice]`, (l) => l.map((b) => Math.round(b.getBoundingClientRect().top)));
  assert.equal(new Set(tops).size, 1, "one row");
  assert.deepEqual(await spills(card), []);
  await shot("The question");
  await page.click(button(card, PLAIN));
  await answered(card, PLAIN.label);
  await shot(`After "${PLAIN.label}"`);
});

test("the list: opens on the card, says what's missing, and the line names what was picked", async () => {
  const card = await asked();
  await page.click(button(card, LIST));
  await page.waitForSelector(`${card} [role="radiogroup"]`);
  assert.equal(await page.$eval(button(card, LIST), (b) => b.getAttribute("aria-expanded")), "true");
  assert.deepEqual(await page.$$eval(`${card} [data-item]`, (l) => l.map((e) => (e as HTMLElement).innerText.trim())), LIST.list.items.map((x: any) => x.label));
  await page.click(`${card} form button`);
  assert.equal(await inner(`${card} [role="alert"]`), LIST.list.empty);
  const item = LIST.list.items[0];
  await page.click(`${card} [data-item="${item.value}"]`);
  assert.equal(await page.$(`${card} [role="alert"]`), null, "picked: nothing is missing");
  await shot(`"${LIST.label}" opens the list`);
  await page.click(`${card} form button`);
  await answered(card, line(LIST, item.label));
  await page.reload({ waitUntil: "networkidle0" });
  await answered(card, line(LIST, item.label));
  await shot(`After "${LIST.list.button}"`);
});

test("the field: an empty name says so where it's typed, and the line names what was written", async () => {
  const card = await asked();
  await page.click(button(card, FIELD));
  const input = `${card} form input[type="text"]`;
  await page.waitForSelector(input);
  assert.equal(await inner(`${card} form label`), FIELD.field.label);
  await page.type(input, "   ");
  await page.click(`${card} form button`);
  assert.equal(await inner(`${card} [role="alert"]`), FIELD.field.empty);
  const said = await page.$eval(input, (e) => ({ invalid: e.getAttribute("aria-invalid"), why: document.getElementById(e.getAttribute("aria-describedby") ?? "")?.innerText, label: (e as HTMLInputElement).labels?.[0].innerText, focus: document.activeElement === e }));
  assert.deepEqual(said, { invalid: "true", why: FIELD.field.empty, label: FIELD.field.label, focus: true });
  await page.click(input, { clickCount: 3 });
  await page.keyboard.press("Backspace");
  await page.click(`${card} form button`);
  assert.equal(await inner(`${card} [role="alert"]`), FIELD.field.empty);
  await shot(`"${FIELD.label}" with an empty name`);
  await page.type(input, WORDS.name);
  await shot(`"${FIELD.label}" with a name`);
  await page.keyboard.press("Enter");
  await answered(card, line(FIELD, WORDS.name));
  await shot(`After "${FIELD.field.button}"`);
});

test("the keyboard: a button opens its field, Escape closes it and gives the focus back, one at a time", async () => {
  const card = await asked();
  await page.focus(button(card, FIELD));
  await page.keyboard.press("Enter");
  await page.waitForSelector(`${card} form input[type="text"]`);
  assert.equal((await focused()).type, "text");
  await page.keyboard.press("Escape");
  await waitFor(async () => !(await page.$(`${card} form`)), "closed", 5_000, 50);
  assert.equal((await focused()).choice, FIELD.value);
  await page.focus(button(card, LIST));
  await page.keyboard.press("Space");
  await page.waitForSelector(`${card} [role="radiogroup"]`);
  await page.keyboard.press("Space");
  assert.equal((await focused()).item, LIST.list.items[0].value);
  await page.click(button(card, FIELD));
  await page.waitForSelector(`${card} form input[type="text"]`);
  assert.equal(await page.$$(`${card} form`).then((l) => l.length), 1, "one at a time");
  await page.click(button(card, FIELD));
  await waitFor(async () => !(await page.$(`${card} form`)), "a second press closes it", 5_000, 50);
});

const MANY = Array.from({ length: 40 }, (_, i) => ({ value: `n${i + 1}`, label: `Example number ${i + 1}${i === 20 ? " with a name so long that it needs more than one line on any phone" : ""}` }));
const many = { ...ASK, choices: ASK.choices.map((c: any) => (c.list ? { ...c, list: { ...c.list, items: MANY } } : c)) };

test("forty in the list: about six show, the rest scrolls, and a search finds one", async () => {
  const card = await asked(many);
  await page.click(button(card, LIST));
  await page.waitForSelector(`${card} input[type="search"]`);
  assert.equal((await focused()).type, "search");
  const box = await page.$eval(`${card} .q-more-list`, (e) => ({ tall: e.clientHeight, all: e.scrollHeight }));
  assert.ok(box.tall < 300 && box.all > 1000, JSON.stringify(box));
  await page.click(`${card} [data-item="n1"]`);
  await page.type(`${card} input[type="search"]`, "number 33");
  assert.deepEqual(await page.$$eval(`${card} [data-item]`, (l) => l.map((e) => (e as HTMLElement).dataset.item)), ["n33"]);
  await page.click(`${card} form button`);
  assert.equal(await inner(`${card} [role="alert"]`), LIST.list.empty, "one the search hides isn't picked any more");
  await page.click(`${card} [data-item="n33"]`);
  await page.click(`${card} form button`);
  await answered(card, line(LIST, "Example number 33"));
});

/** What makes the page wider than the window; empty when nothing does. */
const wide = () => page.evaluate(() => (document.documentElement.scrollWidth <= innerWidth ? [] : [`page ${document.documentElement.scrollWidth}, window ${innerWidth}`, ...[...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).slice(0, 12).map((e) => `${e.tagName}.${String(e.className).slice(0, 60)} ${Math.round(e.getBoundingClientRect().right)}`)]));

const LONG = `What should I do with ${"a-long-file-name-".repeat(5)}end.txt?`;
test("a long question, a list of one long name: both are whole, open and afterwards", async () => {
  const name = `Everything about ${"the old market square and ".repeat(4)}`.trim();
  const card = await asked({ ...ASK, title: LONG, body: LONG, choices: ASK.choices.map((c: any) => (c.list ? { ...c, list: { ...c.list, items: [{ value: "one", label: name }] } } : c)) });
  await page.click(button(card, LIST));
  await page.waitForSelector(`${card} [data-item="one"]`);
  assert.equal(await inner(`${card} .q-title`), LONG);
  assert.equal(await inner(`${card} [data-item="one"]`), name);
  assert.deepEqual(await spills(card), []);
  assert.deepEqual(await page.$$eval(`${card} .q-title, ${card} [data-item] span`, (l) => l.filter((e) => e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0).map((e) => e.className)), [], "no letter is cut");
  await page.click(`${card} [data-item="one"]`);
  await page.click(`${card} form button`);
  await answered(card, line(LIST, name));
});

// the chat's own screen has two columns on a phone too: a question is answered in its window there
test("a phone, in the question's window: nothing sticks out, every target is big enough for a thumb, and it's answered", async () => {
  const card = await asked({ ...many, title: LONG, body: LONG });
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  try {
    await page.goto(windowAt, { waitUntil: "networkidle0" });
    await page.waitForSelector(button(card, LIST), { timeout: 15_000 });
    assert.deepEqual(await wide(), [], "before anything is open");
    assert.deepEqual(await spills(card), []);
    await page.click(button(card, LIST));
    await page.waitForSelector(`${card} .q-more-list`);
    assert.deepEqual(await spills(card), []);
    assert.deepEqual(await page.$$eval(`${card} button, ${card} .q-pick-row, ${card} input[type="search"]`, (l) => l.filter((e) => e.getBoundingClientRect().height < 44).map((e) => e.outerHTML.slice(0, 80))), []);
    await page.click(button(card, FIELD));
    await page.waitForSelector(`${card} form input[type="text"]`);
    assert.deepEqual(await spills(card), []);
    assert.deepEqual(await wide(), []);
    await page.type(`${card} form input[type="text"]`, WORDS.name);
    if (process.env.CHOICE_INPUTS_PNG) shots.push(["On a phone, in the question's window", (await page.screenshot({ encoding: "base64" })) as string]);
    await page.tap(`${card} form button`);
    await page.waitForSelector(`${card} [data-answered-by]`, { timeout: 10_000 });
    assert.match(await inner(card), new RegExp(FIELD.said.replace("{answer}", WORDS.name)));
  } finally {
    await page.setViewport({ width: 1100, height: 900, deviceScaleFactor: 2 });
  }
});

test("a card of today, with words beside a button, keeps its table", async () => {
  const card = await asked({ title: "Which theme should the page use?", body: "Which theme should the page use?", choices: [{ value: "light", label: "Light", description: "Best by day." }, { value: "dark", label: "Dark" }] });
  assert.equal(await page.$$(`${card} .q-options tr`).then((l) => l.length), 2);
  assert.match(await inner(card), /Best by day\./);
});

test("the line afterwards: another one takes its place on the open page, with the reason under it when it came out otherwise", async () => {
  const card = await asked();
  await page.click(button(card, LIST));
  await page.waitForSelector(`${card} [role="radiogroup"]`);
  const item = LIST.list.items[0];
  await page.click(`${card} [data-item="${item.value}"]`);
  const q = await page.$eval(card, (e) => (e as HTMLElement).dataset.openQuestion);
  await page.click(`${card} form button`);
  await answered(card, line(LIST, item.label));
  const task = new URL(windowAt).searchParams.get("task");
  const later = (body: unknown) => service("PATCH", `/api/service/tasks/${task}/comments/${q}`, body);
  await later({ said: "Not kept in {answer}", why: "The folder can't be reached" });
  await waitFor(async () => (await inner(".asked-why").catch(() => "")) === `Not kept in ${item.label}. The folder can't be reached.`, "what came out instead", 10_000, 100);
  await later({ said: "Kept in {answer}" });
  await waitFor(async () => (await page.$(".asked-why")) === null, "nothing more to say", 10_000, 100);
  await page.goto(windowAt, { waitUntil: "networkidle0" });
  await waitFor(async () => flat(await page.$eval("body", (e) => (e as HTMLElement).innerText)).includes(`Kept in ${item.label}`), "in the task's window", 10_000, 100);
});

test("a list to pick several from: its button says what it does, and a choice beside it answers with one click", async () => {
  const several = { title: "Which projects should this use?", body: "Which projects should this use?", choices: [...LIST.list.items.slice(0, 2), { value: "without", label: "Use no project" }], pick: { many: true, button: "Use them", beside: ["without"] } };
  const open = async () => {
    const card = await asked(several);
    await page.click(`${card} .q-pick-open`);
    await page.waitForSelector(`${card} .q-pick-list`);
    return card;
  };
  let card = await open();
  assert.equal((await page.$$(`${card} .q-pick-row`)).length, 2, "not in the list");
  assert.deepEqual(await page.$$eval(`${card} .q-pick-f button`, (l) => l.map((b) => [(b as HTMLElement).innerText.trim(), (b as HTMLButtonElement).disabled])), [["Use them", true], ["Use no project", false]]);
  assert.deepEqual(await spills(card), []);
  await page.click(button(card, { value: "without" }));
  await answered(card, "Use no project");
  card = await open();
  for (const x of several.choices.slice(0, 2)) await page.click(`${card} .q-pick-row[data-choice="${x.value}"]`);
  await page.click(`${card} .q-pick-f .primary`);
  await answered(card, `${several.choices[0].label} and ${several.choices[1].label}`);
});
