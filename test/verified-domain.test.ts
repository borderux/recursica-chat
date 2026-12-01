// SPDX-License-Identifier: AGPL-3.0-only
// A person's Google-verified domain (server/src/verifieddomain.ts): recorded at each Google sign-in
// from the ID token's `hd`, none for a token without it, and shown to a service only, as
// `verifiedDomain` on the person's comments and answers, in its routes and on its socket. Never the
// email address, and never on people's routes or sockets. Against a fake Google; nothing in this file
// may reach the internet. Generic names only.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { GOOGLE } from "../server/src/google.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { domainOfClaim, verifiedDomainOf } from "../server/src/verifieddomain.ts";
import { deletePerson } from "../server/src/deleteperson.ts";
import { startApp, setupOwner, mockAgent, fakeServer, waitFor, Client, type Harness } from "./helpers.ts";
import { noOutsideNetwork, type NetworkGuard } from "./no-network.ts";

const CLIENT_ID = "example-client.apps.googleusercontent.com";
const PASSWORD = "example-password-5";
const now = () => Math.floor(Date.now() / 1000);

const dir = mkdtempSync(join(tmpdir(), "verified-domain-test-"));
const secretFile = join(dir, "client-secret");
writeFileSync(secretFile, "example-client-secret-value\n");
chmodSync(secretFile, 0o600);
// no CIRCLECHAT_GOOGLE_DOMAIN: any verified Google account of an owner or admin signs in, with or without hd
const env = { CIRCLECHAT_GOOGLE_CLIENT_ID: CLIENT_ID, CIRCLECHAT_GOOGLE_CLIENT_SECRET_FILE: secretFile, CIRCLECHAT_PUBLIC_URL: "https://chat.example.com" };

let h: Harness;
let owner: Client;
let guard: NetworkGuard;
let google: Awaited<ReturnType<typeof fakeServer>>;
const realGoogle = { ...GOOGLE };
const codes = new Map<string, { challenge: string; claims: Record<string, unknown> }>();
const jwt = (claims: object) => ["{}", JSON.stringify(claims)].map((p) => Buffer.from(p).toString("base64url")).join(".") + ".sig";
const ids: Record<string, string> = {};

before(async () => {
  guard = noOutsideNetwork();
  h = await startApp();
  owner = await setupOwner(h);
  for (const email of ["person-a@example.com", "person-b@example.com", "person-c@example.com"]) {
    const r = await owner.post("/api/users", { email, name: email.split("@")[0], password: PASSWORD, role: "admin" });
    assert.equal(r.status, 200);
    ids[email] = r.json.user.id;
  }
  google = await fakeServer((r) => {
    if (r.method !== "POST" || r.url !== "/token") return { status: 404 };
    const f = new URLSearchParams(String(r.body));
    const entry = codes.get(f.get("code") ?? "");
    codes.delete(f.get("code") ?? "");
    if (
      !entry ||
      createHash("sha256")
        .update(f.get("code_verifier") ?? "")
        .digest("base64url") !== entry.challenge
    )
      return { status: 400, body: { error: "invalid_grant" } };
    return { body: { id_token: jwt(entry.claims) } };
  });
  GOOGLE.tokenUrl = `${google.url}/token`;
  Object.assign(process.env, env);
});
after(async () => {
  for (const k of Object.keys(env)) delete process.env[k];
  Object.assign(GOOGLE, realGoogle);
  await google.close();
  await h.close();
  rmSync(dir, { recursive: true, force: true });
  guard.release();
  assert.deepEqual(guard.attempts, [], "nothing tried to reach the real Google");
});

const cookieOf = (r: Response, name: string) => (r.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).find((c) => c.startsWith(name + "="));

/** Signs in through the Google path with these claims; returns a client holding the session. */
async function googleSignIn(email: string, extra: Record<string, unknown>): Promise<Client> {
  const start = await fetch(`${h.url}/auth/google/start`, { redirect: "manual" });
  const p = new URL(start.headers.get("location")!).searchParams;
  const code = randomBytes(12).toString("base64url");
  codes.set(code, {
    challenge: p.get("code_challenge")!,
    claims: { iss: "https://accounts.google.com", aud: CLIENT_ID, exp: now() + 300, iat: now(), nonce: p.get("nonce"), email, email_verified: true, ...extra },
  });
  const r = await fetch(`${h.url}/auth/google/callback?${new URLSearchParams({ code, state: p.get("state")! })}`, {
    redirect: "manual",
    headers: { cookie: cookieOf(start, "cc_google_flow")! },
  });
  assert.equal(r.headers.get("location"), "/", `${email} signed in`);
  const c = new Client(h.url);
  c.cookie = cookieOf(r, "cc_session")!;
  assert.ok(c.cookie, "a session");
  return c;
}

