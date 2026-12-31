// SPDX-License-Identifier: AGPL-3.0-only
// A question on a task in its window over the Board (web/src/ui/questioncard.tsx; the server:
// server/src/taskcomments.ts): the card shows a mark while one waits; the window shows the question card,
// its options in a table with a real button each, named by the option, and never the question among the
// comments; a click (or Enter) answers at once and the task leaves Needs you, the window saying who
// answered and that the agent is on it, and the record under the details keeping what was asked and
// answered; the question's title said once, in the window's title; a note choice opens the note box
// first; the Recommended badge's reason is a tooltip reached
// by keyboard; an answer in the person's own words; someone else's question and answer arrive live; an
// answer that lost the race shows the server's reason and the list reloads; and on a phone the buttons
// stay 44px tall. Generic names and data only.
// Run: npm run build && node --test e2e/task-questions.e2e.ts
// TASK_QUESTIONS_SHOTS=<dir> also saves the screenshots for docs/screenshots.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { startApp, Client, waitFor, type Harness } from "../test/helpers.ts";
import { addComment } from "../server/src/taskcomments.ts";
import { attachTaskImage } from "../server/src/taskimages.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SHOTS = process.env.TASK_QUESTIONS_SHOTS ?? "";
let h: Harness, browser: Browser, page: Page, owner: Client;
const ids: Record<string, string> = {};

const DIALOG = '.overlay [role="dialog"][aria-modal="true"]';
const text = (p: Page) => p.evaluate(() => document.body.innerText);
const waitText = (p: Page, re: RegExp, what: string, ms = 20_000) => waitFor(async () => re.test(await text(p)), what, ms, 150);
const isOpen = () => page.evaluate((sel) => !!document.querySelector(sel), DIALOG);
const waitOpen = (what: string) => waitFor(isOpen, what, 10_000, 100);
const waitClosed = (what: string) => waitFor(async () => !(await isOpen()), what, 10_000, 100);
const mark = (id: string) => page.evaluate((id) => document.querySelector(`[data-task="${id}"] .tq-mark`)?.textContent ?? "", id);
const Q = (qid: string) => `${DIALOG} [data-open-question="${qid}"]`;
const buttons = (qid: string) => page.$$eval(`${Q(qid)} button[data-choice]`, (l) => l.map((b) => ({ text: (b as HTMLElement).innerText.trim(), disabled: (b as HTMLButtonElement).disabled })));
const record = (qid: string) => page.$eval(`${DIALOG} [data-record="${qid}"]`, (e) => (e as HTMLElement).innerText.replace(/\s+/g, " ").trim()).catch(() => "");
const shot = async (name: string) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `task-questions-${name}.png`) as `${string}.png` });
};
const ask = (tid: string, body: string, choices: { value: string; label: string; note?: boolean; description?: string; recommended?: boolean; reason?: string; ends?: boolean }[], at = Date.now(), card: { title?: string; ownAnswer?: boolean; details?: string; series?: { id: string; at: number; of: number }; picture?: unknown; pick?: unknown } = {}) =>
  addComment(h.app, tid, { type: "agent", id: ids.designer }, body, at, choices, undefined, card).id;
const NEXT = [
  { value: "write-again", label: "Write it again" },
  { value: "leave-out", label: "Leave it out" },
  { value: "stop-set", label: "Stop the set" },
];

before(async () => {
  h = await startApp();
  owner = new Client(h.url);
  assert.equal((await owner.post("/api/setup", { email: "person-a@example.com", name: "Person A", password: "example-password-1", workspace: "Acme" })).status, 200);
  const me = (await owner.get("/api/me")).json.user.id;
  const b = (await owner.post("/api/users", { email: "person-b@example.com", name: "Person B", password: "example-password-1", role: "member" })).json.user.id;
  const c = (await owner.post("/api/users", { email: "person-c@example.com", name: "Person C", password: "example-password-1", role: "member" })).json.user.id;
  const designer = (await owner.post("/api/agents", { name: "Designer", handle: "designer", engine: "mock", sandbox: "local", roleTitle: "Agent", style: "twin", colour: "mint" })).json.agent.id as string;
  const launch = (await owner.post("/api/chats", { name: "acme launch", users: [b, c], agents: [designer] })).json.chat.id;
  const svc = h.app.svc;
  Object.assign(ids, { me, b, c, designer });
  ids.draft = svc.createTask({ chatId: launch, title: "Draft the landing page", assigneeType: "agent", assigneeId: designer, createdBy: me }).id;
  svc.updateTask(ids.draft, { status: "needs_you" });
  ids.venue = svc.createTask({ chatId: launch, title: "Book the venue", assigneeType: "user", assigneeId: b, createdBy: b }).id;
  const at = Date.now();
  addComment(h.app, ids.draft, { type: "agent", id: designer }, "The first two sections are done. The third one, **pricing**, failed its check twice.", at - 9 * 60_000);
  ids.q1 = ask(ids.draft, "What should I do with the pricing section?", NEXT, at - 8 * 60_000);

  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--window-size=1440,960"] });
  page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 960 });
  page.on("pageerror", (e) => console.error("PAGE ERROR", e.message));
  await page.goto(h.url, { waitUntil: "networkidle0" });
  await page.waitForSelector("#em");
  await page.type("#em", "person-b@example.com");
  await page.type("#pw", "example-password-1");
  await page.click("button.btn.primary.lg");
  await waitText(page, /Chats/, "signed in");
});
after(async () => {
  await browser?.close();
  await h?.close();
});

