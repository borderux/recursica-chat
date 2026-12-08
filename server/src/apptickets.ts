// SPDX-License-Identifier: AGPL-3.0-only
// Tickets for internal apps: a signed-in person who holds a work role opens an internal app (a site
// of the team's own, e.g. `reports`, on its own address) from the sidebar, and the app learns who they
// are from a short-lived ticket this server signs. The app checks the ticket with the public key and
// keeps its own session; it never sees this server's cookie.
//
// - The settings, both read once, at start (index.ts):
//     CIRCLECHAT_APP_TICKETS     JSON: [{ "name": "reports", "label": "Reports", "url": "https://reports.example.com" }]
//                                name: 1 to 32 of a-z 0-9 -, unique; label: 1 to 40 characters; url: an
//                                https origin with no path, query or fragment; 1 to 20 apps.
//     CIRCLECHAT_APP_TICKET_KEY  the path to an Ed25519 private key (PEM), a plain file others can't
//                                read or write. The key itself is never in a setting, nor in a log line.
//   Either unset: off, with no links and the route answering 404. Either one that can't be used logs one
//   line saying why, and the feature is off (fail closed).
// - GET /api/apps/:name/open?next=<path>, before the session check (api.ts):
//     off: 404. Signed out: 302 to the web app's sign-in (/?back=<this route>), which comes back here
//     after sign-in (web/src/signinback.ts). An unknown app: 404. No work role (and while work roles
//     are off, nobody holds one): 403. More than RATE tickets a minute for one person: 429. Otherwise
//     200: a page that POSTs `ticket` (and `next`) to <url>/auth and submits itself, with
//     Cache-Control: no-store and a strict CSP (its one script allowed by hash, form-action the app's
//     origin only). The ticket is only ever in that page's body: never in a URL, nor in a log line.
//     `next` is kept only when it starts with "/" and not "//" (and has no "\" or control character,
//     which browsers may read as "//"); otherwise it's dropped.
// - The ticket: compact JWS, base64url with no padding, each part compact UTF-8 JSON.
//     header  {"alg":"EdDSA","typ":"app-ticket","kid":<first 16 hex of sha256(public key SPKI DER)>}
//     payload {"iss":<this server's origin>,"aud":<app name>,"sub":<user id>,"handle":<username>,
//              "roles":[<work roles>],"iat":<unix s>,"exp":<iat+60>,"jti":<16 random bytes>,"next"?:<path>}
//     signature: Ed25519 over the ASCII of base64url(header) "." base64url(payload).
//   iss is the first address in CIRCLECHAT_PUBLIC_URL, or the request's own origin while that's unset.
// - The web app: GET /api/state carries `appLinks: [{ name, label }]` for a signed-in person who holds
//   a work role, and nothing for anyone else (web/src/ui/applinks.tsx draws them in the sidebar).
import { createHash, createPrivateKey, createPublicKey, randomBytes, sign, type KeyObject } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import type { Context, Hono } from "hono";
import type { DB } from "./db.ts";
import { rolesOfPerson } from "./workroles.ts";
import { personHandle } from "./profile.ts";
import { allowedOrigins } from "./origin.ts";
import { requestHost, requestIsHttps } from "./hosting.ts";

export interface InternalApp {
  name: string;
  label: string;
  /** the app's origin, e.g. https://reports.example.com */
  url: string;
}
export interface AppTicketsConfig {
  apps: InternalApp[];
  key: KeyObject;
  kid: string;
}

export const MAX_APPS = 20;
export const MAX_LABEL = 40;
export const TICKET_SECONDS = 60;
/** Tickets one person may get in a minute. */
export const RATE = 30;
const NAME = /^[a-z0-9-]{1,32}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

// ---------------------------------------------------------------- the settings

/** Checks CIRCLECHAT_APP_TICKETS' parsed JSON. Throws with the first problem found. */
export function parseAppTickets(raw: unknown): InternalApp[] {
  if (!Array.isArray(raw)) throw new Error("it must be a list of apps");
  if (raw.length < 1 || raw.length > MAX_APPS) throw new Error(`it needs 1 to ${MAX_APPS} apps, not ${raw.length}`);
  const seen = new Set<string>();
  return raw.map((a, i) => {
    const at = `app ${i + 1}`;
    if (!a || typeof a !== "object" || Array.isArray(a)) throw new Error(`${at} must be an object`);
    for (const k of Object.keys(a)) if (k !== "name" && k !== "label" && k !== "url") throw new Error(`${at} has an unknown field "${k}"`);
    const { name, label, url } = a as Record<string, unknown>;
    if (typeof name !== "string" || !NAME.test(name)) throw new Error(`${at}: "name" must be 1 to 32 of a-z, 0-9 and -`);
    if (seen.has(name)) throw new Error(`the name "${name}" is listed twice`);
    seen.add(name);
    if (typeof label !== "string" || !label.trim() || label.length > MAX_LABEL || label.trim() !== label || CONTROL.test(label))
      throw new Error(`${at}: "label" must be 1 to ${MAX_LABEL} characters, with no spaces at either end`);
    return { name, label, url: appOrigin(url, at) };
  });
}

