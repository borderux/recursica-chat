// SPDX-License-Identifier: AGPL-3.0-only
// Every screen at the widths of a phone, a tablet and a small laptop, and at two in between: nothing is
// wider than the window, and nothing runs out of its card. A new screen, also one from upstream, belongs in
// SCREENS. What scrolls sideways on purpose says so in SCROLLS. WIDTH_SHOTS=<dir> keeps a picture of each.
// Run: npm run build && node --test e2e/widths.e2e.ts
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import puppeteer, { type Browser, type HTTPRequest, type Page } from "puppeteer-core";
import { startApp, Client, type Harness } from "../test/helpers.ts";
import { addComment } from "../server/src/taskcomments.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SHOTS = process.env.WIDTH_SHOTS ?? "";
const WIDTHS = [390, 600, 768, 900, 1024, 1280];
/** What may be wider than its place: it scrolls by itself, and the page doesn't. */
const SCROLLS = ".metrics-table-wrap, .board-cols, .now, .term, pre, .md table, .table-wrap";
let h: Harness, browser: Browser, page: Page;
const ids: Record<string, string> = {};
const LONG = "A quarterly planning chat with quite a long name";

before(async () => {
  h = await startApp();
  const owner = new Client(h.url);
  assert.equal((await owner.post("/api/setup", { email: "person-a@example.com", name: "Person A", password: "example-password-1", workspace: "Acme" })).status, 200);
  const agent = async (name: string, handle: string, roleTitle: string) => (await owner.post("/api/agents", { name, handle, engine: "mock", sandbox: "local", roleTitle })).json.agent.id as string;
  const designer = await agent("Designer", "designer", "Product designer");
  const writer = await agent("Writer", "writer", "Writes the words on every page");
  ids.agent = designer;
  ids.chat = (await owner.post("/api/chats", { name: LONG, agents: [designer, writer] })).json.chat.id;
  const svc = h.app.svc;
  const task = (title: string, status: string, progress = "") => {
    const t = svc.createTask({ chatId: ids.chat, title, assigneeType: "agent", assigneeId: designer, planId: "plan_1", createdBy: designer });
    if (status !== "todo") svc.updateTask(t.id, { status });
    if (progress) svc.setTaskProgress(t.id, progress);
    return t.id as string;
  };
  ids.task = task("Pick how every page of the shift overview shows that it is offline", "needs_you");
  const steps = [ids.task, task("Draft the overview page with its table and its empty state", "working", "Checking the third of eight sections against the brief"), task("Write the words", "todo"), task("Collect the inputs", "done")];
  svc.insertMessage({ chatId: ids.chat, authorType: "agent", authorId: designer, kind: "plan", body: "Plan: the shift overview for the evening team", meta: { planId: "plan_1", steps: steps.map((s) => svc.task(s)) } });
  const title = "How should every page show that it is offline?";
  ids.q = addComment(h.app, ids.task, { type: "agent", id: designer }, "Every page can lose its connection.", Date.now(), [
    { value: "toast", label: "A toast", description: "A short note over the page.", recommended: true, reason: "One note serves every page." },
    { value: "message", label: "A message in the page", description: "In place of its records." },
  ], undefined, { title }).id;
  svc.insertMessage({ chatId: ids.chat, authorType: "agent", authorId: designer, kind: "text", body: title, meta: { question: { taskId: ids.task, commentId: ids.q, title } } });
  svc.insertMessage({ chatId: ids.chat, authorType: "agent", authorId: writer, kind: "text", body: "The page is at https://example.com/a/very/long/address/that/has/no/spaces/in/it/and/goes/on/and/on/and/on.html\n\n| Name | Floor | Seats |\n| --- | --- | --- |\n| North room | 2 | 12 |" });
  assert.equal((await owner.post("/api/memories", { scope: "team", scopeId: "", text: "The evening shift starts at 14:00, and the overview shows the next seven days." })).status < 300, true);

  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox"] });
  page = await browser.newPage();
  page.on("pageerror", (e) => console.error("PAGE ERROR", (e as Error).message));
});
after(async () => {
  await browser?.close();
  await h?.close();
});

