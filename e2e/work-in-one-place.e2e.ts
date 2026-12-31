// SPDX-License-Identifier: AGPL-3.0-only
// An agent's work in the chat, on a wide screen and a phone: its steps with a clock are always last, a new
// message goes above them, a question after them, a person's answer is their own message, a page that's ready
// has "Undo" while the work goes on, and work that ended is one line that keeps its place. Made-up words only.
// Run: npm run build && node --test e2e/work-in-one-place.e2e.ts
// WORK_PNGS=<folder> keeps a picture of each state, on both screens.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { startApp, Client, waitFor, type Harness } from "../test/helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PNGS = process.env.WORK_PNGS;
const STEPS = ["Map user flows", "Wireframe the layouts", "Wordsmith labels", "Create mock data", "Design pages"];
const LAYOUT = 1;
/** A small layout drawn by the browser: a header, a list of filters and three columns, or the filters on top. */
const drawing = (onTop: boolean) =>
  page.evaluate((top) => {
    const c = Object.assign(document.createElement("canvas"), { width: 900, height: 520 });
    const g = c.getContext("2d")!;
    const box = (color: string, x: number, y: number, w: number, h: number) => ((g.fillStyle = color), g.fillRect(x, y, w, h));
    box("#ffffff", 0, 0, 900, 520);
    box("#e9ebf0", 0, 0, 900, 70);
    box("#dfe5ff", 20, 90, top ? 860 : 200, top ? 60 : 410);
    for (let i = 0; i < 3; i++) box("#cfd3dd", (top ? 20 : 240) + i * (top ? 293 : 220), top ? 170 : 90, top ? 274 : 200, top ? 330 : 410);
    return c.toDataURL("image/png").split(",")[1];
  }, onTop);
const picture = async (onTop = false) => ({ file: (await service("POST", `/api/service/tasks/${tasks[LAYOUT]}/files`, { name: onTop ? "layout-2.png" : "layout.png", data: await drawing(onTop) })).files[0].id, alt: "A sketch of the layout" });
/** Where the parts of a work bubble stand, at a screen's width: what sticks out, and the edges of names and times. */
const edges = (p: Page, id: string) =>
  p.$eval(`[data-mid="${id}"] .bub`, (b) => {
    const r = (e: Element) => e.getBoundingClientRect();
    const set = (sel: string, side: "left" | "right") => new Set([...b.querySelectorAll(sel)].map((e) => Math.round(r(e)[side]))).size;
    const stop = b.querySelector("[data-stop-work]");
    const line = b.querySelector(".voice-line")!;
    return {
      width: Math.round(r(b).width),
      out: [...b.querySelectorAll("*")].filter((e) => r(e).right > r(b).right + 1).length,
      names: set(".voice-helpers > li:not(.voice-under) > .voice-name", "left"),
      signs: set(".voice-helpers > li:not(.voice-under) > .step-sign", "left"),
      times: set(".voice-helpers .work-clock", "right"),
      stopInFirstRow: !stop || (r(stop).top - r(b).top < 14 && r(stop).left >= r(line).right - 1),
    };
  });
