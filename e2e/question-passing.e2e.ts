// SPDX-License-Identifier: AGPL-3.0-only
// Passing a question on (server/src/questionpassing.ts, web/src/ui/questionpassing.tsx), on its card in the chat:
// the button and its list of roles, a role nobody here has with "Add to this chat", what adding means said before
// the click, Escape a step back, and the card afterwards. Generic names only.
// Run: npm run build && node --test e2e/question-passing.e2e.ts
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { startApp, Client, type Harness } from "../test/helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { setRolesOfPerson, useWorkRoles } from "../server/src/workroles.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SHOTS = process.env.E2E_SHOTS ?? "";
const ASKED = "How should saving an order show?";
let h: Harness, browser: Browser, page: Page, chat: string, task: string, asked: string, reviewer: string;
let service: (path: string, body: unknown) => Promise<any>;
const shot = async (name: string) => void (SHOTS && (await page.screenshot({ path: join(SHOTS, `question-passing-${name}.png`) as `${string}.png` })));
const panel = () => page.$eval(".q-pass-panel", (e) => (e as HTMLElement).innerText);

before(async () => {
  h = await startApp();
  const owner = new Client(h.url);
  const setup = await owner.post("/api/setup", { email: "person-a@example.com", name: "Person A", password: "example-password-1", workspace: "Acme" });
  assert.equal(setup.status, 200);
  const me = (await owner.get("/api/me")).json.user.id;
  useWorkRoles(h.app.db, { roles: ["Designer", "Developer", "Reviewer"], newPeople: [] });
  const add = async (letter: string, role: string) => {
    const id = (await owner.post("/api/users", { email: `person-${letter}@example.com`, name: `Person ${letter.toUpperCase()}`, password: "example-password-1", role: "member" })).json.user.id;
    setRolesOfPerson(h.app.db, id, [role]);
    return id as string;
  };
  setRolesOfPerson(h.app.db, me, ["Designer"]);
  const developer = await add("b", "Developer");
  reviewer = await add("c", "Reviewer");
  const designer = (await owner.post("/api/agents", { name: "Designer", handle: "designer", engine: "mock", sandbox: "local", roleTitle: "Agent" })).json.agent.id;
  chat = (await owner.post("/api/chats", { name: "acme launch", users: [developer], agents: [designer] })).json.chat.id;
  serviceCommand(h.app.db, "service-create", ["example-service"]);
  serviceCommand(h.app.db, "service-drive", ["example-service", "designer"]);
  const token = serviceCommand(h.app.db, "service-token", ["example-service"]).stdout ?? "";
  service = async (path, body) => {
    const r = await fetch(`${h.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.ok(r.ok, await r.clone().text());
    return r.json();
  };
  task = h.app.svc.createTask({ chatId: chat, title: "Design the order page", assigneeType: "agent", assigneeId: designer, createdBy: designer }).id;
  h.app.svc.updateTask(task, { status: "working" });
  const choices = [
    { value: "toast", label: "Show a toast", description: "People stay on the page.", recommended: true, reason: "It keeps people on the page." },
    { value: "page", label: "Open a page", description: "People see the whole order." },
  ];
  const to = ["Developer", "Reviewer", "Legal"].map((label) => ({ value: label.toLowerCase(), label, workRoles: [label] }));
  asked = (await service(`/api/service/tasks/${task}/comments`, { body: ASKED, title: ASKED, choices, passOn: { label: "Ask someone else", to } })).comment.id;
  h.app.svc.insertMessage({ chatId: chat, authorType: "agent", authorId: designer, kind: "text", body: ASKED, meta: { question: { taskId: task, commentId: asked, title: ASKED } } });
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--window-size=1440,960"] });
  page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(h.url, { waitUntil: "networkidle0" });
  await page.evaluate(() => fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "person-a@example.com", password: "example-password-1" }) }));
  await page.goto(`${h.url}/chats/${chat}`, { waitUntil: "networkidle0" });
  await page.waitForSelector("[data-open-question] [data-pass-on]");
});
after(async () => {
  await browser?.close();
  await h?.close();
});

test("the list: each role with who has it here, and somebody by name", async () => {
  await page.click("[data-pass-on]");
  await page.waitForSelector("[data-pass-role]");
  const text = await panel();
  assert.match(text, /Developer\s+Person B\s+Ask/);
  assert.match(text, /Reviewer\s+Nobody in this chat has this role\s+Choose/);
  assert.match(text, /Legal\s+Nobody has this role yet\s+Choose/);
  assert.match(text, /Someone else by name/);
  await shot("roles");
});

test("a role nobody here has: who could be added, what that means, and Escape goes back one step at a time", async () => {
  await page.click('[data-pass-role="legal"] button');
  await page.waitForSelector("[data-pass-open]");
  assert.match(await panel(), /Leave it open for the role Legal/);
  assert.doesNotMatch(await panel(), /Add to this chat/);
  await page.keyboard.press("Escape");
  await page.waitForSelector('[data-pass-role="reviewer"]');
  await page.click('[data-pass-role="reviewer"] button');
  await page.waitForSelector("[data-pass-person]");
  assert.match(await panel(), /Someone you add gets this question, and can read this whole chat from its start\./);
  assert.match(await panel(), /Person C[\s\S]*Add to this chat/);
  await shot("add");
  await page.keyboard.press("Escape");
  await page.waitForSelector('[data-pass-role="reviewer"]');
  await page.keyboard.press("Escape");
  await page.waitForSelector(".q-pass-panel", { hidden: true });
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-pass-on")), true, "back on the button");
  assert.equal(h.app.svc.isMember(chat, "user", reviewer), false, "looking adds nobody");
});

test("a phone: in the task's window, the list fits its width", async () => {
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  // the chat's own page is as wide as a computer's; on a phone a question is answered in its task's window
  await page.goto(`${h.url}/board?task=${task}`, { waitUntil: "networkidle0" });
  await page.waitForSelector("[role=dialog] [data-pass-on]");
  await page.$eval("[role=dialog] [data-pass-on]", (e) => e.scrollIntoView({ block: "center" }));
  await page.tap("[role=dialog] [data-pass-on]");
  await page.waitForSelector("[data-pass-role]");
  await shot("phone");
  const m = await page.$eval(".q-pass-panel", (e) => ({ inner: e.scrollWidth, box: e.clientWidth, left: e.getBoundingClientRect().left, right: e.getBoundingClientRect().right, view: innerWidth, page: document.documentElement.scrollWidth, tall: [...e.querySelectorAll("button")].map((b) => b.getBoundingClientRect().height) }));
  assert.ok(m.inner <= m.box && m.left >= 0 && m.right <= m.view + 0.5 && m.page <= m.view, JSON.stringify(m));
  assert.ok(m.tall.every((x) => x >= 43.9), `big enough for a thumb: ${JSON.stringify(m.tall)}`);
});

test("one click adds them and passes it on: the card says who has it, and nothing is left to answer with", async () => {
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(`${h.url}/chats/${chat}`, { waitUntil: "networkidle0" });
  await page.waitForSelector("[data-pass-on]");
  await page.click("[data-pass-on]");
  await page.waitForSelector('[data-pass-role="reviewer"] button');
  await page.click('[data-pass-role="reviewer"] button');
  await page.waitForSelector("[data-pass-person] button");
  await page.click("[data-pass-person] button");
  await page.waitForSelector("[data-closed-question]");
  assert.equal(h.app.svc.isMember(chat, "user", reviewer), true);
  const text = await page.$eval("[data-open-question]", (e) => (e as HTMLElement).innerText);
  assert.match(text, /Passed on to Person C \(Reviewer\)\./);
  assert.doesNotMatch(text, /Nobody answered|needs you/);
  assert.equal(await page.$$eval("[data-open-question] :is([data-choice], [data-pass-on], textarea, input)", (l) => l.length), 0);
  await shot("passed");
});
