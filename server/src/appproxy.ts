// SPDX-License-Identifier: AGPL-3.0-only
// Internal apps: a small read-only web app that runs on this machine, on a loopback port, served at
// /apps/<name>/ to signed-in people who hold any work role. The app needs no sign-in of its own: the
// server checks the person, then forwards the request with who they are.
//
//   CIRCLECHAT_APPS=example-app=http://127.0.0.1:8001[,other-app=http://localhost:8002]
//
// - The setting: comma-separated `name=target`. A name is 1 to 40 of a-z, 0-9 and "-", once each. A
//   target is http on loopback (127.0.0.1, localhost or [::1]) with a port and no path, user,
//   query or fragment (one trailing "/" is allowed). Anything else stops the server at start, naming
//   the setting. Unset or empty: no apps, and /apps/* answers 404.
// - Who gets in: GET and HEAD only (anything else 405). A signed-in person, by the same session the
//   API reads (the cc_session cookie, or Authorization: Bearer). Signed out: a page request (one that
//   accepts text/html) is sent to the sign-in page, "/", and anything else gets 401 JSON. A
//   deactivated person's session gets 403. A person with no work role (workroles.ts; while work roles
//   are off nobody holds one) gets 403. An unknown name answers 404, after these checks, so the names
//   are never told to someone who can't open them.
// - The address: /apps/<name> redirects to /apps/<name>/. Any ".." segment in the path, after
//   decoding, is refused with 400. The rest of the path, and the query, go to the target as they came.
// - The request: Cookie, Authorization and every incoming x-circlechat-* header are taken out, and
//   so are hop-by-hop headers. The app gets x-circlechat-user-id, x-circlechat-user-handle (the
//   person's username) and x-circlechat-work-roles (the person's roles, each percent-encoded, then
//   comma-separated), and x-forwarded-prefix: /apps/<name>.
// - The answer: streamed back as it comes. Set-Cookie is dropped, x-content-type-options: nosniff is
//   added, and the rest goes through. A Location on the target's own origin (or relative to it) is
//   rewritten under /apps/<name>/; one to any other place is refused with 502, so the app can't send
//   people off the server. Nothing from the app for 30 seconds: 504 (or the answer is cut, once it
//   has started). The app not reachable: 502.
//
// The app's pages run on this server's origin, so serve only an app trusted like the server itself.
import { request, type IncomingMessage, type ServerResponse, type OutgoingHttpHeaders } from "node:http";
import type { DB } from "./db.ts";
import { isDeactivated, DEACTIVATED } from "./deactivate.ts";
import { rolesOfPerson } from "./workroles.ts";
import { personHandle } from "./profile.ts";