test("the card shows a mark, and the window the question card: one real button per choice, never among the comments", async () => {
  await page.click('a[aria-label="Board"]');
  await page.waitForSelector(`[data-task="${ids.draft}"]`);
  assert.equal(await mark(ids.draft), "Needs your answer", "the card's label: its question has no approve choice");
  assert.equal(await page.$eval(`[data-task="${ids.draft}"] .tq-mark`, (e) => e.getAttribute("title")), "A question waits for an answer");
  assert.equal(await mark(ids.venue), "", "no mark with no question");
  await page.click(`[data-task="${ids.draft}"] .board-card-t b`);
  await waitOpen("the task opens");
  await page.waitForSelector(Q(ids.q1));
  assert.equal(await page.$eval(DIALOG, (d) => document.getElementById(d.getAttribute("aria-labelledby") ?? "")?.textContent ?? ""), "What should I do with the pricing section?", "the question heads its window");
  assert.equal(await page.$$(`${Q(ids.q1)} .q-body, ${Q(ids.q1)} .q-title`).then((l) => l.length), 0, "and isn't said again under it");
  assert.deepEqual(await buttons(ids.q1), [
    { text: "Write it again", disabled: false },
    { text: "Leave it out", disabled: false },
    { text: "Stop the set", disabled: false },
  ]);
  assert.ok(!(await page.content()).includes("—"), "no em dashes in the UI");
  const all = await page.$eval(DIALOG, (e) => (e as HTMLElement).innerText);
  assert.doesNotMatch(all, /runs this task|Pick one to answer|can't be changed|doesn't notify the agent|For: /, "none of the old lines");
  assert.equal(await page.$$(`${DIALOG} [data-comment="${ids.q1}"]`).then((l) => l.length), 0, "the question isn't a comment");
  assert.equal(await page.$$(`${DIALOG} .bt-answer textarea`).then((l) => l.length), 0, "no free-text Answer box");
  assert.equal(await page.$$(`${DIALOG} select[aria-label="Status"]`).then((l) => l.length), 0, "no status menu on an agent's task");
  assert.equal(await page.$$(`.overlay [data-cancel-task]`).then((l) => l.length), 0, "no Cancel task on a question");
  // the work behind it, one click away
  await page.click(".overlay [data-show-task]");
  await page.waitForSelector(".overlay [data-cancel-task]", { timeout: 5_000 });
  assert.equal(await page.$$(`${DIALOG} .tc-item`).then((l) => l.length), 1, "the agent's comment, and no question among them");
  assert.equal(await record(ids.q1), "What should I do with the pricing section? Waiting for an answer.", "the record under the details");
  await page.keyboard.press("Escape");
  await waitClosed("closed");
  await page.click(`[data-task="${ids.draft}"] .board-card-t b`);
  await page.waitForSelector(Q(ids.q1), { timeout: 10_000 });
});

test("the keyboard answers: Tab to a choice and Enter; the task moves on, the record keeps the answer, the card's mark goes", async () => {
  await page.focus(`${Q(ids.q1)} button[data-choice="write-again"]`);
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement)?.dataset.choice), "leave-out", "Tab moves to the next choice");
  await page.keyboard.press("Enter");
  await waitFor(async () => /Leave it out\. Person B chose this/.test(await record(ids.q1)), "answered", 10_000, 100);
  assert.match(await record(ids.q1), /^What should I do with the pricing section\? Leave it out\. Person B chose this, today at \d{1,2}:\d\d(\s[AP]M)?\.$/);
  const row = h.app.db.prepare("SELECT author_type, author_id, body, answer_to, choice FROM task_comments WHERE answer_to = ?").get(ids.q1) as any;
  assert.deepEqual({ ...row }, { author_type: "user", author_id: ids.b, body: "Leave it out", answer_to: ids.q1, choice: "leave-out" }, "stored once, as Person B's");
  assert.equal(h.app.svc.task(ids.draft).status, "working", "nothing else waits: the task leaves Needs you at once");
  await waitFor(async () => (await mark(ids.draft)) === "", "the card's mark goes, behind the window", 10_000, 100);
  assert.equal((await page.$eval(DIALOG, (e) => (e as HTMLElement).innerText)).split("What should I do with the pricing section?").length - 1, 1, "the question and its answer stand in the window once");
  assert.equal(await page.$$(Q(ids.q1)).then((l) => l.length), 0, "the question card is gone");
  assert.equal(await page.$$(`${DIALOG} .tc-item`).then((l) => l.length), 1, "and the answer isn't a comment");
  assert.equal(await page.$$(`[data-task="${ids.draft}"] .board-answered`).then((l) => l.length), 1, "the card says it too");
});