const MIN = 60_000;
let h: Harness, browser: Browser, page: Page, phone: Page, owner: Client, chat = "", designer = "", me = "", sid = "";
let tasks: string[] = [];
let work = "";
let service: (method: string, path: string, body: unknown) => Promise<any>;
const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const inner = (sel: string, p = page) => p.$eval(sel, (e) => (e as HTMLElement).innerText).then(flat);
/** The thread's rows from top to bottom, each by its message's id. */
const order = (p = page) => p.$$eval(".thread [data-msg-id], .thread [data-mid]", (l) => l.map((e) => (e as HTMLElement).dataset.msgId ?? (e as HTMLElement).dataset.mid!));
const last = async () => (await order()).at(-1);
const strip = () => inner(".now");
const say = (body: string) => h.app.svc.insertMessage({ chatId: chat, authorType: "user", authorId: me, kind: "text", body, meta: {} }).id as string;
const rows = (at: number, over: object = {}) => STEPS.map((name, i) => ({ id: `step-${i + 1}`, name, line: "", state: i < at ? "done" : i === at ? "running" : "waiting", taskId: tasks[i], ...(i === at ? over : {}) }));
/** The step at this place works; the ones before it are done. `ms`: how long it has, so far. */
async function step(at: number, line: string, ms = 0) {
  if (at) await service("PATCH", `/api/service/tasks/${tasks[at - 1]}`, { status: "done" });
  await service("PATCH", `/api/service/tasks/${tasks[at]}`, { status: "working" });
  await patch({ line, helpers: rows(at), waiting: false });
  if (ms) await older(at, ms);
}
const patch = (body: object) => service("PATCH", `/api/service/status/${work}`, body);
/** As if the step had run this much longer. */
async function older(at: number, ms: number) {
  h.app.db.prepare("UPDATE work_clock SET since = since - ? WHERE task_id = ?").run(ms, tasks[at]);
  h.app.db.prepare("UPDATE messages SET meta = json_set(meta, '$.clock.since', json_extract(meta, '$.clock.since') - ?) WHERE id = ? AND json_extract(meta, '$.clock.since') IS NOT NULL").run(ms, work);
  h.app.svc.updateTask(tasks[at], { status: "working", progress: "" });
  await patch({ helpers: rows(at) });
}
async function shot(name: string) {
  if (!PNGS) return;
  mkdirSync(PNGS, { recursive: true });
  await new Promise((r) => setTimeout(r, 500));
  for (const [screen, p] of [["wide", page], ["phone", phone]] as const) {
    await p.bringToFront();
    await p.reload({ waitUntil: "networkidle0" });
    await p.waitForSelector(".thread [data-msg-id]", { timeout: 15_000 });
    await p.evaluate(() => document.querySelectorAll(".thread, .thread *").forEach((e) => (e.scrollTop = e.scrollHeight)));
    await new Promise((r) => setTimeout(r, 300));
    await p.screenshot({ path: join(PNGS, `${name}-${screen}.png`) as `${string}.png` });
  }
  await page.bringToFront();
}

before(async () => {
  h = await startApp();
  owner = new Client(h.url);
  assert.equal((await owner.post("/api/setup", { email: "person-a@example.com", name: "Person A", password: "example-password-1", workspace: "Acme" })).status, 200);
  me = (await owner.get("/api/me")).json.user.id;
  designer = (await owner.post("/api/agents", { name: "Designer", handle: "designer", engine: "mock", sandbox: "local", roleTitle: "Designs pages" })).json.agent.id;
  chat = (await owner.post("/api/chats", { name: "acme garden shop", agents: [designer] })).json.chat.id;
  serviceCommand(h.app.db, "service-create", ["example-service"]);
  serviceCommand(h.app.db, "service-drive", ["example-service", "designer"]);
  const token = serviceCommand(h.app.db, "service-token", ["example-service"]).stdout ?? "";
  sid = (h.app.db.prepare("SELECT service_id FROM service_agents WHERE agent_id = ?").get(designer) as any).service_id;
  service = async (method, path, body) => {
    const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    const json = (await r.json()) as any;
    assert.ok(r.ok, `${method} ${path}: ${JSON.stringify(json)}`);
    return json;
  };
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--window-size=1440,960"] });
  page = await browser.newPage();
  page.on("pageerror", (e) => console.error("PAGE ERROR", (e as Error).message));
  await page.setViewport({ width: 1280, height: 860 });
  await page.goto(h.url, { waitUntil: "networkidle0" });
  await page.evaluate(() => fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "person-a@example.com", password: "example-password-1" }) }));
  await page.goto(`${h.url}/chats/${chat}`, { waitUntil: "networkidle0" });
  phone = await browser.newPage();
  await phone.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await phone.goto(`${h.url}/chats/${chat}`, { waitUntil: "networkidle0" });
  await page.bringToFront();
});
after(async () => {
  await browser?.close();
  await h?.close();
});

