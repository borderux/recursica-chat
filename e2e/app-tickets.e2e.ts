// SPDX-License-Identifier: AGPL-3.0-only
// Internal apps in the browser (server/src/apptickets.ts, web/src/ui/applinks.tsx): a person with a
// work role sees the app's link in the sidebar and one without doesn't; the link opens a new tab that
// posts a ticket to the app, which verifies; a person without a role who opens the route gets the 403
// page; a signed-out person is sent to sign in and then on to the app, with their `next`. The app is a
// tiny fake here, on http at 127.0.0.1: only the test's own way in (useAppTickets) takes http, the
// setting takes https only. Generic names only.
// Run: npm run build && node --test e2e/app-tickets.e2e.ts
// APP_TICKETS_SHOTS=<dir> also saves screenshots.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash, generateKeyPairSync, verify, type KeyObject } from "node:crypto";
import puppeteer, { type Browser, type BrowserContext, type Page } from "puppeteer-core";
import { startApp, Client, waitFor, type Harness } from "../test/helpers.ts";
import { keyId, useAppTickets } from "../server/src/apptickets.ts";
import { useWorkRoles } from "../server/src/workroles.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SHOTS = process.env.APP_TICKETS_SHOTS ?? "";
const PASSWORD = "example-password-1";
const LINK = 'a[data-app="reports"]';
let h: Harness, browser: Browser, app: Server, appUrl = "";
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
/** What the fake app received at /auth. */
const posts: { ticket: string; next?: string }[] = [];

const text = (p: Page) => p.evaluate(() => document.body.innerText);
const shot = async (p: Page, name: string) => {
  if (SHOTS) await p.screenshot({ path: join(SHOTS, `app-tickets-${name}.png`) as `${string}.png` });
};

/** Checks a ticket the way an app would. Returns its claims. */
function verifyTicket(ticket: string, pub: KeyObject): any {
  const [head, body, sig] = ticket.split(".");
  const kid = createHash("sha256").update(pub.export({ type: "spki", format: "der" })).digest("hex").slice(0, 16);
  assert.equal(Buffer.from(head, "base64url").toString(), JSON.stringify({ alg: "EdDSA", typ: "app-ticket", kid }));
  assert.ok(verify(null, Buffer.from(`${head}.${body}`), pub, Buffer.from(sig, "base64url")), "the signature verifies");
  const claims = JSON.parse(Buffer.from(body, "base64url").toString());
  assert.equal(claims.aud, "reports");
  assert.equal(claims.iss, h.url);
  assert.equal(claims.exp, claims.iat + 60);
  return claims;
}

async function signIn(p: Page, email: string): Promise<void> {
  await p.waitForSelector("#em");
  await p.type("#em", email);
  await p.type("#pw", PASSWORD);
  await p.click("button.btn.primary.lg");
}

async function newPage(ctx: BrowserContext | Browser): Promise<Page> {
  const p = await ctx.newPage();
  await p.setViewport({ width: 1440, height: 900 });
  p.on("pageerror", (e) => console.error("PAGE ERROR", e.message));
  return p;
}

