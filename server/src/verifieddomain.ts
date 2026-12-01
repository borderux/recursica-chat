// SPDX-License-Identifier: AGPL-3.0-only
// A person's Google-verified domain, for the services that drive agents: whether the person who
// answered a question or wrote a comment signed in with Google as an account of a Workspace domain,
// without the service ever learning their email address.
//
// - Storage: one table of its own, never upstream's: user_verified_domains, one row per person who
//   has signed in with Google. `domain` is the ID token's `hd` claim (the account's Google Workspace
//   domain), lowercase, or NULL when the token has none (a personal Google account: its address is
//   verified, but it is no organization's domain). `verified_at` is when (ms). Each Google sign-in
//   writes the row again, so a domain that changes or goes away is followed. A person who never signs
//   in with Google has no row. The row goes with the account (ON DELETE CASCADE, and deleteperson.ts).
// - Nothing else is kept: never the email address, nor any other claim.
// - Shown to services only, as `verifiedDomain` on a comment's `author` and on a question's
//   `answer.by`, in the service's comment routes and the `task_comment` events on its socket
//   (taskcomments.ts, drivenagents.ts). Absent when the person has none, and never on an agent.
//   People's routes and sockets never carry it.
import type { Db as DB } from "./profile.ts";

// a host name: labels of a-z, 0-9 and "-", at least two of them, at most 253 characters
const DOMAIN = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

const ready = new WeakSet<object>();
/** Creates the table once per database. */
export function verifiedDomainTables(db: DB): void {
  if (ready.has(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS user_verified_domains (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    domain TEXT,
    verified_at INTEGER NOT NULL
  );`);
  ready.add(db);
}

/** The domain from an ID token's `hd` claim, lowercase, or null when there is none or it isn't a host name. */
export function domainOfClaim(hd: unknown): string | null {
  if (typeof hd !== "string") return null;
  const d = hd.trim().toLowerCase();
  return DOMAIN.test(d) ? d : null;
}

/** Records a Google sign-in's verified domain (or none) for the person, replacing what was there. */
export function recordVerifiedDomain(db: DB, userId: string, hd: unknown, at = Date.now()): void {
  verifiedDomainTables(db);
  db.prepare(
    "INSERT INTO user_verified_domains(user_id, domain, verified_at) VALUES(?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET domain = excluded.domain, verified_at = excluded.verified_at",
  ).run(userId, domainOfClaim(hd), at);
}

/** The person's verified domain, or null. */
export function verifiedDomainOf(db: DB, userId: string): string | null {
  verifiedDomainTables(db);
  return ((db.prepare("SELECT domain FROM user_verified_domains WHERE user_id = ?").get(userId) as any)?.domain as string | null) ?? null;
}

type Who = { type: string; id: string };
const withDomain = <T extends Who>(db: DB, who: T): T => {
  if (who.type !== "user") return who;
  const d = verifiedDomainOf(db, who.id);
  return d ? { ...who, verifiedDomain: d } : who;
};

/**
 * A comment as a service sees it: `verifiedDomain` on its author, and on its answer's `by`, for a
 * person who has one. A copy: the comment given is left as it was, for people's routes and sockets.
 */
export function forService<C extends { author: Who; answer?: { by: Who } | null }>(db: DB, comment: C): C {
  if (!comment || typeof comment !== "object" || !comment.author) return comment;
  return {
    ...comment,
    author: withDomain(db, comment.author),
    ...(comment.answer ? { answer: { ...comment.answer, by: withDomain(db, comment.answer.by) } } : {}),
  };
}
