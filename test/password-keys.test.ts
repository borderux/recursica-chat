// SPDX-License-Identifier: AGPL-3.0-only
// One-time password keys (server/src/passwordkeys.ts): the operator makes a key for one existing
// member; that person uses it once, on the sign-in page, to choose their own password.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, Client } from "./helpers.ts";
import { keyArgs, makePasswordKey, newKey, normalKey, usePasswordKey, USED_OR_EXPIRED } from "../server/src/passwordkeys.ts";
import { passwordRefusal } from "../server/src/google.ts";

const PASSWORD = "example-password-1";

async function setup() {
  const h = await startApp();
  const owner = await setupOwner(h);
  for (const [email, role] of [
    ["person-a@example.com", "member"],
    ["person-b@example.com", "admin"],
    ["person-c@example.com", "builder"],
  ])
    assert.equal((await owner.post("/api/users", { email, name: email.split("@")[0], password: PASSWORD, role })).status, 200);
  const idOf = (email: string) => (h.app.db.prepare("SELECT id FROM users WHERE email = ?").get(email) as any).id;
  return { h, owner, idOf };
}

const useKey = (h: { url: string }, key: string, password: string) => new Client(h.url).post("/api/password-key", { key, password });

test("a key sets the member's own password once, signs them in, and ends their other sessions", async () => {
  const { h, idOf } = await setup();
  try {
    const before = new Client(h.url);
    assert.equal((await before.post("/api/login", { email: "person-a@example.com", password: PASSWORD })).status, 200);
    const { key } = makePasswordKey(h.app.db, "Person-A@example.com");
    assert.match(key, /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){4}$/);

    const c = new Client(h.url);
    const r = await c.post("/api/password-key", { key: key.toLowerCase().replaceAll("-", " "), password: "chosen-password-1" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.user.email, "person-a@example.com");
    assert.equal((await c.get("/api/me")).status, 200, "signed in by the key");
    assert.equal((await before.get("/api/me")).status, 401, "the session from before ended");

    assert.equal((await new Client(h.url).post("/api/login", { email: "person-a@example.com", password: PASSWORD })).status, 401, "the old password is gone");
    assert.equal((await new Client(h.url).post("/api/login", { email: "person-a@example.com", password: "chosen-password-1" })).status, 200, "the chosen one works");

    const again = await useKey(h, key, "another-password-1");
    assert.equal(again.status, 400);
    assert.equal(again.json.error, USED_OR_EXPIRED, "a key works once");
    assert.equal((h.app.db.prepare("SELECT COUNT(*) AS n FROM password_keys WHERE user_id = ?").get(idOf("person-a@example.com")) as any).n, 0);
  } finally {
    await h.close();
  }
});

test("a key never makes an account, and is only for a member or a builder who isn't deactivated", async () => {
  const { h, owner, idOf } = await setup();
  try {
    assert.throws(() => makePasswordKey(h.app.db, "nobody@example.com"), /no account nobody@example.com: a key never makes one/);
    assert.throws(() => makePasswordKey(h.app.db, "tash@lumen.test"), /is an owner/);
    assert.throws(() => makePasswordKey(h.app.db, "person-b@example.com"), /is an admin/);
    assert.ok(makePasswordKey(h.app.db, "person-c@example.com").key, "a builder may have one");
    await owner.post(`/api/users/${idOf("person-a@example.com")}/deactivate`, {});
    assert.throws(() => makePasswordKey(h.app.db, "person-a@example.com"), /is deactivated: no key/);
    assert.equal((h.app.db.prepare("SELECT COUNT(*) AS n FROM users").get() as any).n, 4, "no account was made");
  } finally {
    await h.close();
  }
});

test("a key made, then its person deactivated or made an admin, sets nothing", async () => {
  const { h, owner, idOf } = await setup();
  try {
    const a = makePasswordKey(h.app.db, "person-a@example.com").key;
    await owner.post(`/api/users/${idOf("person-a@example.com")}/deactivate`, {});
    const r = await useKey(h, a, "chosen-password-1");
    assert.equal(r.status, 403);
    assert.match(r.json.error, /deactivated/);
    const c = makePasswordKey(h.app.db, "person-c@example.com").key;
    await owner.patch(`/api/users/${idOf("person-c@example.com")}`, { role: "admin" });
    assert.equal((await useKey(h, c, "chosen-password-1")).status, 403);
    assert.equal((await new Client(h.url).post("/api/login", { email: "person-c@example.com", password: PASSWORD })).status, 200, "the password stayed");
  } finally {
    await h.close();
  }
});