before(async () => {
  // the fake app: takes the ticket at POST /auth, then answers 303 to next, like a real one
  app = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (req.method === "POST" && req.url === "/auth") {
        const f = new URLSearchParams(raw);
        posts.push({ ticket: f.get("ticket") ?? "", ...(f.has("next") ? { next: f.get("next")! } : {}) });
        return void res.writeHead(303, { location: f.get("next") ?? "/" }).end();
      }
      res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><title>Reports</title><h1>Reports app</h1><p>at ${req.url}</p>`);
    });
  });
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  appUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

  h = await startApp();
  useWorkRoles(h.app.db, { roles: ["Reviewer", "Approver"], newPeople: [] });
  useAppTickets(h.app.db, { apps: [{ name: "reports", label: "Reports", url: appUrl }], key: privateKey, kid: keyId(privateKey) });
  const owner = new Client(h.url);
  assert.equal((await owner.post("/api/setup", { email: "person-o@example.com", name: "Person O", password: PASSWORD, workspace: "Acme" })).status, 200);
  for (const [email, roles] of [["person-a@example.com", ["Reviewer"]], ["person-b@example.com", []]] as const) {
    const r = await owner.post("/api/users", { email, name: email.split("@")[0], password: PASSWORD, role: "member" });
    assert.equal(r.status, 200);
    assert.equal((await owner.put(`/api/users/${r.json.user.id}/work-roles`, { workRoles: roles })).status, 200);
  }
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--window-size=1440,900"] });
});
after(async () => {
  await browser?.close();
  await h?.close();
  app?.closeAllConnections?.();
  await new Promise<void>((r) => (app ? app.close(() => r()) : r()));
});

test("a person with a role sees the link; it opens a new tab that posts a ticket that verifies", async () => {
  const ctx = await browser.createBrowserContext();
  const page = await newPage(ctx);
  await page.goto(h.url, { waitUntil: "networkidle0" });
  await signIn(page, "person-a@example.com");
  await page.waitForSelector(LINK, { timeout: 15_000 });
  assert.deepEqual(
    await page.$eval(LINK, (a) => [a.getAttribute("href"), a.getAttribute("target"), a.getAttribute("rel"), a.getAttribute("title"), a.getAttribute("aria-label")]),
    ["/api/apps/reports/open", "_blank", "noopener", "Reports", "Reports (opens in a new tab)"],
  );
  await page.hover(LINK);
  await shot(page, "sidebar-link");

  const before = posts.length;
  const opened = new Promise<Page>((resolve) => ctx.once("targetcreated", async (t) => resolve((await t.page())!)));
  await page.click(LINK);
  const tab = await opened;
  await waitFor(() => posts.length > before || null, "the app gets a ticket", 15_000);
  await waitFor(async () => (tab.url().startsWith(appUrl) && /Reports app/.test(await text(tab))) || null, "the new tab is on the app", 15_000);
  assert.equal(tab.url(), `${appUrl}/`, "on the app, the ticket not in its address");
  const claims = verifyTicket(posts[posts.length - 1].ticket, publicKey);
  assert.equal(claims.handle, "person-a");
  assert.deepEqual(claims.roles, ["Reviewer"]);
  assert.equal(page.url().startsWith(h.url), true, "the chat stays in its own tab");
  await ctx.close();
});

test("a person without a role sees no link, and the route answers the 403 page", async () => {
  const ctx = await browser.createBrowserContext();
  const page = await newPage(ctx);
  await page.goto(h.url, { waitUntil: "networkidle0" });
  await signIn(page, "person-b@example.com");
  await waitFor(async () => /Chats/.test(await text(page)) || null, "signed in");
  await page.waitForSelector(".rail");
  assert.equal(await page.$(LINK), null);
  assert.equal(await page.$(".app-links"), null);
  await shot(page, "sidebar-no-link");
  const before = posts.length;
  const r = await page.goto(`${h.url}/api/apps/reports/open`);
  assert.equal(r?.status(), 403);
  assert.match(await text(page), /You can't open Reports yet/);
  await shot(page, "no-role-403");
  assert.equal(posts.length, before, "no ticket went anywhere");
  await ctx.close();
});

test("signed out: sign in, then on to the app with next", async () => {
  const ctx = await browser.createBrowserContext();
  const page = await newPage(ctx);
  const before = posts.length;
  await page.goto(`${h.url}/api/apps/reports/open?next=${encodeURIComponent("/studies/one")}`, { waitUntil: "networkidle0" });
  assert.equal(new URL(page.url()).pathname, "/", "at the sign-in");
  await shot(page, "sign-in-first");
  await signIn(page, "person-a@example.com");
  await waitFor(() => page.url() === `${appUrl}/studies/one` || null, "on to the app, at next", 15_000);
  assert.equal(posts.length, before + 1);
  assert.equal(posts[posts.length - 1].next, "/studies/one");
  assert.equal(verifyTicket(posts[posts.length - 1].ticket, publicKey).next, "/studies/one");
  // back in the chat, the address isn't remembered: no second trip
  await page.goto(h.url, { waitUntil: "networkidle0" });
  await page.waitForSelector(LINK, { timeout: 15_000 });
  assert.equal(posts.length, before + 1);
  await ctx.close();
});