test("work runs: its steps with a clock that counts, last in the chat, and the line at the top says the same", async () => {
  say("Please design two pages for our garden shop: the plants, and one plant.");
  const plan = await service("POST", `/api/service/chats/${chat}/plans`, { agent: "designer", title: "Garden shop", steps: STEPS });
  tasks = plan.tasks.map((t: any) => t.id);
  work = (await service("POST", `/api/service/chats/${chat}/status`, { agent: "designer", line: "I'm designing the garden shop.", helpers: rows(0), planId: plan.plan.id, wholeStop: true })).messageId;
  await step(0, "I'm designing the garden shop.", 7_000);
  const clock = `[data-mid="${work}"] .voice-helpers [data-work-clock="runs"]`;
  await page.waitForSelector(clock, { timeout: 10_000 });
  assert.equal((await page.$$(clock)).length, 1, "one step's clock runs");
  assert.match(await inner(`[data-mid="${work}"] .voice-one .work-clock`), /^\d+s$/, "and the whole time at the top");
  const at = await inner(clock);
  assert.match(at, /^\d+s$/);
  await waitFor(async () => (await inner(clock)) !== at, "it counts", 5_000, 100);
  assert.match(await strip(), /Designer Map user flows \d+s/);
  assert.deepEqual(await page.$$eval(`[data-mid="${work}"] .voice-helpers .step-sign`, (l) => l.map((e) => e.getAttribute("aria-label"))), ["working", "next", "next", "next", "next"]);
  assert.equal((await page.$$(`[data-mid="${work}"] [data-stop-work]`)).length, 1, "one Stop");
  await shot("1-work-with-the-clock");
});

test("a new message goes above the work", async () => {
  await older(0, 72_000);
  const id = say("The plants need a filter for shade and sun.");
  await waitFor(async () => (await order()).includes(id) && (await last()) === work, "the work is last", 10_000, 100);
  await shot("2-a-new-message-goes-above");
});

