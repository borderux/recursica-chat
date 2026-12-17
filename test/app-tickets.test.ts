// SPDX-License-Identifier: AGPL-3.0-only
// Tickets for internal apps (server/src/apptickets.ts, web/src/signinback.ts): the settings and their
// checks, off when unset or bad; GET /api/apps/:name/open for a signed-out person, one with no work
// role, an unknown app, and one with a role, whose page carries a ticket that verifies; `next` kept
// only when safe; the ticket never in a URL nor a log line; the links in GET /api/state; the per-person
// limit; back after sign-in. Generic names only.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, createPublicKey, verify, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp, setupOwner, Client, type Harness } from "./helpers.ts";
import { appTicketsOf, keyId, loadAppTickets, parseAppTickets, safeNext, useAppTickets, type AppTicketsConfig } from "../server/src/apptickets.ts";
import { useWorkRoles } from "../server/src/workroles.ts";
import { backAllowed, rememberBack, takeBack } from "../web/src/signinback.ts";

const PASSWORD = "example-password-1";
const APP = { name: "reports", label: "Reports", url: "https://reports.example.com" };
const dir = mkdtempSync(join(tmpdir(), "cc-app-tickets-"));
const pem = (k: KeyObject) => k.export({ type: "pkcs8", format: "pem" }).toString();
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const keyFile = join(dir, "ticket.pem");
writeFileSync(keyFile, pem(privateKey), { mode: 0o600 });
chmodSync(keyFile, 0o600);

after(() => rmSync(dir, { recursive: true, force: true }));

// ---------------------------------------------------------------- a checker, here in the test only

/** Checks a ticket the way an app would, against one public key. Returns its claims, or throws why not. */
function verifyTicket(ticket: string, pub: KeyObject, want: { aud: string; iss: string }, nowS = Math.floor(Date.now() / 1000)): any {
  const parts = ticket.split(".");
  assert.equal(parts.length, 3, "three parts");
  for (const p of parts) assert.match(p, /^[A-Za-z0-9_-]+$/, "base64url without padding");
  const headRaw = Buffer.from(parts[0], "base64url").toString("utf8");
  const kid = createHash("sha256").update(pub.export({ type: "spki", format: "der" })).digest("hex").slice(0, 16);
  assert.equal(headRaw, JSON.stringify({ alg: "EdDSA", typ: "app-ticket", kid }), "the header, exactly, with the key's kid");
  assert.ok(verify(null, Buffer.from(`${parts[0]}.${parts[1]}`, "ascii"), pub, Buffer.from(parts[2], "base64url")), "the signature verifies");
  const bodyRaw = Buffer.from(parts[1], "base64url").toString("utf8");
  const claims = JSON.parse(bodyRaw);
  assert.equal(bodyRaw, JSON.stringify(claims), "compact JSON");
  assert.equal(claims.aud, want.aud);
  assert.equal(claims.iss, want.iss);
  assert.ok(Number.isInteger(claims.iat) && Math.abs(claims.iat - nowS) <= 30, "issued now");
  assert.equal(claims.exp, claims.iat + 60, "a minute");
  assert.ok(Array.isArray(claims.roles) && claims.roles.length > 0, "roles");
  assert.match(claims.jti, /^[A-Za-z0-9_-]{22,}$/, "jti");
  assert.equal(typeof claims.sub, "string");
  assert.equal(typeof claims.handle, "string");
  return claims;
}

// ---------------------------------------------------------------- the settings

test("the list: good entries, each origin kept without a trailing slash", () => {
  const apps = parseAppTickets([APP, { name: "example-app-2", label: "Example app", url: "https://app.example.com:8443/" }]);
  assert.deepEqual(apps, [APP, { name: "example-app-2", label: "Example app", url: "https://app.example.com:8443" }]);
});