test("a choice that waits for words: the card's one text field sends both, and the task moves on at once", async () => {
  h.app.svc.updateTask(ids.draft, { status: "needs_you" });
  ids.qn = ask(ids.draft, "Approve the hero section?", [
    { value: "approve", label: "Approve" },
    { value: "change", label: "Ask for a change", note: true },
  ]);
  await page.waitForSelector(Q(ids.qn), { timeout: 10_000 });
  assert.deepEqual((await buttons(ids.qn)).map((b) => b.text), ["Approve"], "the change has its field, no button");
  await page.type(`${Q(ids.qn)} form[data-option="change"] textarea`, "Make the headline shorter.");
  await page.click(`${Q(ids.qn)} form[data-option="change"] button`);
  await waitFor(async () => h.app.svc.task(ids.draft).status === "working", "moved on", 10_000, 100);
  const said = h.app.db.prepare("SELECT body, choice FROM task_comments WHERE task_id = ? AND author_type = 'user' ORDER BY rowid DESC LIMIT 2").all(ids.draft) as any[];
  assert.deepEqual(said.map((r) => ({ ...r })), [{ body: "Make the headline shorter.", choice: null }, { body: "Ask for a change", choice: "change" }], "the answer, then the words as a comment, as before");
  await page.waitForSelector(`${DIALOG} [data-record="${ids.qn}"]`, { timeout: 10_000 });
  assert.equal(await page.$$(`${DIALOG} .bt-answer textarea, ${DIALOG} [data-note-for]`).then((l) => l.length), 0, "no box left");
});

test("the card's title, descriptions, the Recommended badge's reason by keyboard, and an answer in the person's own words", async () => {
  h.app.svc.updateTask(ids.draft, { status: "needs_you" });
  ids.qo = ask(
    ids.draft,
    "Should the plan change when a shift is added at short notice?",
    [
      { value: "auto", label: "Adjust at once", description: "The plan changes as soon as the shift is added." },
      { value: "ask", label: "Ask first", description: "The person confirms each change.", recommended: true, reason: "People asked to stay in control." },
    ],
    Date.now(),
    { title: "Question about short-notice shifts", ownAnswer: true },
  );
  await page.waitForSelector(Q(ids.qo), { timeout: 10_000 });
  const heading = await page.$eval(DIALOG, (d) => document.getElementById(d.getAttribute("aria-labelledby") ?? "")?.textContent ?? "");
  assert.equal(heading, "Question about short-notice shifts", "the window's title is the question's");
  // said once, in the window's title: the box starts straight with the question
  assert.equal(await page.$$(`${Q(ids.qo)} .q-title`).then((l) => l.length), 0, "no second title in the box");
  assert.equal(await page.$eval(Q(ids.qo), (e) => (e.firstElementChild as HTMLElement).innerText.trim()), "Should the plan change when a shift is added at short notice?");
  assert.equal(await page.$eval(Q(ids.qo), (e) => e.getAttribute("aria-label")), "Question about short-notice shifts", "screen readers still hear the title");
  assert.deepEqual(await page.$$eval(`${Q(ids.qo)} .q-options td`, (l) => l.map((e) => (e as HTMLElement).innerText.trim()).slice(0, 2)), ["The plan changes as soon as the shift is added.", "The person confirms each change."]);
  // the badge: its reason hidden until focus, then described to screen readers
  const tip = `${Q(ids.qo)} [role="tooltip"]`;
  assert.equal(await page.$eval(tip, (e) => getComputedStyle(e).visibility), "hidden", "the reason isn't on screen");
  await page.focus(`${Q(ids.qo)} button[data-choice="ask"]`);
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement)?.innerText), "Recommended", "the badge is in the tab order");
  const described = await page.evaluate(() => document.getElementById(document.activeElement?.getAttribute("aria-describedby") ?? "")?.textContent);
  assert.equal(described, "People asked to stay in control.", "read out by screen readers");
  await waitFor(async () => (await page.$eval(tip, (e) => getComputedStyle(e).visibility)) === "visible", "shown on focus", 5_000, 50);
  await page.keyboard.press("Escape");
  assert.equal(await page.$eval(tip, (e) => e.classList.contains("q-tip-open")), false, "Escape closes the tip");
  assert.ok(await isOpen(), "and leaves the window open");
  // the person's own words
  await page.type(`${Q(ids.qo)} [data-option="own"] textarea`, "Only for shifts over four hours.");
  await page.click(`${Q(ids.qo)} [data-option="own"] button`);
  await waitFor(async () => /^Person B answered "[^"]+" in their own words: "Only for shifts over four hours\.", today at /.test(await record(ids.qo)), "the own answer in the record", 10_000, 100);
  const own = h.app.db.prepare("SELECT body, choice FROM task_comments WHERE answer_to = ?").get(ids.qo) as any;
  assert.deepEqual({ ...own }, { body: "Only for shifts over four hours.", choice: "own" });
  assert.equal(h.app.svc.task(ids.draft).status, "working", "the task moves on");
});