let layoutQ = "";
test("a question is last, in its agent's color, and the clock stands while it waits", async () => {
  await step(LAYOUT, "I'm drawing the layout.", 3 * MIN);
  // the same at every width, with a short and a long text, and as the time grows past 10 minutes and an hour
  for (const width of [320, 390, 768, 1280]) {
    await phone.bringToFront();
    await phone.setViewport({ width, height: 844, deviceScaleFactor: 2, isMobile: width < 700, hasTouch: true });
    await phone.reload({ waitUntil: "networkidle0" });
    await phone.waitForSelector(`[data-mid="${work}"] [data-stop-work]`, { timeout: 15_000 });
    const wide = new Set<number>();
    for (const line of ["Drawing.", "I'm drawing the layout for both pages, with the filters where people look for them first."]) {
      await patch({ line });
      await waitFor(async () => (await inner(`[data-mid="${work}"] .voice-line`, phone)).startsWith(line.slice(0, 7)), line, 10_000, 100);
      for (const clock of ["9m 59s", "59m 59s", "1h 31m 50s"]) {
        await phone.$eval(`[data-mid="${work}"] .voice-helpers .work-clock.runs`, (e, t) => (e.textContent = t), clock);
        const { width: w, ...rest } = await edges(phone, work);
        wide.add(w);
        assert.deepEqual(rest, { out: 0, names: 1, signs: 1, times: 1, stopInFirstRow: true }, `${width} px, ${line}, ${clock}`);
      }
    }
    assert.equal(wide.size, 1, `${width} px: the bubble keeps its width`);
    const pill = await phone.$eval(".now-pill", (e) => [Math.round(e.getBoundingClientRect().right), innerWidth, (e as HTMLElement).innerText.replace(/\s+/g, " ")] as const);
    assert.ok(pill[0] <= pill[1], `${width} px: the line at the top fits`);
    if (width < 700) assert.match(pill[2], /^Designer Wireframe the layouts \d+m \d+s$/);
  }
  await phone.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.bringToFront();
  await patch({ line: "I'm drawing the layout." });
  const title = "Is this layout right for both pages?";
  layoutQ = (await service("POST", `/api/service/tasks/${tasks[LAYOUT]}/comments`, { title, body: "The filters are on the left, and the plants in three columns.", choices: [{ value: "approve", label: "Go ahead" }, { value: "change", label: "Ask for a change", note: true }], ownAnswer: true, stays: true, picture: await picture() })).comment.id;
  await waitFor(async () => (await page.$("[data-stop-work]")) === null, "Stop goes with the question, before the agent says that it waits", 10_000, 50);
  const asks = (await service("POST", `/api/service/chats/${chat}/agent-messages`, { agent: "designer", text: title, question: { taskId: tasks[LAYOUT], commentId: layoutQ } })).messageId;
  await patch({ line: "The layout is ready for you.", waiting: true });
  await page.waitForSelector(`[data-open-question="${layoutQ}"] button`, { timeout: 10_000 });
  await waitFor(async () => (await order()).slice(-2).join() === [work, asks].join(), "the question is after the work", 10_000, 100);
  assert.equal(count(await inner(".thread"), title), 1, "the question once");
  assert.equal((await page.$$('[data-work-clock="runs"]')).length, 0, "no clock runs");
  const [card, bubble] = await page.evaluate(() => [".cq .bt-answer", ".voice-status .bub"].map((s) => getComputedStyle(document.querySelector(s)!).backgroundColor));
  assert.equal(card, bubble, "the card has the color of its agent's bubbles");
  assert.match(await strip(), /Designer (?!ready)/);
  assert.equal(await page.$("[data-stop-work]"), null, "nothing runs, so nothing to stop");
  assert.equal(await page.$eval(`[data-mid="${work}"] [data-stop-menu] button`, (e) => e.getAttribute("aria-haspopup")), "menu");
  assert.equal((await page.$$(".thread .name")).length, 1, "the agent's name once over its two bubbles");
  assert.equal((await page.$$(".thread .m:not(.me) > .av")).length, 1, "and its picture");
  // the layout is on the card, and a click makes it big; Escape closes it
  const pic = `[data-open-question="${layoutQ}"] [data-question-picture]`;
  assert.ok(await page.$eval(`${pic} img`, (e) => (e as HTMLImageElement).naturalWidth > 0));
  await page.click(`${pic} a`);
  await page.waitForSelector(".lightbox img", { timeout: 10_000 });
  await page.keyboard.press("Escape");
  await waitFor(async () => (await page.$(".lightbox")) === null, "closed", 5_000, 50);
  await shot("3-a-question");
});
const count = (text: string, what: string) => text.split(what).length - 1;