/** The elements that stick out of the window, or out of the card they're in. The width is the one set, not
    window.innerWidth: a phone's browser makes its window as wide as a page that is too wide. */
let set = 0;
const tooWide = () =>
  page.evaluate((scrolls, set) => {
    const out: string[] = [];
    const name = (e: Element) => `${e.tagName.toLowerCase()}${typeof e.className === "string" && e.className ? "." + e.className.trim().split(/\s+/).join(".") : ""} "${((e as HTMLElement).innerText ?? "").replace(/\s+/g, " ").slice(0, 40)}"`;
    if (Math.max(document.documentElement.scrollWidth, window.innerWidth) > set) out.push(`the page itself: ${Math.max(document.documentElement.scrollWidth, window.innerWidth)}`);
    for (const e of document.querySelectorAll<HTMLElement>("#root *")) {
      const r = e.getBoundingClientRect();
      const css = getComputedStyle(e);
      if (!r.width || !r.height || css.visibility === "hidden" || e.closest("svg")) continue;
      const box = e.closest(".board-card, .card, .modal, .group");
      if (box && box !== e && !e.closest(".q-tip") && r.right > box.getBoundingClientRect().right + 1 && !e.parentElement?.closest(scrolls)?.closest(".board-card, .card, .modal, .group")) out.push(`out of its card: ${name(e)}`);
      else if (r.right > set + 1 && !e.parentElement?.closest(scrolls)) out.push(`${Math.round(r.right)}: ${name(e)}`);
      // a choice hidden at the side, with nothing to say so
      if (e.matches(".filters, .seg") && e.scrollWidth > e.clientWidth + 1) out.push(`hidden at the side: ${name(e)}`);
      // words cut off with nothing to say so
      if (e.matches("button, a.btn, .filters span") && css.overflow !== "visible" && e.scrollWidth > e.clientWidth + 1 && css.textOverflow !== "ellipsis") out.push(`cut off: ${name(e)}`);
    }
    return out.slice(0, 8);
  }, SCROLLS, set);

const at = async (width: number) => {
  set = width;
  const phone = width < 1000;
  await page.setViewport({ width, height: phone ? 844 : 768, isMobile: phone, hasTouch: phone, deviceScaleFactor: 1 });
};
/** What a person presses, lower than 44 pixels. A field counts with the box around it, as in a search. */
const tooLow = () =>
  page.$$eval("#root button, #root a.btn, #root select, #root input, #root .rail a, #root .seg span, #root .stylepick, #root .row-chat", (l) =>
    l.filter((e) => {
      const box = e.matches("input") ? (e.closest(".search, label, .bigsearch") ?? e) : e;
      const h = e.getClientRects().length && getComputedStyle(e).visibility !== "hidden" ? Math.max(box.getBoundingClientRect().height, e.matches("input") ? e.parentElement!.getBoundingClientRect().height * +!e.matches(".input") : 0) : 99;
      return h < 43.5;
    }).map((e) => `too low: ${e.className} "${e.getAttribute("aria-label") ?? (e as HTMLElement).innerText}" ${Math.round(e.getBoundingClientRect().height)}`).slice(0, 12),
  );