test("an expired key, a replaced key and a wrong key set nothing, and the same answer comes back for each", async () => {
  const { h, idOf } = await setup();
  try {
    const old = makePasswordKey(h.app.db, "person-a@example.com").key;
    const current = makePasswordKey(h.app.db, "person-a@example.com", 1).key;
    assert.equal((await useKey(h, old, "chosen-password-1")).json.error, USED_OR_EXPIRED, "a new key replaces the old one");
    h.app.db.prepare("UPDATE password_keys SET expires_at = ? WHERE user_id = ?").run(Date.now() - 1, idOf("person-a@example.com"));
    assert.equal((await useKey(h, current, "chosen-password-1")).json.error, USED_OR_EXPIRED, "an expired key");
    assert.equal((await useKey(h, newKey(), "chosen-password-1")).json.error, USED_OR_EXPIRED, "a key nobody made");
    assert.equal((await useKey(h, "not-a-key", "chosen-password-1")).json.error, USED_OR_EXPIRED);
    assert.equal((await new Client(h.url).post("/api/login", { email: "person-a@example.com", password: PASSWORD })).status, 200, "the password stayed");
  } finally {
    await h.close();
  }
});

test("a password too short keeps the key good for another try", async () => {
  const { h } = await setup();
  try {
    const { key } = makePasswordKey(h.app.db, "person-a@example.com");
    const short = await useKey(h, key, "short");
    assert.equal(short.status, 400);
    assert.match(short.json.error, /at least 8 characters/);
    assert.equal((await useKey(h, key, "chosen-password-1")).status, 200);
  } finally {
    await h.close();
  }
});

test("wrong keys are limited per address", async () => {
  const { h } = await setup();
  try {
    for (let i = 0; i < 20; i++) assert.equal((await useKey(h, newKey(), "chosen-password-1")).status, 400);
    const { key } = makePasswordKey(h.app.db, "person-a@example.com");
    const r = await useKey(h, key, "chosen-password-1");
    assert.equal(r.status, 429);
    assert.match(r.json.error, /Too many wrong tries/);
  } finally {
    await h.close();
  }
});

test("a key works only where its person may sign in with a password", async () => {
  const { h } = await setup();
  try {
    const { key } = makePasswordKey(h.app.db, "person-a@example.com");
    const off = usePasswordKey(h.app.db, key, "chosen-password-1", (role) => passwordRefusal(role, "off"));
    assert.deepEqual(off, { refused: "Password sign-in is off. Sign in with Google." });
    assert.equal((await new Client(h.url).post("/api/login", { email: "person-a@example.com", password: PASSWORD })).status, 200, "the password stayed");
    assert.equal((await useKey(h, key, "chosen-password-1")).status, 200, "and the key is still good where passwords are on");
  } finally {
    await h.close();
  }
});

test("keys: 20 characters of an alphabet with no look-alikes; typed forms read back; the CLI's arguments", () => {
  for (let i = 0; i < 200; i++) assert.match(newKey(), /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){4}$/);
  assert.equal(normalKey(" abcd efgh-jkmn pqrs-tvwx "), "ABCD-EFGH-JKMN-PQRS-TVWX");
  assert.equal(normalKey("OOOO-IIII-LLLL-0000-1111"), "0000-1111-1111-0000-1111");
  assert.equal(normalKey("ABCD-EFGH-JKMN-PQRS-TVWU"), null, "U is not in the alphabet");
  assert.equal(normalKey("ABCD"), null);
  assert.deepEqual(keyArgs(["person-a@example.com"]), { email: "person-a@example.com", hours: 24 });
  assert.deepEqual(keyArgs(["person-a@example.com", "--hours", "6"]), { email: "person-a@example.com", hours: 6 });
  assert.throws(() => keyArgs(["person-a@example.com", "--hours", "25"]), /--hours must be 1 to 24/);
  assert.throws(() => keyArgs([]), /usage/);
  assert.throws(() => keyArgs(["--hours", "2"]), /usage/);
});