test("a change in the person's own words: the question stays whole above them, the work runs below, and the new card is last", async () => {
  const card = () => `[data-open-question="${layoutQ}"]`;
  const holder = await page.$eval(card(), (e) => (e.closest("[data-msg-id]") as HTMLElement).dataset.msgId);
  await page.click(`${card()} [data-write="change"]`);
  await page.type(".composer textarea", "Please put the filters above the plants.");
  await page.click('.composer [aria-label="Send"]');
  const old = `[data-asked="${layoutQ}"]`;
  await page.waitForSelector(old, { timeout: 10_000 });
  await patch({ line: "Changing the layout", waiting: false });
  await waitFor(async () => (await last()) === work && /Changing the layout/.test(await inner(`[data-mid="${work}"]`)), "the work is last", 10_000, 100);
  assert.match(await inner(old), /three columns/, "whole");
  assert.ok(await page.$(`${old} [data-question-picture]`), "with its picture");
  assert.equal((await page.$$(`${old} :is(button, textarea, input)`)).length, 0, "nothing to press");
  assert.equal(await page.$(card()), null);
  assert.match(await inner(`.m.me [data-answers="${layoutQ}"]`), /Please put the filters above the plants\./);
  assert.equal(count(await inner(".thread"), "Please put the filters above the plants."), 1, "their words once");
  assert.equal((await page.$$('.voice-helpers [data-work-clock="runs"]')).length, 1);
  assert.equal((await page.$$(".thread [data-stop-work]")).length, 1);
  await shot("4-a-change-the-card-stays");
  const title = "Is this layout right for both pages?";
  layoutQ = (await service("POST", `/api/service/tasks/${tasks[LAYOUT]}/comments`, { title, body: "The filters are above the plants now, and the plants in four columns.", choices: [{ value: "approve", label: "Go ahead" }, { value: "change", label: "Ask for a change", note: true }], ownAnswer: true, stays: true, replaces: layoutQ, picture: await picture(true) })).comment.id;
  await patch({ line: "The layout is ready for you.", waiting: true });
  await page.waitForSelector(`${card()} button:not(:disabled)`, { timeout: 10_000 });
  const now = await page.$eval(card(), (e) => (e.closest("[data-msg-id]") as HTMLElement).dataset.msgId);
  assert.notEqual(now, holder, "a card of its own");
  assert.ok(await page.$(old), "the old one still stands");
  assert.match(await inner(card()), /four columns/);
  assert.equal(await last(), now);
});

test("the answer is the person's own message, on the right, and the work goes on at the end", async () => {
  await page.click(`[data-open-question="${layoutQ}"] button[data-choice="approve"]`);
  await page.waitForSelector(`.m.me [data-answers="${layoutQ}"]`, { timeout: 10_000 });
  assert.equal(await inner(`.m.me [data-answers="${layoutQ}"]`), "Go ahead");
  await waitFor(async () => (await last()) === work, "the work is last again", 10_000, 100);
  assert.match(await inner(`[data-mid="${work}"]`), /Going on after the answer/, "nothing says any more that it waits");
  assert.doesNotMatch(await inner(".thread"), /chosen by/);
  await page.waitForSelector(`[data-mid="${work}"] [data-stop-work]`, { timeout: 5_000 });
  await step(2, "I'm writing the words for both pages.", 20_000);
  await waitFor(async () => /Wordsmith labels/.test(await strip()), "the line at the top", 10_000, 100);
  await shot("5-a-persons-answer");
});

test("a page that's ready has its link and Undo while the work goes on; the press, what comes of it, and a reload", async () => {
  await step(3, "I'm making up the plants.", 11_000);
  await step(4, "I'm designing the second page.", 65_000);
  const text = "The first page is ready: [Plants](https://example.com/acme/plants). I'm going on with the next one.";
  const ready = (await service("POST", `/api/service/chats/${chat}/agent-messages`, { agent: "designer", text, buttons: [{ value: "undo", label: "Undo" }] })).messageId;
  const at = `[data-msg-id="${ready}"]`;
  await page.waitForSelector(`${at} button[data-press="undo"]`, { timeout: 10_000 });
  assert.equal(await last(), work);
  await shot("6-a-page-is-ready");
  await page.click(`${at} button[data-press="undo"]`);
  await page.waitForSelector(`.m.me [data-answers="${ready}"]`, { timeout: 10_000 });
  await waitFor(async () => (await page.$(`${at} button[data-press]`)) === null, "one press", 10_000, 100);
  // the service hears of it, does it, and takes the button away
  await service("POST", `/api/service/chats/${chat}/agent-messages`, { agent: "designer", text: "The first page is back as it was before." });
  await service("PATCH", `/api/service/messages/${ready}/buttons`, { buttons: [] });
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector(`.m.me [data-answers="${ready}"]`, { timeout: 10_000 });
  assert.equal(await inner(`.m.me [data-answers="${ready}"]`), "Undo");
  assert.equal(await page.$(`${at} button[data-press]`), null);
  assert.equal(await last(), work, "the work is still last");
});

