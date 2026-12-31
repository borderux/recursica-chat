// SPDX-License-Identifier: AGPL-3.0-only
// A question's file choice in the browser (web/src/ui/questioncard.tsx; the server:
// server/src/designfiles.ts, server/src/taskcomments.ts): the option's row has a file picker; files the
// server refuses (a wrong type, one over 5 MB, a zip with paths) show its reason in the row and leave the
// question open; a theme export answers it, the record links its file as a download, and the task's
// uploads say who uploaded it and when. Nothing opens or shows what's in a file. Generic names and data
// only: the export is made up here, unless DESIGN_EXPORT names a real one to try by hand.
// Run: npm run build && node --test e2e/design-files.e2e.ts
// DESIGN_FILES_SHOTS=<dir> also saves screenshots.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { startApp, Client, waitFor, type Harness } from "../test/helpers.ts";
import { addComment } from "../server/src/taskcomments.ts";
import { makeZip } from "../server/src/attachfiles.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SHOTS = process.env.DESIGN_FILES_SHOTS ?? "";
let h: Harness, browser: Browser, page: Page, owner: Client, dir: string;
const ids: Record<string, string> = {};
const DIALOG = '.overlay [role="dialog"][aria-modal="true"]';
const Q = () => `${DIALOG} [data-open-question="${ids.q}"]`;
const shot = async (name: string) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `design-files-${name}.png`) as `${string}.png` });
};
const json = (v: unknown) => Buffer.from(JSON.stringify(v));
const file = (name: string, data: Buffer) => {
  const p = join(dir, name);
  writeFileSync(p, data);
  return p;
};
/** Picks files in the upload option's row, as a person does. */
const choose = async (paths: string[]) => {
  await page.waitForSelector(`${Q()} button[data-choice="upload"]:not([disabled])`, { timeout: 10_000 }); // the last upload is over
  const [chooser] = await Promise.all([page.waitForFileChooser({ timeout: 10_000 }), page.click(`${Q()} button[data-choice="upload"]`)]);
  await chooser.accept(paths);
};
const refusal = () => page.$eval(`${Q()} [data-option="upload"] .q-file-refused`, (e) => (e as HTMLElement).innerText).catch(() => "");

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "design-files-e2e-"));
  h = await startApp();
  owner = new Client(h.url);
  assert.equal((await owner.post("/api/setup", { email: "person-a@example.com", name: "Person A", password: "example-password-1", workspace: "Acme" })).status, 200);
  const me = (await owner.get("/api/me")).json.user.id;
  const b = (await owner.post("/api/users", { email: "person-b@example.com", name: "Person B", password: "example-password-1", role: "member" })).json.user.id;
  const designer = (await owner.post("/api/agents", { name: "Designer", handle: "designer", engine: "mock", sandbox: "local", roleTitle: "Agent", style: "twin", colour: "mint" })).json.agent.id as string;
  const chat = (await owner.post("/api/chats", { name: "acme theme", users: [b], agents: [designer] })).json.chat.id;
  Object.assign(ids, { me, b, designer });
  ids.task = h.app.svc.createTask({ chatId: chat, title: "Set up the theme", assigneeType: "agent", assigneeId: designer, createdBy: me }).id;
  h.app.svc.updateTask(ids.task, { status: "needs_you" });
  ids.q = addComment(
    h.app,
    ids.task,
    { type: "agent", id: designer },
    "Which theme should the prototype use?",
    Date.now(),
    [
      { value: "upload", label: "Upload a theme export", file: true, description: "The prototype uses your theme." },
      { value: "default", label: "Use the default theme" },
    ],
    undefined,
    { title: "Choose the theme" },
  ).id;

  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--window-size=1440,960"] });
  page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 960 });
  page.on("pageerror", (e) => console.error("PAGE ERROR", e.message));
  await page.goto(h.url, { waitUntil: "networkidle0" });
  await page.waitForSelector("#em");
  await page.type("#em", "person-b@example.com");
  await page.type("#pw", "example-password-1");
  await page.click("button.btn.primary.lg");
  await waitFor(async () => /Chats/.test(await page.evaluate(() => document.body.innerText)), "signed in", 20_000, 150);
  await page.click('a[aria-label="Board"]');
  await page.waitForSelector(`[data-task="${ids.task}"]`);
  await page.click(`[data-task="${ids.task}"] .board-card-t b`);
  await page.waitForSelector(Q());
});
after(async () => {
  await browser?.close();
  await h?.close();
  rmSync(dir, { recursive: true, force: true });
});

test("the file option's row: its button opens the picker and says what it takes; each button carries its option's name", async () => {
  const rows = await page.$$eval(`${Q()} button[data-choice]`, (l) => l.map((b) => (b as HTMLElement).innerText.trim()));
  assert.deepEqual(rows, [
    "Upload a theme export",
    "Use the default theme",
  ]);
  assert.match(await page.$eval(`${Q()} [data-option="upload"]`, (e) => (e as HTMLElement).innerText), /One \.zip, or up to 8 \.json and \.css files, 5 MB each\./);
  assert.equal(await page.$eval(`${Q()} input[data-file-answer]`, (e) => e.getAttribute("accept")), ".zip,.json,.css");
  await shot("open");
});

