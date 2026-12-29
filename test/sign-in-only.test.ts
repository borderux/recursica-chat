// SPDX-License-Identifier: AGPL-3.0-only
// The ways into this server are the ones from before CircleChat 2.3. Its new ones (OAuth, invitations by
// mail, password links, personal API keys) are off in the code, also with a row for them in the database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner } from "./helpers.ts";

test("new ways to sign in: no provider, invitation, reset link or API key lets anyone in", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    for (const [m, p] of [
      ["GET", "/api/oauth/google/login"],
      ["GET", "/api/oauth/google/callback?code=x&state=y"],
      ["GET", "/api/auth/options"],
      ["POST", "/api/auth/forgot"],
      ["POST", "/api/auth/reset/x"],
      ["GET", "/api/invites"],
      ["POST", "/api/invites"],
      ["GET", "/api/keys"],
      ["POST", "/api/keys"],
      ["POST", "/api/users/x/reset-link"],
    ])
      assert.equal((await owner.req(m, p, m === "POST" ? {} : undefined)).status, 404, `${m} ${p}`);

    const user = h.app.db.prepare("SELECT id FROM users LIMIT 1").get() as any;
    const { createHash } = await import("node:crypto");
    const key = "cc_" + "a".repeat(40);
    const cols = (h.app.db.prepare("PRAGMA table_info(api_keys)").all() as any[]).map((c) => c.name);
    const hashCol = cols.find((c) => /hash/.test(c));
    assert.ok(hashCol, "the table of API keys is there, so this test means something");
    const row: Record<string, unknown> = { id: "k_1", user_id: user.id, name: "x", prefix: "cc_aaaa", [hashCol!]: createHash("sha256").update(key).digest("hex"), created_at: Date.now() };
    const use = Object.keys(row).filter((c) => cols.includes(c));
    h.app.db.prepare(`INSERT INTO api_keys(${use.join(", ")}) VALUES(${use.map(() => "?").join(", ")})`).run(...(use.map((c) => row[c]) as any[]));
    const r = await fetch(h.url + "/api/me", { headers: { authorization: `Bearer ${key}` } });
    assert.equal(r.status, 401);
    await r.arrayBuffer();
  } finally {
    await h.close();
  }
});

test("a deactivated person's open session ends, and their password no longer works", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const made = await owner.post("/api/users", { email: "person-a@example.com", name: "Person A", password: "correct horse battery", role: "member" });
    assert.equal(made.status, 200, JSON.stringify(made.json));
    const { Client } = await import("./helpers.ts");
    const a = new Client(h.url);
    assert.equal((await a.post("/api/login", { email: "person-a@example.com", password: "correct horse battery" })).status, 200);
    assert.equal((await a.get("/api/me")).status, 200);
    const uid = made.json.user?.id ?? (h.app.db.prepare("SELECT id FROM users WHERE email = 'person-a@example.com'").get() as any).id;
    assert.equal((await owner.post(`/api/users/${uid}/deactivate`)).status, 200);
    assert.equal((await a.get("/api/me")).status, 401);
    assert.notEqual((await a.post("/api/login", { email: "person-a@example.com", password: "correct horse battery" })).status, 200);
  } finally {
    await h.close();
  }
});