test("a very long step goes on counting, the same on the Board; who has scrolled up isn't moved", async () => {
  await older(4, 19 * MIN + 5_000);
  await waitFor(async () => /2\dm \d+s/.test(await inner(`[data-mid="${work}"] [data-work-clock="runs"]`)), "20 minutes", 10_000, 100);
  await shot("7-a-very-long-step");
  for (let i = 0; i < 12; i++) say(`A note for later, number ${i + 1}.`);
  await waitFor(async () => (await order()).length > 15, "the notes", 10_000, 100);
  const box = ".thread";
  await page.$eval(box, (e) => (e.scrollTop = 0));
  await new Promise((r) => setTimeout(r, 300));
  const id = say("One more, while somebody reads further up.");
  await waitFor(async () => (await order()).includes(id), "it's there", 10_000, 100);
  await patch({ line: "I'm checking the second page." });
  await new Promise((r) => setTimeout(r, 1200));
  assert.ok((await page.$eval(box, (e) => e.scrollTop)) < 5, "nothing jumps");
  await page.goto(`${h.url}/board?chat=${chat}`, { waitUntil: "networkidle0" });
  assert.match(await inner(`[data-task="${tasks[4]}"] [data-work-clock]`), /^2\dm \d+s$/);
  await page.goto(`${h.url}/chats/${chat}`, { waitUntil: "networkidle0" });
});

test("done: one line with the whole time, which keeps its place; a click opens the steps, and they stay open", async () => {
  await service("PATCH", `/api/service/tasks/${tasks[4]}`, { status: "done" });
  await patch({ line: "Both pages are designed.", helpers: STEPS.map((name, i) => ({ id: `step-${i + 1}`, name, line: "", state: "done", taskId: tasks[i] })), done: true });
  const at = `[data-mid="${work}"]`;
  await page.waitForSelector(`${at}[data-work="ended"] [data-steps]`, { timeout: 10_000 });
  assert.equal(await page.$(`${at} [data-stop-menu]`), null);
  assert.match(await inner(`${at} .bub`), /^Both pages are designed\. (\d+h )?\d+m \d+s$/);
  assert.equal(await page.$(`${at} [data-stop-work]`), null);
  assert.equal(await last(), work);
  await waitFor(async () => (await owner.get("/api/chats")).json.chats.find((c: any) => c.id === chat).unread === 0, "somebody looks at it, so it's read", 10_000, 100);
  await shot("8-work-is-done");
  await page.click(`${at} [data-steps]`);
  assert.equal((await page.$$(`${at} .voice-helpers li`)).length, 5);
  const id = say("Thank you, that looks good.");
  await waitFor(async () => (await last()) === id, "below it", 10_000, 100);
  assert.equal((await page.$$(`${at} .voice-helpers li`)).length, 5, "still open");
  assert.match(await strip(), /Designer ready/);
  await page.reload({ waitUntil: "networkidle0" });
  assert.deepEqual((await order()).slice(-2), [work, id]);
});

test("one Stop for the whole work: it says so at once, and the clock ends", async () => {
  const [t] = (await service("POST", `/api/service/chats/${chat}/plans`, { agent: "designer", title: "Opening hours", steps: ["Design pages"] })).tasks;
  tasks = [t.id];
  await service("PATCH", `/api/service/tasks/${t.id}`, { status: "working" });
  const helpers = (state: string) => [{ id: "pages", name: "Design pages", line: "", state, taskId: t.id }];
  work = (await service("POST", `/api/service/chats/${chat}/status`, { agent: "designer", line: "I'm designing the page with the opening hours.", helpers: helpers("running"), wholeStop: true })).messageId;
  const at = `[data-mid="${work}"]`;
  await page.waitForSelector(`${at} [data-stop-work]`, { timeout: 10_000 });
  await page.click(`${at} [data-stop-work]`);
  await waitFor(async () => /Stopping/.test(await inner(at)), "it says so", 10_000, 100);
  await service("PATCH", `/api/service/tasks/${t.id}`, { status: "cancelled" });
  await patch({ line: "Stopped, because Person A asked for it. Nothing was changed.", helpers: helpers("stopped"), done: true });
  await page.waitForSelector(`${at}[data-work="ended"]`, { timeout: 10_000 });
  assert.equal((await page.$$('[data-work-clock="runs"]')).length, 0);
  await shot("9-a-stop");
});