test("someone else's question and answer arrive live", async () => {
  ids.q2 = ask(ids.draft, "Should the headline stay short?", [
    { value: "short", label: "Keep it short" },
    { value: "long", label: "Use the long one" },
  ]);
  await page.waitForSelector(Q(ids.q2), { timeout: 10_000 });
  assert.deepEqual((await buttons(ids.q2)).map((b) => b.disabled), [false, false]);
  await waitFor(async () => (await mark(ids.draft)) === "Needs your answer", "the mark is back", 10_000, 100);
  await waitFor(async () => !(await page.$(".toast")), "no toast", 10_000, 200);
  await page.$eval(Q(ids.q2), (e) => e.scrollIntoView({ block: "center" }));
  await new Promise((r) => setTimeout(r, 200));
  await shot("desktop");
  assert.equal((await owner.post(`/api/tasks/${ids.draft}/comments/${ids.q2}/answer`, { choice: "short" })).status, 201);
  await waitFor(async () => /^Should the headline stay short\? Keep it short\. Person A chose this, today at /.test(await record(ids.q2)), "answered, live", 10_000, 100);
  assert.equal(await page.$$(Q(ids.q2)).then((l) => l.length), 0, "its card goes");
});

test("too late: the server's reason shows, and the list reloads", async () => {
  ids.q3 = ask(ids.draft, "Send it for review now?", [
    { value: "yes", label: "Yes" },
    { value: "no", label: "Not yet" },
  ]);
  await page.waitForSelector(Q(ids.q3), { timeout: 10_000 });
  // Person C answers with no event, as if it crossed with this click
  h.app.db.prepare("INSERT INTO task_comments(id, task_id, author_type, author_id, body, created_at, answer_to, choice) VALUES('tcm_race', ?, 'user', ?, 'Not yet', ?, ?, 'no')").run(ids.draft, ids.c, Date.now(), ids.q3);
  await page.click(`${Q(ids.q3)} button[data-choice="yes"]`);
  await waitFor(async () => /This question was answered already by Person C/.test((await page.$eval(".toast", (e) => (e as HTMLElement).innerText).catch(() => "")) as string), "the reason", 10_000, 100);
  await waitFor(async () => /^Not yet\. Person C chose this, today at /.test(await page.$eval(`${Q(ids.q3)} [data-answered-by]`, (e) => (e as HTMLElement).innerText).catch(() => "")), "reloaded", 10_000, 100);
  assert.equal((h.app.db.prepare("SELECT COUNT(*) AS n FROM task_comments WHERE answer_to = ?").get(ids.q3) as any).n, 1, "still one answer");
  await page.keyboard.press("Escape");
  await waitClosed("closed");
});

test("phone: the buttons stay at least 44px tall, and nothing runs past the screen", async () => {
  ids.q4 = ask(ids.venue, "The venue for 80 people has two dates. Which one?", [
    { value: "first-date", label: "Take the first date, the Friday afternoon" },
    { value: "second-date", label: "Take the second date" },
    { value: "ask-later", label: "Ask me again next week" },
  ]);
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.goto(`${h.url}/board?task=${ids.venue}`, { waitUntil: "networkidle0" });
  await waitOpen("open on a phone");
  await page.waitForSelector(Q(ids.q4), { timeout: 10_000 });
  await page.$eval(Q(ids.q4), (e) => e.scrollIntoView({ block: "start" }));
  await new Promise((r) => setTimeout(r, 200));
  const m = await page.$$eval(`${Q(ids.q4)} button[data-choice]`, (l) => l.map((b) => b.getBoundingClientRect()).map((r) => ({ h: r.height, top: r.top, right: r.right })));
  assert.ok(m.every((r) => r.h >= 44), `44px tall (${m.map((r) => r.h).join(", ")})`);
  assert.ok(new Set(m.map((r) => Math.round(r.top))).size === 3, "one per row");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways page scroll");
  const wide = await page.$$eval(`${DIALOG} *`, (l) => l.filter((e) => e.getBoundingClientRect().right > window.innerWidth + 0.5).length);
  assert.equal(wide, 0, "nothing inside runs past the screen");
  await shot("phone");
  await page.tap(`${Q(ids.q4)} button[data-choice="second-date"]`);
  await waitFor(async () => /Take the second date\. Person B chose this, today at /.test(await record(ids.q4)), "answered on a phone", 10_000, 100);
  await page.keyboard.press("Escape");
  await waitClosed("closed");
});