/** An app's address: an https origin and nothing more. */
function appOrigin(url: unknown, at: string): string {
  let u: URL;
  try {
    u = new URL(String(url));
  } catch {
    throw new Error(`${at}: "url" isn't an address`);
  }
  if (typeof url !== "string" || u.protocol !== "https:") throw new Error(`${at}: "url" must start with https://`);
  if (u.username || u.password || u.search || u.hash || u.pathname !== "/" || !(url === u.origin || url === `${u.origin}/`))
    throw new Error(`${at}: "url" must be only the app's origin, such as https://reports.example.com, with no path or query`);
  return u.origin;
}

/** The key id: the first 16 hex characters of the SHA-256 of the public key's SPKI DER. */
export function keyId(key: KeyObject): string {
  const pub = key.type === "private" ? createPublicKey(key) : key;
  return createHash("sha256").update(pub.export({ type: "spki", format: "der" })).digest("hex").slice(0, 16);
}

/** The Ed25519 private key in this PEM file. Throws, without the file's contents, when it isn't one. */
export function readTicketKey(file: string): KeyObject {
  if (!existsSync(file)) throw new Error(`${file} doesn't exist`);
  const st = statSync(file);
  if (!st.isFile()) throw new Error(`${file} isn't a plain file`);
  if (st.mode & 0o006) throw new Error(`${file} must not be readable or writable by others`);
  let key: KeyObject;
  try {
    key = createPrivateKey(readFileSync(file));
  } catch {
    throw new Error(`${file} isn't a private key in PEM`); // never the parser's message: it could quote the file
  }
  if (key.asymmetricKeyType !== "ed25519") throw new Error(`${file} isn't an Ed25519 key`);
  return key;
}

/**
 * The app tickets settings, or null while off. Both unset: off, quietly. Anything that can't be used
 * logs one line saying why, and the feature is off.
 */
export function loadAppTickets(env: NodeJS.ProcessEnv = process.env, log: (line: string) => void = console.error): AppTicketsConfig | null {
  const list = (env.CIRCLECHAT_APP_TICKETS ?? "").trim();
  const file = (env.CIRCLECHAT_APP_TICKET_KEY ?? "").trim();
  if (!list && !file) return null;
  if (!list || !file) {
    log(`App tickets: ${list ? "CIRCLECHAT_APP_TICKET_KEY" : "CIRCLECHAT_APP_TICKETS"} isn't set, so app tickets are off.`);
    return null;
  }
  let apps: InternalApp[];
  try {
    let raw: unknown;
    try {
      raw = JSON.parse(list);
    } catch {
      throw new Error("it isn't JSON");
    }
    apps = parseAppTickets(raw);
  } catch (e) {
    log(`App tickets: CIRCLECHAT_APP_TICKETS can't be used, so app tickets are off: ${(e as Error).message}`);
    return null;
  }
  try {
    const key = readTicketKey(file);
    return { apps, key, kid: keyId(key) };
  } catch (e) {
    log(`App tickets: CIRCLECHAT_APP_TICKET_KEY can't be used, so app tickets are off: ${(e as Error).message}`);
    return null;
  }
}

const configs = new WeakMap<DB, { c: AppTicketsConfig | null }>();

/** This server's app tickets settings, or null when off: read from the environment the first time. */
export function appTicketsOf(db: DB): AppTicketsConfig | null {
  let held = configs.get(db);
  if (!held) {
    held = { c: loadAppTickets() };
    configs.set(db, held);
  }
  return held.c;
}

/**
 * Sets the settings directly, in place of the environment. null: off. Tests use it, and only this
 * way may an app's url be http: the setting itself takes https only.
 */
export function useAppTickets(db: DB, c: AppTicketsConfig | null): void {
  configs.set(db, { c });
}

// ---------------------------------------------------------------- what the web app learns

/** What GET /api/state gains: `appLinks` for a signed-in person who holds a work role, else nothing. */
export function appLinksField(db: DB, userId: string | undefined): { appLinks?: { name: string; label: string }[] } {
  const c = appTicketsOf(db);
  if (!c || !userId || !rolesOfPerson(db, userId).length) return {};
  return { appLinks: c.apps.map((a) => ({ name: a.name, label: a.label })) };
}

// ---------------------------------------------------------------- the ticket

const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64url");

/** `next` when it's a path on the app: starts with "/" and not "//", and has no "\" or control character. */
export function safeNext(next: unknown): string | undefined {
  if (typeof next !== "string" || !next.startsWith("/") || next.startsWith("//")) return undefined;
  if (next.includes("\\") || CONTROL.test(next) || next.length > 2048) return undefined;
  return next;
}

export interface TicketClaims {
  iss: string;
  aud: string;
  sub: string;
  handle: string;
  roles: string[];
  iat: number;
  exp: number;
  jti: string;
  next?: string;
}