test("while it waits, the menu ends the whole work, and asks once before", async () => {
  const [t] = (await service("POST", `/api/service/chats/${chat}/plans`, { agent: "designer", title: "Price list", steps: ["Design pages"] })).tasks;
  await service("PATCH", `/api/service/tasks/${t.id}`, { status: "working" });
  const helpers = [{ id: "pages", name: "Design pages", line: "", state: "running", taskId: t.id }];
  work = (await service("POST", `/api/service/chats/${chat}/status`, { agent: "designer", line: "The page is ready for you.", helpers, wholeStop: true, waiting: true })).messageId;
  const more = `[data-mid="${work}"] [data-stop-menu] [aria-haspopup="menu"]`;
  await page.waitForSelector(more, { timeout: 10_000 });
  const pick = async () => {
    await page.click(more);
    await page.click(`[data-mid="${work}"] [role="menuitem"]`);
    await page.waitForSelector("[data-end-work]", { timeout: 5_000 });
  };
  await pick();
  await page.keyboard.press("Escape");
  await waitFor(async () => (await page.$("[data-end-work]")) === null, "kept", 5_000, 50);
  assert.equal(h.app.svc.message(work)!.meta.stop, undefined);
  await pick();
  await page.click("[data-end-work]");
  await waitFor(async () => /Stopping/.test(await inner(`[data-mid="${work}"]`)), "it says so", 10_000, 50);
  assert.ok(h.app.svc.message(work)!.meta.stop);
  await service("PATCH", `/api/service/tasks/${t.id}`, { status: "cancelled" });
  await patch({ line: "Ended, because Person A asked for it.", helpers: [{ ...helpers[0], state: "stopped" }], done: true });
  await page.waitForSelector(`[data-mid="${work}"][data-work="ended"]`, { timeout: 10_000 });
});

test("an agent that's really gone: its clock stops at the last sign, and the chat says so", async () => {
  const [t] = (await service("POST", `/api/service/chats/${chat}/plans`, { agent: "designer", title: "Contact page", steps: ["Design pages"] })).tasks;
  await service("PATCH", `/api/service/tasks/${t.id}`, { status: "working" });
  work = (await service("POST", `/api/service/chats/${chat}/status`, { agent: "designer", line: "I'm designing the contact page.", helpers: [{ id: "pages", name: "Design pages", line: "", state: "running", taskId: t.id }], wholeStop: true })).messageId;
  const now = Date.now();
  h.app.driven.clocks.alive(sid, [t.id, work], now);
  h.app.driven.clocks.look(now + 61_000);
  const at = `[data-mid="${work}"]`;
  await page.waitForSelector(`${at}[data-work="silent"] [data-work-silent]`, { timeout: 10_000 });
  assert.match(await strip(), /Designer No sign of life since/);
  assert.equal((await page.$$('[data-work-clock="runs"]')).length, 0);
  await shot("10-an-agent-thats-gone");
});

test("on a phone nothing runs past the screen", async () => {
  await phone.bringToFront();
  await phone.reload({ waitUntil: "networkidle0" });
  await phone.waitForSelector(`[data-mid="${work}"]`, { timeout: 15_000 });
  const wide = await phone.$$eval(".thread .bub, .thread .bub *, .now", (l) => l.filter((e) => e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.outerHTML.slice(0, 100)));
  assert.deepEqual(wide, []);
  const small = await phone.$$eval("[data-steps], [data-stop-work]", (l) => l.filter((e) => e.getBoundingClientRect().height < 43.9).map((e) => e.outerHTML.slice(0, 100)));
  assert.deepEqual(small, []);
});