const svcCall = (t: string) => async (method: string, path: string, body?: unknown) => {
  const r = await fetch(h.url + path, {
    method,
    headers: { authorization: `Bearer ${t}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  return { status: r.status, text, json: JSON.parse(text) };
};

async function listen(url: string, headers: Record<string, string>, sockets: WebSocket[]): Promise<any[]> {
  const ws = new WebSocket(url, { headers });
  sockets.push(ws);
  const events: any[] = [];
  ws.on("message", (d) => events.push(JSON.parse(String(d))));
  await new Promise((r, j) => {
    ws.on("open", r);
    ws.on("error", j);
  });
  return events;
}

const CHOICES = [
  { value: "go-ahead", label: "Go ahead" },
  { value: "stop", label: "Stop" },
];

test("the domain from a token's hd: lowercase host names only", () => {
  assert.equal(domainOfClaim("example.com"), "example.com");
  assert.equal(domainOfClaim(" Acme.TEST "), "acme.test");
  assert.equal(domainOfClaim("sub.acme.test"), "sub.acme.test");
  for (const bad of [undefined, null, "", "example", "person-a@example.com", "a..b", "-acme.test", "acme.test/", "acme test", 5, {}])
    assert.equal(domainOfClaim(bad), null, JSON.stringify(bad));
});

test("Google sign-in records the verified domain; a service sees it on a person's comment and answer, never the email", async () => {
  const sockets: WebSocket[] = [];
  try {
    const db = h.app.db;
    const a = await googleSignIn("person-a@example.com", { hd: "example.com", picture: undefined });
    const b = await googleSignIn("person-b@example.com", {}); // a personal account: verified, no hd
    const c = new Client(h.url); // never signs in with Google
    assert.equal((await c.post("/api/login", { email: "person-c@example.com", password: PASSWORD })).status, 200);

    const [aId, bId, cId] = ["person-a@example.com", "person-b@example.com", "person-c@example.com"].map((e) => ids[e]);
    const row = (uid: string) => db.prepare("SELECT * FROM user_verified_domains WHERE user_id = ?").get(uid) as any;
    assert.deepEqual(Object.keys(row(aId)).sort(), ["domain", "user_id", "verified_at"], "only the domain and when: no email");
    assert.equal(row(aId).domain, "example.com");
    assert.ok(Math.abs(row(aId).verified_at - Date.now()) < 60_000, "verified_at in ms");
    assert.equal(row(bId).domain, null, "a token without hd stores none");
    assert.equal(row(cId), undefined, "no Google sign-in, no row");

    // a chat with a driven agent, its task, and a question from the service
    const designer = await mockAgent(owner, "designer");
    serviceCommand(db, "service-create", ["example-service"]);
    serviceCommand(db, "service-drive", ["example-service", "designer"]);
    const token = serviceCommand(db, "service-token", ["example-service"]).stdout ?? "";
    const service = svcCall(token);
    const chat = (await a.post("/api/chats", { name: "acme launch", users: [bId, cId], agents: [designer.id] })).json.chat;
    const task = h.app.svc.createTask({ chatId: chat.id, title: "Draft the landing page", assigneeType: "agent", assigneeId: designer.id, createdBy: aId });

    const svcEvents = await listen(h.url.replace("http", "ws") + "/ws/service", { authorization: `Bearer ${token}` }, sockets);
    const peopleEvents = await listen(h.url.replace("http", "ws") + "/ws", { origin: h.url, cookie: b.cookie }, sockets);
    await waitFor(() => svcEvents.find((e) => e.type === "hello"), "the service's hello");

    const asked = await service("POST", `/api/service/tasks/${task.id}/comments`, { body: "Go ahead with the draft?", choices: CHOICES });
    assert.equal(asked.status, 201);
    assert.equal("verifiedDomain" in asked.json.comment.author, false, "never on an agent");
    const q = asked.json.comment;
    assert.equal((await a.post(`/api/tasks/${task.id}/comments/${q.id}/answer`, { choice: "go-ahead" })).status, 201);
    for (const [who, body] of [
      [a, "A note from a domain account"],
      [b, "A note from a personal account"],
      [c, "A note from a password account"],
    ] as const)
      assert.equal((await who.post(`/api/tasks/${task.id}/comments`, { body })).status, 201);

    // the service's route
    const got = await service("GET", `/api/service/tasks/${task.id}/comments`);
    assert.equal(got.status, 200);
    const list = got.json.comments as any[];
    const byBody = (body: string) => list.find((x) => x.body === body);
    assert.equal(list.find((x) => x.id === q.id).answer.by.verifiedDomain, "example.com", "on the answer's by");
    assert.deepEqual(
      list.find((x) => x.answerTo === q.id).author,
      { type: "user", id: aId, name: "person-a", handle: "person-a", verifiedDomain: "example.com" },
      "on the answer itself",
    );
    assert.equal(byBody("A note from a domain account").author.verifiedDomain, "example.com", "on a comment's author");
    assert.deepEqual(byBody("A note from a personal account").author, { type: "user", id: bId, name: "person-b", handle: "person-b" }, "absent: no hd");
    assert.deepEqual(
      byBody("A note from a password account").author,
      { type: "user", id: cId, name: "person-c", handle: "person-c" },
      "absent: no Google sign-in",
    );
    assert.equal(list.find((x) => x.id === q.id).author.verifiedDomain, undefined, "never on an agent");
    for (const email of ["person-a@example.com", "person-b@example.com", "person-c@example.com"])
      assert.equal(got.text.includes(email), false, `${email} never shows`);
    assert.equal(got.text.includes("@example.com"), false, "no address at all");

    // the service's socket: the same; a person's socket: never
    const svcComments = await waitFor(() => {
      const xs = svcEvents.filter((e) => e.type === "task_comment");
      return xs.length >= 5 ? xs : null;
    }, "the service's task_comment events");
    const answered = svcComments.find((e) => e.comment.id === q.id && e.comment.answer);
    assert.equal(answered.comment.answer.by.verifiedDomain, "example.com");
    assert.equal(svcComments.find((e) => e.comment.body === "A note from a domain account").comment.author.verifiedDomain, "example.com");
    assert.equal(JSON.stringify(svcEvents).includes("@example.com"), false, "no address on the service's socket");
    const peopleComments = await waitFor(() => {
      const xs = peopleEvents.filter((e) => e.type === "task_comment");
      return xs.length >= 5 ? xs : null;
    }, "a person's task_comment events");
    assert.equal(JSON.stringify(peopleComments).includes("verifiedDomain"), false, "people's socket never carries it");
    assert.equal(
      (await b.get(`/api/tasks/${task.id}/comments`)).json.comments.some((x: any) => JSON.stringify(x).includes("verifiedDomain")),
      false,
      "people's route never carries it",
    );
  } finally {
    for (const ws of sockets) ws.terminate();
  }
});

test("each Google sign-in replaces the domain: changed, then gone", async () => {
  const id = ids["person-a@example.com"];
  await googleSignIn("person-a@example.com", { hd: "acme.test" });
  assert.equal(verifiedDomainOf(h.app.db, id), "acme.test");
  await googleSignIn("person-a@example.com", {});
  assert.equal(verifiedDomainOf(h.app.db, id), null, "a token without hd clears it");
  assert.equal((h.app.db.prepare("SELECT COUNT(*) AS n FROM user_verified_domains WHERE user_id = ?").get(id) as any).n, 1, "one row per person");
});

test("the verified domain goes with the account", async () => {
  const db = h.app.db;
  const r = await owner.post("/api/users", { email: "person-d@example.com", name: "person-d", password: PASSWORD, role: "admin" });
  const id = r.json.user.id;
  await googleSignIn("person-d@example.com", { hd: "example.com" });
  assert.equal(verifiedDomainOf(db, id), "example.com");
  assert.equal((await owner.patch(`/api/users/${id}`, { role: "member" })).status, 200);
  assert.equal((await owner.post(`/api/users/${id}/deactivate`, {})).status, 200);
  const lines = deletePerson(db, "person-d@example.com");
  assert.match(lines[0], /verified domain/);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM user_verified_domains WHERE user_id = ?").get(id) as any).n, 0);
});
