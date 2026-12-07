// SPDX-License-Identifier: AGPL-3.0-only
// CIRCLECHAT_APPS (server/src/appproxy.ts): read-only internal apps on loopback, served at
// /apps/<name>/ to signed-in people who hold a work role. The setting and its checks; who gets in;
// what the app is sent (who the person is, never their cookie); what comes back (no cookies, no
// redirects off the app); the trailing slash, traversal, unknown names, timeouts. Generic names only.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { startApp, setupOwner, Client, type Harness } from "./helpers.ts";
import { appProxy, parseApps, rewriteLocation } from "../server/src/appproxy.ts";
import { useWorkRoles } from "../server/src/workroles.ts";
import { deactivate } from "../server/src/deactivate.ts";

const PASSWORD = "example-password-1";
const env = (v: string) => ({ CIRCLECHAT_APPS: v });

// ---------------------------------------------------------------- the setting

test("the setting: unset or empty is no apps", () => {
  assert.equal(parseApps({}).size, 0);
  assert.equal(parseApps(env("")).size, 0);
  assert.equal(parseApps(env("   ")).size, 0);
});

test("the setting: loopback targets with a port, by name", () => {
  const apps = parseApps(env(" example-app=http://127.0.0.1:8001 , acme-2=http://localhost:8002/,v6=http://[::1]:65535"));
  assert.deepEqual([...apps.keys()], ["example-app", "acme-2", "v6"]);
  assert.deepEqual(apps.get("example-app"), { host: "127.0.0.1", port: 8001, origin: "http://127.0.0.1:8001" });
  assert.deepEqual(apps.get("acme-2"), { host: "localhost", port: 8002, origin: "http://localhost:8002" });
  assert.deepEqual(apps.get("v6"), { host: "::1", port: 65535, origin: "http://[::1]:65535" });
  assert.ok(parseApps(env(`${"a".repeat(40)}=http://127.0.0.1:1`)).has("a".repeat(40)));
});

test("the setting: anything malformed stops the server, naming the setting", () => {
  const bad = [
    "example-app", // no target
    "=http://127.0.0.1:8001", // no name
    "Example=http://127.0.0.1:8001", // upper case
    "example_app=http://127.0.0.1:8001", // underscore
    `${"a".repeat(41)}=http://127.0.0.1:8001`, // too long
    "example-app=http://127.0.0.1:8001,example-app=http://127.0.0.1:8002", // twice
    "example-app=http://127.0.0.1:8001,", // empty entry
    "example-app=http://127.0.0.1", // no port
    "example-app=http://127.0.0.1:0",
    "example-app=http://127.0.0.1:70000",
    "example-app=https://127.0.0.1:8001", // not http
    "example-app=http://127.0.0.1:8001/data", // a path
    "example-app=http://127.0.0.1:8001/?x=1", // a query
    "example-app=http://person-a@127.0.0.1:8001", // a user
    "example-app=127.0.0.1:8001", // no scheme
  ];
  for (const v of bad) assert.throws(() => parseApps(env(v)), /^Error: CIRCLECHAT_APPS: /, v);
});

test("the setting: a target off loopback is refused", () => {
  for (const host of ["example.com", "10.0.0.5", "192.168.1.2", "0.0.0.0", "127.0.0.2", "[::]", "[::2]", "localhost.example.com", "127.0.0.1.example.com"])
    assert.throws(() => parseApps(env(`example-app=http://${host}:8001`)), /CIRCLECHAT_APPS: .* must be http:\/\/127\.0\.0\.1/, host);
});

test("Location: on the app's origin goes under /apps/<name>/; anywhere else is refused", () => {
  const t = parseApps(env("example-app=http://127.0.0.1:8001")).get("example-app")!;
  assert.equal(rewriteLocation("http://127.0.0.1:8001/tables?x=1", "example-app", t, "/"), "/apps/example-app/tables?x=1");
  assert.equal(rewriteLocation("/tables", "example-app", t, "/a/b"), "/apps/example-app/tables");
  assert.equal(rewriteLocation("c", "example-app", t, "/a/b"), "/apps/example-app/a/c");
  assert.equal(rewriteLocation("../../../x", "example-app", t, "/a/b"), "/apps/example-app/x");
  assert.equal(rewriteLocation("https://example.com/", "example-app", t, "/"), null);
  assert.equal(rewriteLocation("//example.com/x", "example-app", t, "/"), null);
  assert.equal(rewriteLocation("http://127.0.0.1:9999/", "example-app", t, "/"), null);
  assert.equal(rewriteLocation("http://localhost:8001/", "example-app", t, "/"), null);
});