test("a question's details: folded away under the card, as plain text with its lines, opened by a click or the keyboard", async () => {
  await page.setViewport({ width: 1440, height: 960, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
  const details = "Check 4. Score 0.67. Rule: example-rule-loader.\nScreen 3 of 5 (order-review), question 1 of 2.\norder-review, src/screens/order-review.tsx line 12: <Loader />";
  ids.qd = ask(
    ids.venue,
    "Is this a real problem on the screen?\n\nOn the Order review screen.\n\nThe rule: A list shows that it's loading, such as a spinner while orders load.\n\nSomething the rule asks for seems to be missing from the screen.\n\n[See the screen](https://example.com/acme/?screen=order-review)",
    [
      { value: "affirm", label: "Yes, fix it", description: "It's a real problem on the screen, and it gets fixed." },
      { value: "refute", label: "No, it's fine", description: "It isn't a problem. Say why in a comment after you choose it.", note: true },
    ],
    Date.now(),
    { title: "Does the Order review screen show that it's loading?", ownAnswer: true, details },
  );
  await page.goto(`${h.url}/board?task=${ids.venue}`, { waitUntil: "networkidle0" });
  await waitOpen("open");
  await page.waitForSelector(Q(ids.qd), { timeout: 10_000 });
  const box = `${Q(ids.qd)} [data-question-details]`;
  assert.equal(await page.$eval(box, (e) => (e as HTMLDetailsElement).open), false, "folded away");
  assert.equal(await page.$eval(`${box} summary`, (e) => (e as HTMLElement).innerText.trim()), "Details");
  assert.doesNotMatch(await page.$eval(Q(ids.qd), (e) => (e as HTMLElement).innerText), /0\.67|example-rule/, "no score or id in sight while folded");
  await shot("details-folded");
  await page.click(`${box} summary`);
  assert.equal(await page.$eval(box, (e) => (e as HTMLDetailsElement).open), true, "a click opens it");
  assert.equal(await page.$eval(`${box} .q-details-text`, (e) => (e as HTMLElement).innerText), details, "plain text, its lines kept: never markdown or HTML");
  await shot("details-open");
  await page.focus(`${box} summary`);
  await page.keyboard.press("Enter");
  assert.equal(await page.$eval(box, (e) => (e as HTMLDetailsElement).open), false, "Enter folds it again");
  assert.equal(await page.$$(`${DIALOG} [data-open-question] [data-question-details]`).then((l) => l.length), 1, "only the question with details has them");
});

test("a series: one question at a time, its place, the picture with its spot marked, and the next in the same place", async () => {
  await page.setViewport({ width: 1440, height: 960, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
  h.app.svc.updateTask(ids.draft, { status: "needs_you" });
  // a picture of the page itself, on the task
  const png = Buffer.from(await page.screenshot({ type: "png" }));
  const file = attachTaskImage({ db: h.app.db, svc: h.app.svc, dataDir: h.app.cfg.dataDir }, { chatId: h.app.svc.task(ids.draft).chatId, taskId: ids.draft, agentId: ids.designer, name: "week.png", data: png.toString("base64") }).id;
  const quick = [
    { value: "fix", label: "Fix it" },
    { value: "fine", label: "It's fine" },
    { value: "not-sure", label: "Not sure" },
    { value: "rest", label: "Decide the rest for me", ends: true },
  ];
  const one = ask(ids.draft, "Dates show as 2030-01-05. Should they read Jan 5, 2030?", quick, Date.now(), { series: { id: "week", at: 1, of: 2 }, picture: { file, alt: "The week screen, the date marked", spot: { x: 0.25, y: 0.5, w: 0.2, h: 0.1 } } });
  await page.goto(`${h.url}/board?task=${ids.draft}`, { waitUntil: "networkidle0" });
  await waitOpen("open");
  await page.waitForSelector(Q(one), { timeout: 10_000 });
  assert.equal(await page.$eval(`${Q(one)} .q-step`, (e) => (e as HTMLElement).innerText), "1 of 2");
  assert.deepEqual((await buttons(one)).map((b) => b.text), ["Fix it", "It's fine", "Not sure", "Decide the rest for me"], "the buttons say the answers");
  await waitFor(async () => page.$eval(`${Q(one)} .q-pic img`, (e) => (e as HTMLImageElement).naturalWidth > 0), "the picture loads", 10_000, 100);
  const at = await page.$eval(`${Q(one)} .q-pic`, (e) => {
    const [i, s] = [e.querySelector("img")!.getBoundingClientRect(), e.querySelector(".q-spot")!.getBoundingClientRect()];
    return { x: (s.left - i.left) / i.width, y: (s.top - i.top) / i.height, right: (s.right - i.left) / i.width, bottom: (s.bottom - i.top) / i.height };
  });
  assert.ok(at.x > 0.22 && at.x <= 0.25 && at.y > 0.47 && at.y <= 0.5 && at.right >= 0.45 && at.right < 0.48 && at.bottom >= 0.6 && at.bottom < 0.63, `the mark is around the spot (${JSON.stringify(at)})`);
  await shot("series");
  await page.click(`${Q(one)} button[data-choice="fix"]`);
  await waitFor(async () => /Question 2 of 2 comes here next/.test(await page.$eval(Q(one), (e) => (e as HTMLElement).innerText).catch(() => "")), "the next is on its way", 10_000, 100);
  assert.equal(h.app.svc.task(ids.draft).status, "needs_you", "the box stays");
  const two = ask(ids.draft, "The warning badge is yellow. Is that right?", quick, Date.now(), { series: { id: "week", at: 2, of: 2 } });
  await page.waitForSelector(Q(two), { timeout: 10_000 });
  assert.equal(await page.$$(Q(one)).then((l) => l.length), 0, "in the first one's place");
  assert.equal(await page.$eval(`${Q(two)} .q-step`, (e) => (e as HTMLElement).innerText), "2 of 2");
  await page.click(`${Q(two)} button[data-choice="fine"]`);
  await waitFor(async () => h.app.svc.task(ids.draft).status === "working", "the last answer moves the task on", 10_000, 100);
  await page.keyboard.press("Escape");
  await waitClosed("closed");
});

test("a dropdown: picked by the keyboard, a choice that can't be picked says why, answered with two, then changed; the same in the chat, and on a phone", async () => {
  await page.setViewport({ width: 1440, height: 960, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
  const studies = [
    { value: "s1", label: "Example study one, 85% reviewed" },
    { value: "s2", label: "Example study two, 92% reviewed" },
    { value: "s3", label: "Example study three, 40% reviewed", unavailable: "It needs 80% reviewed first." },
    { value: "none", label: "None" },
  ];
  const q = ask(ids.draft, "Which studies should this use?", studies, Date.now(), { title: "Which studies should this use?", pick: { many: true, none: "none", again: true } });
  const chat = h.app.svc.task(ids.draft).chatId;
  h.app.svc.insertMessage({ chatId: chat, authorType: "agent", authorId: ids.designer, kind: "text", body: "A question for you.", meta: { question: { taskId: ids.draft, commentId: q, title: "Draft the landing page" } } });
  await page.goto(`${h.url}/board?task=${ids.draft}`, { waitUntil: "networkidle0" });
  await waitOpen("open");
  await page.waitForSelector(Q(q), { timeout: 10_000 });
  const opener = `${Q(q)} .q-pick-open`;
  const use = `${Q(q)} .q-pick .btn.primary`;
  const off = () => page.$eval(use, (e) => (e as HTMLButtonElement).disabled);
  const inner = (sel: string) => page.$eval(sel, (e) => (e as HTMLElement).innerText.replace(/\s+/g, " ").trim()).catch(() => "");
  const list = () => page.$$(`${Q(q)} .q-pick-list`).then((l) => l.length);
  assert.equal(await inner(opener), "Choose one or more");
  assert.equal(await list(), 0, "closed at first");
  assert.equal(await off(), true, "nothing is picked beforehand");
  // the keyboard: down opens it and moves in it, Space and Enter pick, Escape closes the list, not the window
  await page.focus(opener);
  await page.keyboard.press("ArrowDown");
  await waitFor(async () => page.evaluate(() => (document.activeElement as HTMLInputElement)?.type === "checkbox"), "in the list", 5_000, 50);
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  assert.equal(await inner(opener), "Example study one, 85% reviewed and Example study two, 92% reviewed", "Enter picks too, and sends nothing");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space");
  const row = await page.evaluate(() => {
    const e = document.activeElement as HTMLInputElement;
    return { off: e.getAttribute("aria-disabled"), checked: e.checked, why: document.getElementById(e.getAttribute("aria-describedby") ?? "")?.textContent };
  });
  assert.deepEqual(row, { off: "true", checked: false, why: "It needs 80% reviewed first." }, "reachable, not picked, its reason read out");
  await shot("pick");
  await page.keyboard.press("Escape");
  assert.equal(await list(), 0, "the list closes");
  assert.ok(await isOpen(), "the window stays");
  assert.equal(await off(), false);
  await page.click(use);
  await waitFor(async () => /Example study one, 85% reviewed and Example study two, 92% reviewed\. Person B chose this/.test(await record(q)), "answered with both", 10_000, 100);
  assert.equal(h.app.svc.task(ids.draft).status, "working");

  // changed in the window's record: it starts from the answer, and is off until it's another
  const rec = `${DIALOG} [data-record="${q}"]`;
  await page.waitForSelector(`${rec} .q-pick-change`, { timeout: 10_000 });
  await page.click(`${rec} .q-pick-change`);
  await page.waitForSelector(`${rec} .q-pick-list`, { timeout: 5_000 });
  assert.equal(await page.$eval(`${rec} .q-pick .btn.primary`, (e) => (e as HTMLButtonElement).disabled), true, "the answer already");
  await page.click(`${rec} .q-pick-row[data-choice="none"]`);
  assert.equal(await inner(`${rec} .q-pick-open`), "None", "None takes the others' place");
  await shot("pick-change");
  await page.click(`${rec} .q-pick .btn.primary`);
  await waitFor(async () => /\? None\. Person B chose this/.test(await record(q)), "changed", 10_000, 100);
  assert.match(await record(q), /Before: Example study one, 85% reviewed and Example study two, 92% reviewed, today at .*, by Person B\./);
  assert.equal(await page.$$eval(`${DIALOG} .tc-item`, (l) => l.filter((e) => /Example study/.test((e as HTMLElement).innerText)).length), 0, "no answer among the comments");

  // under the message in the chat
  await page.goto(`${h.url}/chats/${chat}`, { waitUntil: "networkidle0" });
  const card = "[data-msg-id] .cq";
  const said = () => page.$$eval(`[data-answers="${q}"]`, (l) => (l.at(-1) as HTMLElement | undefined)?.innerText.trim());
  await page.waitForSelector(`${card} .q-pick-change`, { timeout: 15_000 });
  assert.equal(await said(), "None");
  await page.click(`${card} .q-pick-change`);
  await page.waitForSelector(`${card} .q-pick-list`, { timeout: 5_000 });
  await page.click(`${card} .q-pick-row[data-choice="s2"]`);
  await shot("pick-chat");
  await page.click(`${card} .q-pick .btn.primary`);
  await waitFor(async () => (await said()) === "Example study two, 92% reviewed", "changed in the chat", 10_000, 100);
  assert.equal(await page.$$(`[data-asked="${q}"]`).then((l) => l.length), 1, "asked once");

  // on a phone, in the task's window: big enough for a thumb, and nothing runs past the screen
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.goto(`${h.url}/board?task=${ids.draft}`, { waitUntil: "networkidle0" });
  await waitOpen("open on a phone");
  await page.waitForSelector(`${rec} .q-pick-change`, { timeout: 10_000 });
  await page.$eval(`${rec} .q-pick-change`, (e) => e.scrollIntoView({ block: "center" }));
  await page.tap(`${rec} .q-pick-change`);
  await page.waitForSelector(`${rec} .q-pick-list`, { timeout: 5_000 });
  const boxes = await page.$$eval(`${rec} .q-pick-row, ${rec} .q-pick-open, ${rec} .q-pick .btn`, (l) => l.map((e) => e.getBoundingClientRect()).map((r) => ({ h: r.height, right: r.right })));
  assert.ok(boxes.length === 7 && boxes.every((r) => r.h >= 43.9 && r.right <= 390.5), `44px tall, inside the screen (${JSON.stringify(boxes)})`);
  await page.$eval(`${rec} .q-pick`, (e) => e.scrollIntoView({ block: "center" }));
  await page.tap(`${rec} .q-pick-row[data-choice="s1"]`);
  await shot("pick-phone");
  await page.$eval(`${rec} .q-pick .btn.primary`, (e) => e.scrollIntoView({ block: "center" }));
  await page.tap(`${rec} .q-pick .btn.primary`);
  await waitFor(async () => /Example study one, 85% reviewed and Example study two, 92% reviewed\. Person B chose this/.test(await record(q)), "changed on a phone", 10_000, 100);
});

// one place to type in a chat (web/src/ui/writeto.tsx), what the agent decided by itself (ui/decidedlist.tsx) and a step's own window (ui/agentvoice.tsx)
test("in the chat: Change writes in the message field, for exactly one thing, and nothing written is lost", async () => {
  const svc = h.app.svc, { designer } = ids;
  await page.setViewport({ width: 1440, height: 960 });
  const chat = (await owner.post("/api/chats", { name: "acme words", users: [ids.b], agents: [designer] })).json.chat.id;
  const task = (title: string, status: string) => {
    const id = svc.createTask({ chatId: chat, title, assigneeType: "agent", assigneeId: designer, createdBy: designer }).id;
    svc.updateTask(id, { status: status as any });
    return id as string;
  };
  const flows = task("Map user flows", "working"), done = task("Design the pages", "working");
  const say = (text: string, taskId: string, commentId: string) => svc.insertMessage({ chatId: chat, authorType: "agent", authorId: designer, kind: "text", body: text, meta: { question: { taskId, commentId } } });
  const put = (tid: string, body: string, card: object, choices: object[]) => addComment(h.app, tid, { type: "agent", id: designer }, body, Date.now(), choices, undefined, { title: body, ...card }).id;
  const header = put(flows, "Which header should the app have?", { took: { choice: "logo", text: 'I took "Logo".' } }, [{ value: "logo", label: "Logo" }, { value: "name", label: "Name of the app" }]);
  say("Which header should the app have?", flows, header);
  const clock = { worked: 65_000, since: null };
  svc.insertMessage({
    chatId: chat, authorType: "agent", authorId: designer, kind: "status" as any, body: "Designing the app",
    meta: { line: "Designing the app", done: false, clock: { worked: 95_000, since: Date.now() }, helpers: [
      { id: "plan", name: "Plan the app", line: "", state: "running", taskId: flows, clock },
      { id: "read", name: "Read the request", line: "", state: "done", under: "plan", clock: { worked: 5_000, since: null } },
      { id: "flows", name: "Map user flows", line: "", state: "running", under: "plan", taskId: flows, clock },
      { id: "check", name: "Check against the request", line: "", state: "waiting", under: "plan" },
      { id: "pages", name: "Design pages", line: "", state: "waiting" },
    ] },
  });
  const q = put(done, "Is this design ready?", { about: "the design", decided: [
    { id: "header", group: "The whole app", label: "Header", value: "Logo", question: { taskId: flows, id: header } },
    { id: "font", group: "The whole app", label: "Font of the buttons", value: "Lato", ask: true },
    { id: "sort", group: "Bookings", label: "Order of the list", value: "Newest first", ask: true },
  ] }, [{ value: "approve", label: "Approve" }, { value: "change", label: "Ask for a change", note: true }]);
  say("Is this design ready?", done, q);
  await page.goto(`${h.url}/chats/${chat}`, { waitUntil: "networkidle0" });
  const card = `[data-open-question="${q}"]`, field = ".composer textarea";
  const line = () => page.$eval(".write-to-what", (e) => (e as HTMLElement).innerText).catch(() => "");
  const typed = () => page.$eval(field, (e) => (e as HTMLTextAreaElement).value);
  const press = (label: string) => page.click(`${card} button[aria-label="Change: ${label}"]`);
  await page.waitForSelector(`${card} [data-decided]`, { timeout: 15_000 });
  await shot("chat-1-list");
  assert.equal(await page.$$(`${card} textarea`).then((l) => l.length), 0, "no text field on the card");
  await page.click(field);
  await page.type(field, "Half a thought");
  await press("Font of the buttons");
  await waitFor(async () => (await line()) === "Changing: Font of the buttons", "says what", 5_000, 50);
  assert.deepEqual([await typed(), await page.evaluate((f) => document.activeElement === document.querySelector(f), field)], ["", true], "a text of its own, and the cursor in it");
  await page.type(field, "Use a serif");
  await shot("chat-2-writing");
  await press("Order of the list");
  await waitFor(async () => (await line()) === "Changing: Order of the list", "the other line", 5_000, 50);
  assert.equal(await typed(), "");
  await page.click(".write-to button");
  await waitFor(async () => (await line()) === "" && (await typed()) === "Half a thought", "the message is as it was", 5_000, 50);
  await press("Font of the buttons");
  await waitFor(async () => (await typed()) === "Use a serif", "and so are the words for the line", 5_000, 50);

  // answered by somebody else meanwhile: said at once, the words stay, and go out as a message with what they were for
  assert.equal((await owner.post(`/api/tasks/${done}/comments/${q}/answer`, { choice: "change", note: "Make it blue." })).status, 201);
  await waitFor(async () => /This question is closed/.test(await page.$eval(".write-to", (e) => (e as HTMLElement).innerText)), "said", 10_000, 50);
  assert.equal(await typed(), "Use a serif");
  await shot("chat-3-closed");
  await page.click('.composer [aria-label="Send"]');
  await waitFor(async () => (await typed()) === "Half a thought", "sent", 10_000, 50);
  const last = svc.messages(chat).findLast((m: any) => m.meta?.about) as any;
  assert.deepEqual([last.body, last.meta.about], ["@designer Use a serif", { taskId: done, commentId: q, line: "Changing: Font of the buttons" }]);

  // a new card: a line's words are its answer, in a bubble that says what they were for
  const again = put(done, "Is this design ready now?", { decided: [{ id: "font", group: "The whole app", label: "Font of the buttons", value: "Lato", ask: true }, { id: "header", group: "The whole app", label: "Header", value: "Logo", question: { taskId: flows, id: header } }] }, [{ value: "approve", label: "Approve" }, { value: "change", label: "Ask for a change", note: true }]);
  say("Is this design ready now?", done, again);
  const next = `[data-open-question="${again}"]`;
  await page.waitForSelector(next, { timeout: 10_000 });
  // a question it took by itself is asked again, and the reader is taken to it
  await page.click(`${next} button[aria-label="Change: Header"]`);
  await page.waitForSelector(`[data-open-question="${header}"].ask-flash`, { timeout: 10_000 });
  await shot("chat-4-asked-again");
  await page.click(`${next} button[aria-label="Change: Font of the buttons"]`);
  await page.type(field, "A serif, please");
  await page.keyboard.press("Enter");
  await waitFor(async () => (await page.$$eval(`[data-answers="${again}"]`, (l) => l.map((e) => (e as HTMLElement).innerText.replace(/\s+/g, " ").trim()).join("|"))) === "Changing: Font of the buttons A serif, please", "the bubble", 10_000, 50);

  // a step's window: its own name, whatever runs
  if (!(await page.$('[data-step-name="plan"]'))) await page.click(".voice-status .voice-fold"); // work that waits is one line
  await page.waitForSelector('[data-step-name="plan"]', { timeout: 5_000 });
  await page.click('[data-step-name="plan"]');
  await waitOpen("the step's window");
  assert.equal(await page.$eval(`${DIALOG} .modal-h b`, (e) => (e as HTMLElement).innerText), "Plan the app");
  assert.deepEqual(await page.$$eval(`${DIALOG} [data-step-part]`, (l) => l.map((e) => (e as HTMLElement).dataset.stepPart)), ["read", "flows", "check"]);
  await shot("chat-5-step");
  await page.keyboard.press("Escape");
  await waitClosed("closed");
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  // the page loads anew as a phone's
  await page.waitForSelector(".voice-status", { timeout: 15_000 });
  if (!(await page.$('[data-step-name="pages"]'))) await page.click(".voice-status .voice-fold");
  await page.waitForSelector('[data-step-name="pages"]', { timeout: 5_000 });
  await page.$eval('[data-step-name="pages"]', (e) => (e.scrollIntoView({ block: "center" }), (e as HTMLElement).click()));
  await waitOpen("a step without parts has the same window");
  assert.equal(await page.$eval(`${DIALOG} .modal-h b`, (e) => (e as HTMLElement).innerText), "Design pages");
  await shot("chat-6-phone");
});