async function check(screens: [string, string][]) {
  const wrong: string[] = [];
  for (const width of WIDTHS) {
    await at(width);
    for (const [name, path] of screens) {
      await page.goto(h.url + path, { waitUntil: "networkidle0" });
      await new Promise((r) => setTimeout(r, 150));
      for (const x of [...(await tooWide()), ...(width < 1000 ? await tooLow() : [])]) wrong.push(`${name} at ${width}: ${x}`);
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name.replace(/\W+/g, "-")}-${width}.png`) as `${string}.png` });
    }
  }
  assert.deepEqual(wrong, []);
}

test("the sign-in page", async () => {
  await check([["sign in", "/"]]);
  await page.evaluate(() => fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "person-a@example.com", password: "example-password-1" }) }));
});

test("the board, its open card and its windows", async () => {
  await check([["board", "/board"], ["board of a chat", `/board?chat=${ids.chat}`], ["open card", `/board?task=${ids.task}`]]);
});

test("the chats", async () => {
  await check([["chats", "/chats"], ["chat", `/chats/${ids.chat}`], ["chat info", `/chats/${ids.chat}?info=1`]]);
});

test("every other screen", async () => {
  await check([
    ["search", "/search?q=page"],
    ["people", "/people"],
    ["agent", `/agents/${ids.agent}`],
    ["new agent", "/agents/new"],
    ["watch", `/agents/${ids.agent}/watch`],
    ["memory", "/memory"],
    ["memory of a chat", `/memory?f=chat&id=${ids.chat}`],
    ["metrics", "/metrics"],
    ["settings", "/settings"],
    ...["server", "engines", "models", "slack", "apps", "mcp", "triggers", "log"].map((s): [string, string] => [`settings ${s}`, `/settings/${s}`]),
  ]);
});

test("a chat on a phone: the task list's open tasks first, the done ones as one line, Archive under the three dots, thumb sizes", async () => {
  await at(390);
  await page.goto(`${h.url}/chats/${ids.chat}`, { waitUntil: "networkidle0" });
  const card = await page.waitForSelector(".plan-card");
  const titles = () => page.$$eval(".plan-card .todo li", (l) => l.map((e) => (e as HTMLElement).innerText.split("\n")[0]));
  assert.deepEqual(await titles(), ["Pick how every page of the shift overview shows that it is offline", "Draft the overview page with its table and its empty state", "Write the words"]);
  assert.equal(await page.$eval(".plan-done", (e) => (e as HTMLElement).innerText.trim()), "1 done");
  assert.doesNotMatch(await page.$eval(".plan-card", (e) => (e as HTMLElement).innerText), /Archive/);
  await page.tap(".plan-done");
  assert.equal((await titles()).at(-1), "Collect the inputs");
  await page.tap('.plan-card button[aria-label="More"]');
  await page.waitForSelector(".plan-menu [role=menuitem]");
  assert.deepEqual(await tooWide(), [], "the menu fits");
  assert.match(await page.$eval(".plan-menu", (e) => (e as HTMLElement).innerText), /^\s*Archive task list\s*$/);
  await page.keyboard.press("Escape");
  await page.waitForSelector(".plan-menu", { hidden: true });
  assert.ok(card);
  const low = await page.$$eval("#root button, #root a.btn, #root select, #root textarea", (l) => l.filter((e) => e.getClientRects().length && e.getBoundingClientRect().height < (e.tagName === "TEXTAREA" ? 30 : 44)).map((e) => `${e.className} ${e.getAttribute("aria-label") ?? (e as HTMLElement).innerText}`));
  assert.deepEqual(low, [], "big enough for a thumb");
  assert.equal(await page.$(".rail-fixed a[aria-label=Board]").then((e) => e?.isVisible() ?? false), false, "the bar makes room for the chat");
  const answer = await page.$eval(".q-options td", (e) => e.getBoundingClientRect().width / e.closest(".q-options")!.getBoundingClientRect().width);
  assert.ok(answer > 0.9, "an answer's explanation has the card's width");
  const names = await page.$$eval(".convo-head button", (l) => l.filter((e) => e.getClientRects().length).map((e) => e.getAttribute("aria-label") || (e as HTMLElement).textContent?.trim()));
  assert.ok(names.length && names.every(Boolean), `every icon has a name: ${names}`);
  await page.tap(".phone-bar button");
  await page.waitForSelector(".row-chat", { visible: true });
  assert.ok(page.url().endsWith("/chats"), "Back is the list, and it stays the list");
});

test("the story on a phone and a tablet: it fits, and its close leads back to the chat", async () => {
  for (const width of [390, 768]) {
    await at(width);
    await page.goto(`${h.url}/chats/${ids.chat}`, { waitUntil: "networkidle0" });
    await (await page.waitForSelector(".story-btn"))!.tap();
    await page.waitForSelector(".story-p", { visible: true });
    assert.deepEqual(await tooWide(), [], `the story at ${width}`);
    await page.tap('.story-p button[aria-label="Close the story"]');
    await page.waitForSelector(".composer textarea", { visible: true });
    assert.ok(page.url().endsWith(`/chats/${ids.chat}`));
  }
});

test("an iPhone's keyboard, which covers the page: the field stays above it, in a chat and in a card", async () => {
  await at(390);
  const [chat, card] = [[`/chats/${ids.chat}`, ".composer textarea"], [`/board?task=${ids.task}`, ".overlay .modal-f"]];
  for (const [path, field] of [chat, card]) {
    await page.goto(h.url + path, { waitUntil: "networkidle0" });
    await page.waitForSelector(field, { visible: true });
    // as Safari says it: the window keeps its height, the visible part doesn't
    const keyboard = (height: number | null) =>
      page.evaluate((height) => {
        const v = window.visualViewport!;
        if (height === null) delete (v as any).height;
        else Object.defineProperty(v, "height", { value: height, configurable: true });
        v.dispatchEvent(new Event("resize"));
      }, height);
    const bottom = () => page.$eval(field, (e) => e.getBoundingClientRect().bottom);
    assert.ok((await bottom()) > 500, "at the bottom of the whole screen");
    await keyboard(500);
    assert.ok((await bottom()) <= 500, `${field} is above the keyboard: ${await bottom()}`);
    await keyboard(null);
    assert.ok((await bottom()) > 500, "and back");
  }
});

test("an agent's session on a phone: its text has the whole width, with the process under it", async () => {
  await at(390);
  await page.goto(`${h.url}/agents/${ids.agent}/watch`, { waitUntil: "networkidle0" });
  const [term, process] = await page.$$eval(".term-wrap > *", (l) => l.map((e) => ({ w: e.getBoundingClientRect().width, top: e.getBoundingClientRect().top, h: e.getBoundingClientRect().height })));
  assert.equal(term.w, 390);
  assert.ok(term.h > 200 && process.h > 120 && process.top >= term.top + term.h - 1, JSON.stringify([term, process]));
});

test("the tables with something in them: metrics and the tool log are cards on a phone and a tablet, and fit", async () => {
  const line = { route: "example-long-route-name", model: "example-model-with-a-long-name:24b", calls: 12345, failed: 12, tokensIn: 123456789, tokensOut: 1234567, tpsMedian: 41.2, tpsP10: 12.1, ttftMedianMs: 1234, ttftP90Ms: 45678 };
  const answers: [string, unknown][] = [
    ["/api/metrics/models", { configured: true, range: "24h", bucket: "hour", generatedAt: "2026-01-05T10:00:00Z", agents: ["designer"], rows: [{ ...line, start: "2026-01-05T09:00:00Z" }], totals: [line] }],
    ["/api/toollog?", { calls: [{ id: "1", agentId: ids.agent, tool: "mcp__example_docs__lookup", args: { address: "https://example.com/a/very/long/address/without/any/space/in/it.html" }, asIdentity: "person-a@example.com", approval: "waiting for approval", status: "ok", costMicros: 12000, result: "ok", ts: Date.now() }] }],
  ];
  const answer = (r: HTTPRequest) => {
    const found = answers.find(([path]) => r.url().includes(path));
    return found ? r.respond({ status: 200, contentType: "application/json", body: JSON.stringify(found[1]) }) : r.continue();
  };
  await page.setRequestInterception(true);
  page.on("request", answer);
  try {
    await check([["metrics with rows", "/metrics"], ["tool log with rows", "/settings/log"]]);
    for (const path of ["/metrics", "/settings/log"]) {
      await at(390);
      await page.goto(h.url + path, { waitUntil: "networkidle0" });
      const cells = await page.$$eval(".logt td", (l) => l.map((e) => ({ name: e.getAttribute("data-name"), w: e.getBoundingClientRect().width })));
      assert.ok(cells.length > 6 && cells.every((c) => c.name && c.w > 250 && c.w < 390), `${path}: ${JSON.stringify(cells)}`);
    }
  } finally {
    page.off("request", answer);
    await page.setRequestInterception(false);
  }
});