// ---------------------------------------------------------------- the server

interface Seen {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return (server.address() as AddressInfo).port;
}

const close = (server: Server) =>
  new Promise<void>((r) => {
    server.closeAllConnections?.();
    server.close(() => r());
  });

/** A raw request, so the path goes exactly as written (fetch would tidy "..") and redirects aren't followed. */
function raw(base: string, method: string, path: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: Record<string, any>; body: string }> {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    const r = request({ host: u.hostname, port: u.port, method, path, headers }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    });
    r.on("error", reject);
    r.end();
  });
}

let h: Harness;
let appServer: Server;
let appPort = 0;
const seen: Seen[] = [];
let owner: Client;
let reader: { c: Client; id: string; cookie: string };
let noRole: { c: Client; id: string; cookie: string };

async function addPerson(email: string): Promise<{ c: Client; id: string; cookie: string }> {
  const r = await owner.post("/api/users", { email, name: email.split("@")[0], password: PASSWORD, role: "member" });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const c = new Client(h.url);
  assert.equal((await c.post("/api/login", { email, password: PASSWORD })).status, 200);
  return { c, id: r.json.user.id, cookie: c.cookie };
}

before(async () => {
  // the app: records each request, and answers by path
  appServer = createServer((req, res) => {
    seen.push({ method: req.method!, url: req.url!, headers: req.headers });
    const path = (req.url ?? "/").split("?")[0];
    if (path === "/cookie") return void res.writeHead(200, { "content-type": "text/plain", "set-cookie": "cc_session=from-the-app; Path=/" }).end("cookie");
    if (path === "/go-in") return void res.writeHead(302, { location: `http://127.0.0.1:${appPort}/inside?x=1` }).end();
    if (path === "/go-relative") return void res.writeHead(302, { location: "/elsewhere" }).end();
    if (path === "/go-out") return void res.writeHead(302, { location: "https://example.com/" }).end();
    res.writeHead(200, { "content-type": "application/json", "x-example": "kept" }).end(JSON.stringify({ url: req.url }));
  });
  appPort = await listen(appServer);
  // a port nothing listens on
  const gone = createServer();
  const gonePort = await listen(gone);
  await close(gone);

  process.env.CIRCLECHAT_APPS = `example-app=http://127.0.0.1:${appPort},gone-app=http://127.0.0.1:${gonePort}`;
  try {
    h = await startApp();
  } finally {
    delete process.env.CIRCLECHAT_APPS;
  }
  useWorkRoles(h.app.db, { roles: ["Reviewer", "Role A, B"], newPeople: [] });
  owner = await setupOwner(h);
  reader = await addPerson("person-a@example.com");
  noRole = await addPerson("person-b@example.com");
  const r = await owner.put(`/api/users/${reader.id}/work-roles`, { workRoles: ["Reviewer", "Role A, B"] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
});

after(async () => {
  await h?.close();
  if (appServer) await close(appServer);
});

test("signed out: a page is sent to sign in, anything else gets 401", async () => {
  const before = seen.length;
  const page = await raw(h.url, "GET", "/apps/example-app/", { accept: "text/html,application/xhtml+xml" });
  assert.equal(page.status, 302);
  assert.equal(page.headers.location, "/");
  const json = await raw(h.url, "GET", "/apps/example-app/data.json", { accept: "application/json" });
  assert.equal(json.status, 401);
  assert.deepEqual(JSON.parse(json.body), { error: "Please sign in" });
  const wrong = await raw(h.url, "GET", "/apps/example-app/", { cookie: "cc_session=not-a-session" });
  assert.equal(wrong.status, 401);
  // a signed-out person isn't told which apps exist
  assert.equal((await raw(h.url, "GET", "/apps/no-such-app/")).status, 401);
  assert.equal(seen.length, before, "the app never heard of them");
});

test("no work role: 403 with a plain reason", async () => {
  const before = seen.length;
  const r = await raw(h.url, "GET", "/apps/example-app/", { cookie: noRole.cookie });
  assert.equal(r.status, 403);
  assert.match(r.body, /You need a role to open this app/);
  assert.equal((await raw(h.url, "GET", "/apps/example-app/", { cookie: owner.cookie })).status, 403, "the owner has no role either");
  assert.equal(seen.length, before);
});

test("a role: proxied with who they are, without their cookie or any x-circlechat-* they sent", async () => {
  const r = await raw(h.url, "GET", "/apps/example-app/tables/orders?limit=5&q=a%20b", {
    cookie: reader.cookie,
    accept: "application/json",
    "x-circlechat-user-id": "u_someone-else",
    "x-circlechat-work-roles": "Admin",
    "x-circlechat-other": "1",
    "x-forwarded-prefix": "/elsewhere",
  });
  assert.equal(r.status, 200, r.body);
  assert.deepEqual(JSON.parse(r.body), { url: "/tables/orders?limit=5&q=a%20b" });
  assert.equal(r.headers["x-example"], "kept", "the app's own headers go through");
  assert.equal(r.headers["x-content-type-options"], "nosniff");
  const got = seen.at(-1)!;
  assert.equal(got.method, "GET");
  assert.equal(got.headers.cookie, undefined);
  assert.equal(got.headers.authorization, undefined);
  assert.equal(got.headers["x-circlechat-other"], undefined);
  assert.equal(got.headers["x-circlechat-user-id"], reader.id);
  assert.equal(got.headers["x-circlechat-user-handle"], "person-a");
  assert.equal(got.headers["x-circlechat-work-roles"], "Reviewer,Role%20A%2C%20B");
  assert.equal(got.headers["x-forwarded-prefix"], "/apps/example-app");
  assert.equal(got.headers.host, `127.0.0.1:${appPort}`);
  assert.equal(got.headers.accept, "application/json");
});

test("a role by an Authorization: Bearer session works too, and the header isn't forwarded", async () => {
  const token = reader.cookie.split("=")[1];
  const r = await raw(h.url, "GET", "/apps/example-app/", { authorization: `Bearer ${token}` });
  assert.equal(r.status, 200, r.body);
  assert.equal(seen.at(-1)!.headers.authorization, undefined);
});

test("HEAD goes through; POST and the rest are 405", async () => {
  const head = await raw(h.url, "HEAD", "/apps/example-app/", { cookie: reader.cookie });
  assert.equal(head.status, 200);
  assert.equal(seen.at(-1)!.method, "HEAD");
  const before = seen.length;
  for (const m of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
    const r = await raw(h.url, m, "/apps/example-app/", { cookie: reader.cookie });
    assert.equal(r.status, 405, m);
    assert.equal(r.headers.allow, "GET, HEAD");
  }
  assert.equal(seen.length, before, "the app never sees them");
});

test("/apps/<name> without the slash redirects to /apps/<name>/, keeping the query", async () => {
  const r = await raw(h.url, "GET", "/apps/example-app", { cookie: reader.cookie });
  assert.equal(r.status, 302);
  assert.equal(r.headers.location, "/apps/example-app/");
  const q = await raw(h.url, "GET", "/apps/example-app?x=1", { cookie: reader.cookie });
  assert.equal(q.headers.location, "/apps/example-app/?x=1");
});

test("a .. segment is refused, however it's written", async () => {
  const before = seen.length;
  for (const p of ["/apps/example-app/../../api/me", "/apps/example-app/a/%2e%2e/b", "/apps/example-app/%2E%2E%2Fx", "/apps/example-app/a/..%5c..%5cx", "/apps/example-app/..", "/apps/example-app/%zz"]) {
    const r = await raw(h.url, "GET", p, { cookie: reader.cookie });
    assert.equal(r.status, 400, p);
  }
  assert.equal(seen.length, before);
  // dots that aren't a segment are fine
  assert.equal((await raw(h.url, "GET", "/apps/example-app/a..b/.hidden", { cookie: reader.cookie })).status, 200);
});

test("the app's set-cookie is dropped", async () => {
  const r = await raw(h.url, "GET", "/apps/example-app/cookie", { cookie: reader.cookie });
  assert.equal(r.status, 200);
  assert.equal(r.body, "cookie");
  assert.equal(r.headers["set-cookie"], undefined);
  assert.equal(r.headers["x-content-type-options"], "nosniff");
});

test("redirects: on the app they stay under /apps/<name>/; off it, 502", async () => {
  const inside = await raw(h.url, "GET", "/apps/example-app/go-in", { cookie: reader.cookie });
  assert.equal(inside.status, 302);
  assert.equal(inside.headers.location, "/apps/example-app/inside?x=1");
  const rel = await raw(h.url, "GET", "/apps/example-app/go-relative", { cookie: reader.cookie });
  assert.equal(rel.headers.location, "/apps/example-app/elsewhere");
  const out = await raw(h.url, "GET", "/apps/example-app/go-out", { cookie: reader.cookie });
  assert.equal(out.status, 502);
  assert.equal(out.headers.location, undefined);
  assert.match(out.body, /another site/);
});

test("an unknown app is 404; one that isn't running is 502", async () => {
  for (const p of ["/apps/no-such-app/", "/apps/no-such-app", "/apps/", "/apps", "/apps/Example-App/"]) {
    const r = await raw(h.url, "GET", p, { cookie: reader.cookie });
    assert.equal(r.status, 404, p);
  }
  const down = await raw(h.url, "GET", "/apps/gone-app/", { cookie: reader.cookie });
  assert.equal(down.status, 502);
  assert.match(down.body, /gone-app isn't reachable/);
  // other addresses aren't the proxy's
  assert.notEqual((await raw(h.url, "GET", "/appsx", { cookie: reader.cookie })).status, 502);
});

test("a deactivated person is refused", async () => {
  const p = await addPerson("person-c@example.com");
  await owner.put(`/api/users/${p.id}/work-roles`, { workRoles: ["Reviewer"] });
  assert.equal((await raw(h.url, "GET", "/apps/example-app/", { cookie: p.cookie })).status, 200);
  const ownerId = (await owner.get("/api/me")).json.user.id;
  deactivate(h.app.db, h.app.bus, p.id, ownerId);
  assert.equal((await raw(h.url, "GET", "/apps/example-app/", { cookie: p.cookie })).status, 401, "their sessions ended");
  // a session that somehow remains lets them in nowhere
  h.app.db.prepare("INSERT INTO sessions(token, user_id, expires_at) VALUES(?,?,?)").run("left-over-session", p.id, Date.now() + 60_000);
  const r = await raw(h.url, "GET", "/apps/example-app/", { cookie: "cc_session=left-over-session" });
  assert.equal(r.status, 403);
  assert.match(r.body, /deactivated/);
});

test("unset: /apps/* is 404 for everyone", async () => {
  const server = createServer((req, res) => {
    if (!appProxy(h.app.db, { env: {} })(req, res)) res.writeHead(418).end();
  });
  const port = await listen(server);
  try {
    const base = `http://127.0.0.1:${port}`;
    assert.equal((await raw(base, "GET", "/apps/example-app/", { cookie: reader.cookie })).status, 404);
    assert.equal((await raw(base, "POST", "/apps/example-app/")).status, 404);
    assert.equal((await raw(base, "GET", "/other")).status, 418, "anything else isn't the proxy's");
  } finally {
    await close(server);
  }
});

test("an app that doesn't answer in time: 504", async () => {
  const slow = createServer(() => {}); // never answers
  const slowPort = await listen(slow);
  const proxy = appProxy(h.app.db, { env: env(`slow-app=http://127.0.0.1:${slowPort}`), timeoutMs: 200 });
  const server = createServer((req, res) => void proxy(req, res));
  const port = await listen(server);
  try {
    const r = await raw(`http://127.0.0.1:${port}`, "GET", "/apps/slow-app/", { cookie: reader.cookie });
    assert.equal(r.status, 504);
    assert.match(r.body, /slow-app didn't answer in time/);
  } finally {
    await close(server);
    await close(slow);
  }
});
