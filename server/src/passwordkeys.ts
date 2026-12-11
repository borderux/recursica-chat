// SPDX-License-Identifier: AGPL-3.0-only
// One-time password keys: a way for one person to choose their own password, without anyone else
// knowing it, on a server where nobody can sign up.
//
//   sudo node server/src/cli.ts password-key <email> [--hours N]   prints only the key
//
// - The operator makes a key for an account that already exists, and gives it to that person by a
//   way of their own choosing. The person opens the sign-in page, chooses "I have a one-time key",
//   and enters the key and a new password. The key then sets that account's password, signs the
//   person in, and is used up.
// - A key never makes an account. It belongs to one account, works once, and ends after N hours,
//   at most 24 (24 by default). A new key for the same account replaces the old one.
// - Only root may make one, like a CLI session: a key is a way in. Only a member or a builder may
//   have one: an owner or an admin sets a password some other way. A deactivated person can't
//   have one, nor use one.
// - A key is used only where the person may sign in with a password (CIRCLECHAT_PASSWORD_SIGNIN).
// - The server keeps only the key's SHA-256. The key goes to stdout and nowhere else.
// - Wrong keys are limited per address, like wrong passwords, so nobody can guess at speed. A key
//   has 100 random bits.
// - Using a key ends the account's other sessions.
import type { Hono } from "hono";
import { randomBytes } from "node:crypto";
import type { DB } from "./db.ts";
import { now } from "./db.ts";
import { hashPassword, sha256 } from "./crypto.ts";
import { isDeactivated } from "./deactivate.ts";

export const KEY_MAX_HOURS = 24;
const REFUSED_ROLES = new Set(["owner", "admin"]);
// Crockford's base32: no I, L, O or U, so a key read aloud or retyped has no look-alikes.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const KEY_CHARS = 20; // 100 bits

export const USED_OR_EXPIRED = "That key doesn't work. It may have expired or been used already: ask for a new one.";

const ready = new WeakSet<object>();
export function passwordKeyTables(db: DB): void {
  if (ready.has(db)) return;
  db.exec(
    `CREATE TABLE IF NOT EXISTS password_keys (key_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL);`,
  );
  ready.add(db);
}

/** A new key, as people see it: 20 characters in groups of 4, such as 7KQ2-M9XD-…. */
export function newKey(bytes: Buffer = randomBytes(KEY_CHARS)): string {
  let s = "";
  // 32 divides 256, so each byte's low 5 bits are an even pick of the alphabet
  for (let i = 0; i < KEY_CHARS; i++) s += ALPHABET[bytes[i] & 31];
  return s.match(/.{4}/g)!.join("-");
}