test("hostile files: the server's reason in the row, nothing stored, the question still open", async () => {
  for (const [paths, why] of [
    [[file("theme.exe", Buffer.from("MZ not a theme"))], /people upload PDF, PNG, JPEG, \.txt, \.md, \.zip, \.json and \.css files only/],
    [[file("renamed.zip", Buffer.from("<html><script>alert(1)</script></html>"))], /isn't a zip/],
    [[file("huge.json", Buffer.alloc(5 * 1024 * 1024 + 1, 0x20))], /over 5 MB/],
    [[file("paths.zip", makeZip([{ name: "../../outside.json", data: json({}) }]))], /has a path/],
    [[file("folders.zip", makeZip([{ name: "theme/tokens.json", data: json({}) }]))], /has a path/],
    [[file("script.zip", makeZip([{ name: "tokens.js", data: Buffer.from("alert(1)") }]))], /isn't a \.json or \.css file/],
  ] as const) {
    await choose(paths as unknown as string[]);
    await waitFor(async () => why.test(await refusal()), `the reason for ${basename(paths[0])}`, 15_000, 100);
    assert.equal(await page.$eval(`${Q()} [data-option="upload"] .q-file-refused`, (e) => e.getAttribute("role")), "alert");
  }
  await shot("refused");
  assert.equal((h.app.db.prepare("SELECT COUNT(*) AS n FROM files WHERE task_id = ?").get(ids.task) as any).n, 0, "nothing stored");
  assert.equal(h.app.db.prepare("SELECT 1 FROM task_comments WHERE answer_to = ?").get(ids.q), undefined, "not answered");
});

test("a theme export answers the question: the record links it as a download, the uploads say who and when", async () => {
  const real = process.env.DESIGN_EXPORT ?? "";
  const zip = real
    ? real
    : file(
        "theme-export.zip",
        makeZip([
          { name: "example_tokens.json", data: json({ color: { primary: "#224466" } }) },
          { name: "example_manifest.json", data: json({ version: "1.0.0" }) },
          { name: "example_variables.css", data: Buffer.from(":root { --example-color-primary: #224466; }\n") },
        ]),
      );
  await choose([zip]);
  await waitFor(async () => !!h.app.db.prepare("SELECT 1 FROM task_comments WHERE answer_to = ?").get(ids.q), "answered", 15_000, 100);
  const row = h.app.db.prepare("SELECT choice, answer_files FROM task_comments WHERE answer_to = ?").get(ids.q) as any;
  assert.equal(row.choice, "upload");
  const [fid] = JSON.parse(row.answer_files);
  const stored = h.app.db.prepare("SELECT name, size, user_id FROM files WHERE id = ?").get(fid) as any;
  assert.deepEqual({ ...stored }, { name: basename(zip), size: statSync(zip).size, user_id: ids.b });
  assert.equal(h.app.svc.task(ids.task).status, "working", "the task moves on");
  // the record under the details: the file a download link, never opened
  const link = `${DIALOG} [data-record="${ids.q}"] a[href="/api/files/${fid}"]`;
  await page.waitForSelector(link, { timeout: 10_000 });
  assert.equal(await page.$eval(link, (e) => e.getAttribute("download")), basename(zip));
  assert.match(await page.$eval(`${DIALOG} [data-record="${ids.q}"]`, (e) => (e as HTMLElement).innerText.replace(/\s+/g, " ")), new RegExp(`^Choose the theme: Upload a theme export\\. Person B chose this \\(${basename(zip).replace(/\./g, "\\.")}\\), today at `));
  // the download is an attachment that runs nothing
  const head = await page.evaluate(async (u) => {
    const r = await fetch(u);
    return { status: r.status, type: r.headers.get("content-type"), disp: r.headers.get("content-disposition"), csp: r.headers.get("content-security-policy") };
  }, `/api/files/${fid}`);
  assert.equal(head.status, 200);
  assert.equal(head.type, "application/octet-stream");
  assert.match(head.disp ?? "", /^attachment;/);
  assert.match(head.csp ?? "", /sandbox/);
  // the task's uploads: the file, who uploaded it and when; no "couldn't read the text" for a zip
  const chip = `${DIALOG} a.file-chip[href="/api/files/${encodeURIComponent(fid)}"]`;
  await page.waitForSelector(chip, { timeout: 10_000 });
  await page.$eval(`${DIALOG} [data-task-details]`, (e) => ((e as HTMLDetailsElement).open = true)); // what a task was given is behind Details
  const wrap = await page.$eval(chip, (a) => (a.closest(".file-chip-wrap") as HTMLElement).innerText.replace(/\s+/g, " ").trim());
  assert.match(wrap, /@person-b, today at \d{1,2}:\d\d/);
  assert.doesNotMatch(wrap, /Couldn't read the text/);
  assert.equal(await page.$$eval(`${DIALOG} iframe, ${DIALOG} object, ${DIALOG} embed`, (l) => l.length), 0, "nothing embedded");
  await shot("answered");
});