const SETTING = "CIRCLECHAT_APPS";
const NAME = /^[a-z0-9-]{1,40}$/;
const TARGET = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})\/?$/;
const ROUTE = /^\/apps(?:\/([^/?#]*))?(\/[^?#]*)?(\?[^#]*)?$/;
const TIMEOUT_MS = 30_000;

export interface AppTarget {
  /** the host to connect to: 127.0.0.1, localhost or ::1 */
  host: string;
  port: number;
  /** http://host:port, with [::1] in brackets */
  origin: string;
}

/** The apps from CIRCLECHAT_APPS, by name: empty when unset. A bad value throws, naming the setting. */
export function parseApps(env: NodeJS.ProcessEnv = process.env): Map<string, AppTarget> {
  const apps = new Map<string, AppTarget>();
  const raw = (env[SETTING] ?? "").trim();
  if (raw === "") return apps;
  for (const part of raw.split(",")) {
    const entry = part.trim();
    if (entry === "") throw new Error(`${SETTING}: has an empty entry; write name=http://127.0.0.1:<port>, comma-separated`);
    const eq = entry.indexOf("=");
    if (eq < 0) throw new Error(`${SETTING}: "${entry}" isn't name=http://127.0.0.1:<port>`);
    const name = entry.slice(0, eq).trim();
    const target = entry.slice(eq + 1).trim();
    if (!NAME.test(name)) throw new Error(`${SETTING}: the name "${name}" must be 1 to 40 of a-z, 0-9 and "-"`);
    if (apps.has(name)) throw new Error(`${SETTING}: the name "${name}" is there twice`);
    const m = TARGET.exec(target);
    if (!m) throw new Error(`${SETTING}: "${target}" for ${name} must be http://127.0.0.1:<port>, http://localhost:<port> or http://[::1]:<port>, with no path`);
    const port = Number(m[2]);
    if (port < 1 || port > 65535) throw new Error(`${SETTING}: the port in "${target}" for ${name} isn't a port`);
    apps.set(name, { host: m[1] === "[::1]" ? "::1" : m[1], port, origin: `http://${m[1]}:${port}` });
  }
  return apps;
}

// hop-by-hop headers (RFC 9110 7.6.1), never forwarded either way
const HOP = new Set(["connection", "keep-alive", "proxy-connection", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"]);

const plain = (res: ServerResponse, status: number, text: string, extra: OutgoingHttpHeaders = {}) =>
  void res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff", ...extra }).end(text);

/** The signed-in person's id, by the API's session (api.ts sessionUser), and whether they're deactivated. */
function sessionOf(db: DB, req: IncomingMessage): { userId: string; deactivated: boolean } | null {
  const cookie = /(?:^|;\s*)cc_session=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
  const t = cookie ?? req.headers.authorization?.replace(/^Bearer\s+/i, "");
  if (!t) return null;
  const s = db.prepare("SELECT user_id, expires_at FROM sessions WHERE token = ?").get(t) as { user_id: string; expires_at: number } | undefined;
  if (!s || s.expires_at < Date.now()) return null;
  return { userId: s.user_id, deactivated: isDeactivated(db, s.user_id) };
}

/** A path with a ".." segment once decoded, or one that can't be decoded: refused. */
function badPath(path: string): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return true;
  }
  return decoded.split(/[/\\]/).includes("..") || decoded.includes("\0");
}

/** The app's Location, under /apps/<name>/; null when it points anywhere but the app. */
export function rewriteLocation(location: string, name: string, t: AppTarget, upstreamPath: string): string | null {
  let u: URL;
  try {
    u = new URL(location, t.origin + upstreamPath);
  } catch {
    return null;
  }
  if (u.origin !== t.origin) return null;
  return `/apps/${name}${u.pathname}${u.search}${u.hash}`;
}

/**
 * The request handler for /apps and /apps/*. Reads the setting once, here, so a bad value stops the
 * server at start. The handler returns false for any other address.
 */
export function appProxy(db: DB, opts: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): (req: IncomingMessage, res: ServerResponse) => boolean {
  const apps = parseApps(opts.env);
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  return (req, res) => {
    const m = ROUTE.exec(req.url ?? "/");
    if (!m) return false;
    if (apps.size === 0) return plain(res, 404, "not found"), true;
    const method = req.method ?? "GET";
    if (method !== "GET" && method !== "HEAD") return plain(res, 405, "Only GET and HEAD.", { allow: "GET, HEAD" }), true;

    const s = sessionOf(db, req);
    if (!s) {
      if (/text\/html/i.test(String(req.headers.accept ?? ""))) return void res.writeHead(302, { location: "/" }).end(), true;
      res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: "Please sign in" }));
      return true;
    }
    if (s.deactivated) return plain(res, 403, DEACTIVATED), true;
    const roles = rolesOfPerson(db, s.userId);
    if (roles.length === 0) return plain(res, 403, "You need a role to open this app. An admin can give you one on the People page."), true;

    const [, name = "", rest, query = ""] = m;
    const t = apps.get(name);
    if (!t) return plain(res, 404, "No app by that name."), true;
    if (rest === undefined) return void res.writeHead(302, { location: `/apps/${name}/${query}` }).end(), true;
    if (badPath(rest)) return plain(res, 400, "That path isn't allowed."), true;

    const upstreamPath = rest + query;
    const headers: OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined || HOP.has(k) || k === "host" || k === "cookie" || k === "authorization" || k.startsWith("x-circlechat-") || k === "x-forwarded-prefix") continue;
      headers[k] = v;
    }
    headers.host = `${t.host === "::1" ? "[::1]" : t.host}:${t.port}`;
    headers["x-circlechat-user-id"] = s.userId;
    headers["x-circlechat-user-handle"] = personHandle(db, s.userId) ?? "";
    headers["x-circlechat-work-roles"] = roles.map(encodeURIComponent).join(",");
    headers["x-forwarded-prefix"] = `/apps/${name}`;

    const up = request({ host: t.host, port: t.port, method, path: upstreamPath, headers, timeout: timeoutMs }, (r: IncomingMessage) => {
      const out: OutgoingHttpHeaders = {};
      for (const [k, v] of Object.entries(r.headers)) {
        if (v === undefined || HOP.has(k) || k === "set-cookie") continue;
        out[k] = v;
      }
      if (r.headers.location !== undefined) {
        const loc = rewriteLocation(r.headers.location, name, t, upstreamPath);
        if (loc === null) {
          r.resume();
          return plain(res, 502, `The app ${name} tried to send you to another site.`);
        }
        out.location = loc;
      }
      out["x-content-type-options"] = "nosniff";
      res.writeHead(r.statusCode ?? 502, out);
      r.pipe(res);
      r.on("error", () => res.destroy());
    });
    // an answer already sent in full stays as it is; one cut short is cut off
    const fail = (status: number, text: string) => {
      if (res.writableEnded || res.destroyed) return;
      if (res.headersSent) return void res.destroy();
      plain(res, status, text);
    };
    up.on("timeout", () => {
      fail(504, `The app ${name} didn't answer in time.`);
      up.destroy();
    });
    up.on("error", () => fail(502, `The app ${name} isn't reachable.`));
    // the person went away: stop asking the app
    res.on("close", () => up.destroy());
    req.pipe(up);
    return true;
  };
}