/** A key as typed, in the form it was made: case, spaces and dashes don't matter, nor O for 0 or I and L for 1. */
export function normalKey(typed: string): string | null {
  const s = String(typed ?? "")
    .toUpperCase()
    .replace(/[\s-]+/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
  if (s.length !== KEY_CHARS || [...s].some((ch) => !ALPHABET.includes(ch))) return null;
  return s.match(/.{4}/g)!.join("-");
}

/** Parses `<email> [--hours N]`. Throws with a message for the person at the keyboard. */
export function keyArgs(args: string[]): { email: string; hours: number } {
  const usage = "usage: cli.ts password-key <email> [--hours N]";
  const [email, flag, value, ...rest] = args;
  if (!email || email.startsWith("-") || rest.length) throw new Error(usage);
  let hours = KEY_MAX_HOURS;
  if (flag !== undefined) {
    if (flag !== "--hours" || value === undefined || !/^\d+$/.test(value)) throw new Error(usage);
    hours = Number(value);
    if (hours < 1 || hours > KEY_MAX_HOURS) throw new Error(`--hours must be 1 to ${KEY_MAX_HOURS}`);
  }
  return { email, hours };
}

/** Makes the account's one key, replacing any it had. Returns the key and when it ends. */
export function makePasswordKey(db: DB, email: string, hours = KEY_MAX_HOURS): { key: string; expiresAt: number } {
  if (!Number.isInteger(hours) || hours < 1 || hours > KEY_MAX_HOURS) throw new Error(`hours must be 1 to ${KEY_MAX_HOURS}`);
  passwordKeyTables(db);
  const u = db.prepare("SELECT id, role FROM users WHERE email = ?").get(email.toLowerCase()) as { id: string; role: string } | undefined;
  if (!u) throw new Error(`no account ${email.toLowerCase()}: a key never makes one`);
  if (REFUSED_ROLES.has(u.role)) throw new Error(`${email.toLowerCase()} is an ${u.role}: a key is only for a member or a builder`);
  if (isDeactivated(db, u.id)) throw new Error(`${email.toLowerCase()} is deactivated: no key`);
  const key = newKey();
  const expiresAt = now() + hours * 3600_000;
  db.prepare("DELETE FROM password_keys WHERE user_id = ?").run(u.id);
  db.prepare("INSERT INTO password_keys(key_hash, user_id, expires_at, created_at) VALUES(?,?,?,?)").run(sha256(key), u.id, expiresAt, now());
  return { key, expiresAt };
}

/** Uses a key: sets the account's password, ends its sessions and every key it had. Returns the account's id, or null. */
export function usePasswordKey(db: DB, typed: string, password: string, may: (role: string) => string | null): { userId: string } | { refused: string } | null {
  passwordKeyTables(db);
  const key = normalKey(typed);
  if (!key) return null;
  const row = db.prepare("SELECT k.user_id, k.expires_at, u.role FROM password_keys k JOIN users u ON u.id = k.user_id WHERE k.key_hash = ?").get(sha256(key)) as
    | { user_id: string; expires_at: number; role: string }
    | undefined;
  if (!row) return null;
  if (row.expires_at < now()) {
    db.prepare("DELETE FROM password_keys WHERE key_hash = ?").run(sha256(key));
    return null;
  }
  const refused = (REFUSED_ROLES.has(row.role) ? "This key can't set this account's password." : null) ?? may(row.role) ?? (isDeactivated(db, row.user_id) ? "This account is deactivated. Ask an admin to reactivate it." : null);
  if (refused) return { refused };
  if (String(password ?? "").length < 8) throw new KeyPasswordError("The password needs at least 8 characters.");
  db.exec("BEGIN");
  try {
    db.prepare("UPDATE users SET pass_hash = ? WHERE id = ?").run(hashPassword(String(password)), row.user_id);
    db.prepare("DELETE FROM password_keys WHERE user_id = ?").run(row.user_id);
    db.prepare("DELETE FROM sessions WHERE user_id = ?").run(row.user_id);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return { userId: row.user_id };
}

/** A password too short: the key stays good, so the person can try again. */
export class KeyPasswordError extends Error {}

export interface KeyRouteDeps {
  db: DB;
  limiter: { blocked(keys: string[]): number; fail(keys: string[]): void };
  clientIp: (c: any) => string;
  /** Why this role may not sign in with a password here, or null (CIRCLECHAT_PASSWORD_SIGNIN). */
  may: (role: string) => string | null;
  /** Signs the person in on this request (the session cookie), as every other way in does. */
  login: (c: any, userId: string) => void;
  userById: (userId: string) => unknown;
  error: (status: number, msg: string) => Error;
}

/** POST /api/password-key { key, password }. Register it before the session check: the person has none yet. */
export function registerPasswordKeys(api: Hono<any>, d: KeyRouteDeps): void {
  passwordKeyTables(d.db);
  api.post("/api/password-key", async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const keys = [`ip:${d.clientIp(c)}`];
    const wait = d.limiter.blocked(keys);
    if (wait) throw d.error(429, `Too many wrong tries. Wait ${Math.ceil(wait / 60_000)} minutes and try again.`);
    let r;
    try {
      r = usePasswordKey(d.db, String(b.key ?? ""), String(b.password ?? ""), d.may);
    } catch (e) {
      if (e instanceof KeyPasswordError) throw d.error(400, e.message);
      throw e;
    }
    if (!r) {
      d.limiter.fail(keys);
      throw d.error(400, USED_OR_EXPIRED);
    }
    if ("refused" in r) throw d.error(403, r.refused);
    d.login(c, r.userId);
    return c.json({ user: d.userById(r.userId) });
  });
}