/** A signed ticket for these claims. */
export function signTicket(c: Pick<AppTicketsConfig, "key" | "kid">, claims: TicketClaims): string {
  const head = b64(JSON.stringify({ alg: "EdDSA", typ: "app-ticket", kid: c.kid }));
  const body = b64(JSON.stringify(claims));
  const signed = `${head}.${body}`;
  return `${signed}.${b64(sign(null, Buffer.from(signed, "ascii"), c.key))}`;
}

// ---------------------------------------------------------------- the pages

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const SCRIPT = "document.getElementById('go').submit();";
const STYLE = "body{font:16px system-ui,sans-serif;margin:15vh auto;max-width:32em;padding:0 1em;color:#222}button{font:inherit;padding:.5em 1em}";
const hash = (s: string) => `'sha256-${createHash("sha256").update(s).digest("base64")}'`;
const SCRIPT_HASH = hash(SCRIPT);
const STYLE_HASH = hash(STYLE);

const page = (title: string, body: string, script = "") =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
  `<title>${esc(title)}</title><style>${STYLE}</style></head><body>${body}${script ? `<script>${script}</script>` : ""}</body></html>`;

/** Headers on every page this route answers. form-action: the app's origin on the ticket page, none otherwise. */
function pageHeaders(formAction: string | null): Record<string, string> {
  const csp = [
    "default-src 'none'",
    `style-src ${STYLE_HASH}`,
    ...(formAction ? [`script-src ${SCRIPT_HASH}`, `form-action ${formAction}`] : ["form-action 'none'"]),
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
  return {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": csp,
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
  };
}

const plain = (c: Context, status: 403 | 404 | 429, title: string, text: string) =>
  c.body(page(title, `<h1>${esc(title)}</h1><p>${esc(text)}</p><p><a href="/">Back to the chat</a></p>`), status, pageHeaders(null));

/** The page that takes the ticket to the app: a form that submits itself, with a button in case it doesn't. */
function ticketPage(app: InternalApp, ticket: string, next: string | undefined): string {
  const fields = `<input type="hidden" name="ticket" value="${esc(ticket)}">` + (next ? `<input type="hidden" name="next" value="${esc(next)}">` : "");
  return page(
    `Opening ${app.label}`,
    `<form id="go" method="post" action="${esc(`${app.url}/auth`)}">${fields}<p>Opening ${esc(app.label)}…</p><button type="submit">Continue to ${esc(app.label)}</button></form>`,
    SCRIPT,
  );
}

// ---------------------------------------------------------------- the route

/** Counts tickets per person in a sliding window (api.ts's FailureLimiter). */
interface Limiter {
  blocked(keys: string[]): number;
  fail(keys: string[]): void;
}

/**
 * GET /api/apps/:name/open. Registered before the session check, so a signed-out person is sent to
 * sign in rather than answered 401.
 */
export function registerAppTickets(
  api: Hono<any>,
  deps: { db: DB; sessionUser: (c: Context) => { id: string } | undefined; trustProxy: boolean; limiter: Limiter },
): void {
  const { db } = deps;
  appTicketsOf(db); // reads the settings now, so a bad one is logged at start
  const publicOrigin = allowedOrigins()?.[0] ?? null;
  const issuer = (c: Context) => {
    if (publicOrigin) return publicOrigin;
    const header = (n: string) => c.req.header(n);
    return `${requestIsHttps(c.req.url, header, deps.trustProxy) ? "https" : "http"}://${requestHost(c.req.url, header, deps.trustProxy)}`;
  };

  api.get("/api/apps/:name/open", (c) => {
    const cfg = appTicketsOf(db);
    if (!cfg) return c.notFound();
    const name = c.req.param("name");
    const next = safeNext(c.req.query("next"));
    const user = deps.sessionUser(c);
    if (!user) {
      if (!NAME.test(name)) return plain(c, 404, "No such app", "This server has no app by that name.");
      const back = `/api/apps/${name}/open${next ? `?next=${encodeURIComponent(next)}` : ""}`;
      return c.redirect(`/?back=${encodeURIComponent(back)}`, 302);
    }
    const app = cfg.apps.find((a) => a.name === name);
    if (!app) return plain(c, 404, "No such app", "This server has no app by that name.");
    const roles = rolesOfPerson(db, user.id);
    if (!roles.length)
      return plain(c, 403, `You can't open ${app.label} yet`, `${app.label} is for people with a role on the team, and you have none yet. An admin can give you a role on the People page.`);
    const keys = [`person:${user.id}`];
    if (deps.limiter.blocked(keys)) return plain(c, 429, "Too many tries", `You've opened ${app.label} many times in the last minute. Wait a minute and try again.`);
    deps.limiter.fail(keys);
    const iat = Math.floor(Date.now() / 1000);
    const ticket = signTicket(cfg, {
      iss: issuer(c),
      aud: app.name,
      sub: user.id,
      handle: personHandle(db, user.id) ?? "",
      roles,
      iat,
      exp: iat + TICKET_SECONDS,
      jti: randomBytes(16).toString("base64url"),
      ...(next ? { next } : {}),
    });
    return c.body(ticketPage(app, ticket, next), 200, pageHeaders(app.url));
  });
}