test("the list: any bad entry refuses the whole setting", () => {
  const bad: [unknown, RegExp][] = [
    [{}, /list of apps/],
    [[], /1 to 20/],
    [[{ ...APP, name: "Reports" }], /"name"/],
    [[{ ...APP, name: "a".repeat(33) }], /"name"/],
    [[{ ...APP, name: "re ports" }], /"name"/],
    [[APP, { ...APP, url: "https://other.example.com" }], /listed twice/],
    [[{ ...APP, label: "x".repeat(41) }], /"label"/],
    [[{ ...APP, label: "" }], /"label"/],
    [[{ ...APP, label: " Reports" }], /"label"/],
    [[{ ...APP, url: "http://reports.example.com" }], /https/],
    [[{ ...APP, url: "https://reports.example.com/app" }], /origin/],
    [[{ ...APP, url: "https://reports.example.com/?x=1" }], /origin/],
    [[{ ...APP, url: "https://reports.example.com/#x" }], /origin/],
    [[{ ...APP, url: "https://user@reports.example.com" }], /origin/],
    [[{ ...APP, url: "not an address" }], /isn't an address/],
    [[{ ...APP, extra: 1 }], /unknown field/],
    [["reports"], /object/],
  ];
  for (const [raw, why] of bad) assert.throws(() => parseAppTickets(raw), why, JSON.stringify(raw));
});

test("loading: unset is off and quiet; either half alone, a bad list or a bad key logs one line and is off", () => {
  const lines: string[] = [];
  const log = (l: string) => lines.push(l);
  const list = JSON.stringify([APP]);
  assert.equal(loadAppTickets({}, log), null);
  assert.equal(lines.length, 0, "nothing said while unset");

  assert.equal(loadAppTickets({ CIRCLECHAT_APP_TICKETS: list }, log), null);
  assert.match(lines.pop()!, /CIRCLECHAT_APP_TICKET_KEY isn't set/);
  assert.equal(loadAppTickets({ CIRCLECHAT_APP_TICKET_KEY: keyFile }, log), null);
  assert.match(lines.pop()!, /CIRCLECHAT_APP_TICKETS isn't set/);
  assert.equal(loadAppTickets({ CIRCLECHAT_APP_TICKETS: "[{", CIRCLECHAT_APP_TICKET_KEY: keyFile }, log), null);
  assert.match(lines.pop()!, /isn't JSON/);
  assert.equal(loadAppTickets({ CIRCLECHAT_APP_TICKETS: JSON.stringify([{ ...APP, url: "http://x.example.com" }]), CIRCLECHAT_APP_TICKET_KEY: keyFile }, log), null);
  assert.match(lines.pop()!, /app 1: "url" must start with https/);

  const rsa = join(dir, "rsa.pem");
  writeFileSync(rsa, pem(generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey), { mode: 0o600 });
  assert.equal(loadAppTickets({ CIRCLECHAT_APP_TICKETS: list, CIRCLECHAT_APP_TICKET_KEY: rsa }, log), null);
  assert.match(lines.pop()!, /isn't an Ed25519 key/);
  const open = join(dir, "open.pem");
  writeFileSync(open, pem(privateKey));
  chmodSync(open, 0o644);
  assert.equal(loadAppTickets({ CIRCLECHAT_APP_TICKETS: list, CIRCLECHAT_APP_TICKET_KEY: open }, log), null);
  assert.match(lines.pop()!, /must not be readable or writable by others/);
  const junk = join(dir, "junk.pem");
  writeFileSync(junk, "-----BEGIN PRIVATE KEY-----\nnot-a-key-example\n-----END PRIVATE KEY-----\n", { mode: 0o600 });
  assert.equal(loadAppTickets({ CIRCLECHAT_APP_TICKETS: list, CIRCLECHAT_APP_TICKET_KEY: junk }, log), null);
  const said = lines.pop()!;
  assert.ok(!said.includes("not-a-key-example"), "the file's contents are never logged");
  assert.match(said, /isn't a private key in PEM/);
  assert.equal(loadAppTickets({ CIRCLECHAT_APP_TICKETS: list, CIRCLECHAT_APP_TICKET_KEY: join(dir, "missing.pem") }, log), null);
  assert.match(lines.pop()!, /doesn't exist/);
  assert.equal(lines.length, 0);

  const on = loadAppTickets({ CIRCLECHAT_APP_TICKETS: list, CIRCLECHAT_APP_TICKET_KEY: keyFile }, log)!;
  assert.deepEqual(on.apps, [APP]);
  assert.equal(on.kid, keyId(publicKey));
  assert.equal(on.kid, createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("hex").slice(0, 16));
  assert.equal(lines.length, 0, "nothing said when it's good");
});

test("next: a path is kept; anything that could leave the app is dropped", () => {
  assert.equal(safeNext("/x"), "/x");
  assert.equal(safeNext("/a/b?c=1#d"), "/a/b?c=1#d");
  for (const n of ["//evil.example.com", "https://evil.example.com", "x", "", "/\\evil.example.com", "/x\ny", undefined, 7]) assert.equal(safeNext(n), undefined, JSON.stringify(n));
});

// ---------------------------------------------------------------- the route

let h: Harness;
let owner: Client;
let withRole: Client, noRole: Client;
let withRoleId = "";
const config = (): AppTicketsConfig => ({ apps: [APP, { name: "example-app", label: "Example app", url: "https://app.example.com" }], key: privateKey, kid: keyId(privateKey) });

/** Every console line the server writes while fn runs. */
async function logged<T>(fn: () => Promise<T>): Promise<{ out: T; lines: string[] }> {
  const lines: string[] = [];
  const kept = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  for (const k of Object.keys(kept) as (keyof typeof kept)[]) console[k] = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  try {
    return { out: await fn(), lines };
  } finally {
    Object.assign(console, kept);
  }
}

const open = async (who: Client | null, path: string) => {
  const r = await fetch(h.url + path, { redirect: "manual", headers: who?.cookie ? { cookie: who.cookie } : {} });
  return { status: r.status, headers: r.headers, text: await r.text() };
};
const hidden = (html: string, name: string) => new RegExp(`<input type="hidden" name="${name}" value="([^"]*)">`).exec(html)?.[1];

async function addPerson(email: string): Promise<{ c: Client; id: string }> {
  const r = await owner.post("/api/users", { email, name: email.split("@")[0], password: PASSWORD, role: "member" });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const c = new Client(h.url);
  assert.equal((await c.post("/api/login", { email, password: PASSWORD })).status, 200);
  return { c, id: r.json.user.id };
}

before(async () => {
  h = await startApp();
  useWorkRoles(h.app.db, { roles: ["Reviewer", "Approver"], newPeople: [] });
  useAppTickets(h.app.db, config());
  owner = await setupOwner(h);
  const a = await addPerson("person-a@example.com");
  const b = await addPerson("person-b@example.com");
  withRole = a.c;
  withRoleId = a.id;
  noRole = b.c;
  assert.equal((await owner.put(`/api/users/${a.id}/work-roles`, { workRoles: ["Approver", "Reviewer"] })).status, 200);
});
after(async () => {
  await h?.close();
});

test("signed out: sent to sign in, and back here after", async () => {
  const r = await open(null, "/api/apps/reports/open?next=%2Fstudies%2Fone");
  assert.equal(r.status, 302);
  const to = r.headers.get("location")!;
  const back = new URL(to, h.url).searchParams.get("back");
  assert.equal(new URL(to, h.url).pathname, "/");
  assert.equal(back, "/api/apps/reports/open?next=%2Fstudies%2Fone");
  assert.ok(backAllowed(back));
  const bare = await open(null, "/api/apps/reports/open?next=%2F%2Fevil.example.com");
  assert.equal(new URL(bare.headers.get("location")!, h.url).searchParams.get("back"), "/api/apps/reports/open", "an unsafe next is dropped here too");
});

test("no work role: 403, a plain page and no ticket", async () => {
  const r = await open(noRole, "/api/apps/reports/open");
  assert.equal(r.status, 403);
  assert.match(r.headers.get("content-type")!, /text\/html/);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.match(r.text, /You can&#39;t open Reports yet/);
  assert.match(r.text, /An admin can give you a role on the People page/);
  assert.ok(!/ticket|<form|<script/i.test(r.text), "no ticket, no form, no script");
});

test("an unknown app: 404", async () => {
  assert.equal((await open(withRole, "/api/apps/nothing-here/open")).status, 404);
  assert.equal((await open(withRole, "/api/apps/Bad_Name/open")).status, 404);
  assert.equal((await open(noRole, "/api/apps/nothing-here/open")).status, 404);
});

test("with a role: a page that posts a ticket that verifies to the app, and submits itself", async () => {
  const { out: r, lines } = await logged(() => open(withRole, "/api/apps/reports/open?next=%2Fx"));
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type")!, /^text\/html/);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(r.headers.get("location"), null);
  const csp = r.headers.get("content-security-policy")!;
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /form-action https:\/\/reports\.example\.com(;|$)/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /base-uri 'none'/);
  assert.ok(!csp.includes("unsafe-inline"), "no inline script or style but the hashed ones");
  // the one script is the one the CSP allows by its hash
  const script = /<script>([^<]*)<\/script>/.exec(r.text)![1];
  assert.ok(csp.includes(`'sha256-${createHash("sha256").update(script).digest("base64")}'`), "script-src has the script's hash");
  assert.match(r.text, /<form id="go" method="post" action="https:\/\/reports\.example\.com\/auth">/);
  assert.match(r.text, /<button type="submit">Continue to Reports<\/button>/, "a button in case the script doesn't run");

  const ticket = hidden(r.text, "ticket")!;
  const claims = verifyTicket(ticket, publicKey, { aud: "reports", iss: h.url });
  assert.equal(claims.sub, withRoleId);
  assert.equal(claims.handle, "person-a");
  assert.deepEqual(claims.roles, ["Reviewer", "Approver"], "the person's roles, in the list's order");
  assert.equal(claims.next, "/x");
  assert.equal(hidden(r.text, "next"), "/x");
  assert.deepEqual(Object.keys(claims), ["iss", "aud", "sub", "handle", "roles", "iat", "exp", "jti", "next"]);
  for (const l of lines) assert.ok(!l.includes(ticket) && !l.includes(ticket.split(".")[2]), `a log line with the ticket: ${l}`);

  // another key doesn't verify it
  assert.throws(() => verifyTicket(ticket, createPublicKey(generateKeyPairSync("ed25519").privateKey), { aud: "reports", iss: h.url }));
});

test("each ticket has its own jti; next is kept only when it's a path", async () => {
  const ticketOf = async (q: string) => {
    const r = await open(withRole, `/api/apps/reports/open${q}`);
    assert.equal(r.status, 200);
    return { claims: verifyTicket(hidden(r.text, "ticket")!, publicKey, { aud: "reports", iss: h.url }), next: hidden(r.text, "next") };
  };
  const one = await ticketOf("");
  const two = await ticketOf("");
  assert.notEqual(one.claims.jti, two.claims.jti);
  assert.ok(!("next" in one.claims) && one.next === undefined, "no next asked, none sent");
  for (const bad of ["//evil.example.com", "https://evil.example.com", "x", "/\\evil.example.com"]) {
    const t = await ticketOf(`?next=${encodeURIComponent(bad)}`);
    assert.ok(!("next" in t.claims), `dropped: ${bad}`);
    assert.equal(t.next, undefined);
  }
  const kept = await ticketOf(`?next=${encodeURIComponent('/a?b="c"&d=<e>')}`);
  assert.equal(kept.claims.next, '/a?b="c"&d=<e>');
  assert.equal(kept.next, "/a?b=&#34;c&#34;&#38;d=&#60;e&#62;", "escaped in the page");
  // the other app: its own audience and form
  const r = await open(withRole, "/api/apps/example-app/open");
  assert.match(r.text, /action="https:\/\/app\.example\.com\/auth"/);
  verifyTicket(hidden(r.text, "ticket")!, publicKey, { aud: "example-app", iss: h.url });
});

test("iss is the first address in CIRCLECHAT_PUBLIC_URL when it's set", async () => {
  const was = process.env.CIRCLECHAT_PUBLIC_URL;
  process.env.CIRCLECHAT_PUBLIC_URL = "https://chat.example.com,https://other.example.com";
  const h2 = await startApp();
  try {
    useWorkRoles(h2.app.db, { roles: ["Reviewer"], newPeople: ["Reviewer"] });
    useAppTickets(h2.app.db, config());
    // like a script signing in: no Origin, no cookie yet
    const setup = await fetch(h2.url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "person-d@example.com", name: "Person D", password: PASSWORD, workspace: "Acme" }) });
    assert.equal(setup.status, 200);
    const cookie = setup.headers.get("set-cookie")!.split(";")[0];
    const r = await fetch(h2.url + "/api/apps/reports/open", { headers: { cookie } });
    verifyTicket(hidden(await r.text(), "ticket")!, publicKey, { aud: "reports", iss: "https://chat.example.com" });
  } finally {
    if (was === undefined) delete process.env.CIRCLECHAT_PUBLIC_URL;
    else process.env.CIRCLECHAT_PUBLIC_URL = was;
    await h2.close();
  }
});

test("GET /api/state: the links for a person with a role, nothing for anyone else", async () => {
  assert.deepEqual((await withRole.get("/api/state")).json.appLinks, [
    { name: "reports", label: "Reports" },
    { name: "example-app", label: "Example app" },
  ]);
  assert.ok(!("appLinks" in (await noRole.get("/api/state")).json));
  assert.ok(!("appLinks" in (await new Client(h.url).get("/api/state")).json), "signed out");
  const state = JSON.stringify((await withRole.get("/api/state")).json);
  assert.ok(!state.includes("reports.example.com") && !state.includes("app.example.com"), "the apps' addresses aren't sent");
});

test("work roles off: nobody holds one, so 403 and no links", async () => {
  useWorkRoles(h.app.db, null);
  try {
    assert.equal((await open(withRole, "/api/apps/reports/open")).status, 403);
    assert.ok(!("appLinks" in (await withRole.get("/api/state")).json));
  } finally {
    useWorkRoles(h.app.db, { roles: ["Reviewer", "Approver"], newPeople: [] });
  }
});

test("off: the route answers 404 to everyone and no links show", async () => {
  useAppTickets(h.app.db, null);
  try {
    assert.equal(appTicketsOf(h.app.db), null);
    assert.equal((await open(withRole, "/api/apps/reports/open")).status, 404);
    assert.equal((await open(null, "/api/apps/reports/open")).status, 404);
    assert.ok(!("appLinks" in (await withRole.get("/api/state")).json));
  } finally {
    useAppTickets(h.app.db, config());
  }
});

test("a person gets at most 30 tickets a minute", async () => {
  const c = (await addPerson("person-c@example.com")).c;
  const id = (await c.get("/api/me")).json.user.id;
  assert.equal((await owner.put(`/api/users/${id}/work-roles`, { workRoles: ["Reviewer"] })).status, 200);
  for (let i = 0; i < 30; i++) assert.equal((await open(c, "/api/apps/reports/open")).status, 200, `ticket ${i + 1}`);
  const r = await open(c, "/api/apps/reports/open");
  assert.equal(r.status, 429);
  assert.ok(!/ticket/i.test(r.text));
  assert.equal((await open(withRole, "/api/apps/reports/open")).status, 200, "someone else still may");
});

// ---------------------------------------------------------------- back after sign-in (web)

test("back after sign-in: only an app's ticket route, once, and not when stale", () => {
  const box = new Map<string, string>();
  const store = { setItem: (k: string, v: string) => void box.set(k, v), getItem: (k: string) => box.get(k) ?? null, removeItem: (k: string) => void box.delete(k) };
  rememberBack("?back=" + encodeURIComponent("/api/apps/reports/open?next=%2Fx"), store, 1000);
  assert.equal(takeBack(store, 2000), "/api/apps/reports/open?next=%2Fx");
  assert.equal(takeBack(store, 2000), null, "once");
  for (const bad of ["https://evil.example.com", "//evil.example.com", "/settings", "/api/apps/reports/open/../../x", "/api/apps/Reports/open"]) {
    rememberBack("?back=" + encodeURIComponent(bad), store, 1000);
    assert.equal(takeBack(store, 2000), null, bad);
  }
  rememberBack("?back=" + encodeURIComponent("/api/apps/reports/open"), store, 1000);
  assert.equal(takeBack(store, 1000 + 16 * 60_000), null, "too old");
});
