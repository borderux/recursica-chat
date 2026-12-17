// SPDX-License-Identifier: AGPL-3.0-only
// Images on a task: a PNG or JPEG a service attaches for the agent it drives, and the route that
// shows such a file as a picture. Every other file stays a download only (attachfiles.ts).
//
// - Attaching (a service): POST /api/service/tasks/:id/files { name, data }, data the file's bytes in
//   base64. Only .png and .jpg. The bytes decide, never the name or a Content-Type: a .png starts with
//   the PNG signature and its IHDR chunk, a .jpg with the JPEG start-of-image marker, and a name whose
//   bytes say otherwise is refused. At most 5 MB decoded. Bad base64 is refused, never guessed at.
//   The same route takes { name, text, markdown? } for a text file, as attachTaskText makes one.
// - The file is the agent's the task belongs to: the driven agent it's assigned to, or else the
//   driven agent that created it, as for a service's comment (taskcomments.ts). A task in no chat of
//   the service's, or archived, is 404; a task that is no driven agent's is 403; an agent no longer in
//   the task's chat is 409. Every refusal of the file itself is 400 with a plain reason.
// - Storage is attach_files's: the bytes in data/files/<id>, a files row on the task alone (no
//   message), the workspace's file space, and the same listing and deletion (DELETE
//   /api/service/files/:id). Nothing new in the database.
// - Showing (a person): GET /api/files/:id/image, with the download's access rule: anyone who sees
//   the file's chat. Only a file named .png or .jpg whose bytes are a PNG or a JPEG, whoever attached
//   it; anything else is 404 there. Served inline, its type from its bytes, with nosniff, a sandbox
//   CSP, same-origin CORP and a short private cache. A PNG or JPEG under nosniff shows as a picture or
//   not at all; it never runs.
// - SVG, HTML, JavaScript and every other type a browser runs stay out of TYPES (attachfiles.ts), so no
//   route stores or serves one.
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { now } from "./db.ts";
import type { Services } from "./services.ts";
import { drivenAgents, type ServiceAccount } from "./serviceaccounts.ts";
import { attachTaskText, ensureSpace, fileJson, FileRefusal, filesDir, fileTables, safeName, storeBlob, type StoredFile } from "./attachfiles.ts";

/** The largest image a service attaches, decoded. */
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
/** The largest request body the attach route reads: an image's base64, or a text file's JSON. */
const BODY_MAX_BYTES = 32 * 1024 * 1024;
const IMAGE_TYPES: Record<string, "image/png" | "image/jpeg"> = { png: "image/png", jpg: "image/jpeg" };
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

const fail = (msg: string): never => {
  throw new FileRefusal(msg);
};
const ext = (name: string) => (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? "").toLowerCase();

/** A PNG or a JPEG by its first bytes, or null for anything else. Never by a name or a Content-Type. */
export function pictureType(b: Uint8Array): "image/png" | "image/jpeg" | null {
  if (b.length >= 16 && PNG_SIGNATURE.every((x, i) => b[i] === x) && String.fromCharCode(b[12], b[13], b[14], b[15]) === "IHDR") return "image/png";
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  return null;
}

/**
 * A PNG's or a JPEG's width and height in pixels, from its header (the PNG's IHDR chunk, the JPEG's
 * start-of-frame marker), or null when the header can't be found. Nothing is decoded.
 */
export function pictureSize(b: Uint8Array): { width: number; height: number } | null {
  const buf = Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  const type = pictureType(buf);
  if (type === "image/png") return buf.length >= 24 ? { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) } : null;
  if (type !== "image/jpeg") return null;
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) return null;
    const m = buf[i + 1];
    if (m === 0xff) {
      i++; // fill byte
      continue;
    }
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd9)) {
      i += 2; // a marker with no length
      continue;
    }
    // a start of frame: SOF0 to SOF15, but for DHT (C4), JPG (C8) and DAC (CC)
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc)
      return i + 9 <= buf.length ? { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) } : null;
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}

/** Base64 to bytes, strictly: padding where it belongs, no other characters, at most `max` bytes. */
export function decodeBase64(raw: unknown, max: number): Buffer {
  if (typeof raw !== "string") fail("data is missing: the file's bytes, in base64");
  const limit = Math.ceil(max / 3) * 4;
  const mb = `${max / 1024 / 1024} MB`;
  if ((raw as string).length > limit * 2) fail(`the image is over ${mb}`);
  const s = (raw as string).replace(/\s+/g, "");
  if (!s) fail("data is empty");
  if (s.length > limit) fail(`the image is over ${mb}`);
  if (s.length % 4 || !BASE64.test(s)) fail("data is not base64");
  const out = Buffer.from(s, "base64");
  if (out.length > max) fail(`the image is over ${mb}`);
  return out;
}

/**
 * Attaches a PNG or JPEG to a task alone, with no message, as an agent's own: attachTaskText's
 * storage and space rules, for an image. The caller checks the task and the agent. Throws
 * FileRefusal for an image that can't be attached.
 */
export function attachTaskImage(deps: { db: DB; svc: Services; dataDir: string }, a: { chatId: string; taskId: string; agentId: string; name: unknown; data: unknown }): StoredFile {
  const { db, svc, dataDir } = deps;
  fileTables(db);
  const asked = String(a.name ?? "");
  const want = IMAGE_TYPES[ext(asked)];
  if (!want) fail(`"${asked.slice(0, 80)}": an image is a .png or .jpg file`);
  const name = safeName(a.name);
  if (IMAGE_TYPES[ext(name)] !== want) fail(`"${asked.slice(0, 80)}": an image is a .png or .jpg file`);
  const data = decodeBase64(a.data, IMAGE_MAX_BYTES);
  const got = pictureType(data);
  if (got !== want) fail(`${name}: its bytes are not a ${want === "image/png" ? "PNG" : "JPEG"}`);
  ensureSpace(db, data.length);
  const b = storeBlob(dataDir, data);
  db.prepare("INSERT INTO files(id, chat_id, message_id, task_id, agent_id, name, size, sha256, created_at) VALUES(?,?,?,?,?,?,?,?,?)").run(b.id, a.chatId, null, a.taskId, a.agentId, name, data.length, b.sha256, now());
  svc.updateTask(a.taskId, {}); // the task changed: views showing its files refresh
  return { id: b.id, name, size: data.length };
}

/** The response that shows a file as a picture, or 404 when it isn't a PNG or JPEG by name and bytes. */
export function imageResponse(c: any, dataDir: string, r: any) {
  const path = join(filesDir(dataDir), r.id);
  if (!IMAGE_TYPES[ext(r.name)] || !existsSync(path)) return c.json({ error: "no such image" }, 404);
  const data = readFileSync(path);
  const type = pictureType(data);
  if (!type) return c.json({ error: "no such image" }, 404);
  const ascii = r.name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return c.body(data, 200, {
    "content-type": type,
    "content-disposition": `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(r.name)}`,
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    "cache-control": "private, max-age=300",
    "cross-origin-resource-policy": "same-origin",
  });
}

/** GET /api/files/:id/image, for people. Register it after the session check. */
export function registerFileImages(api: Hono<any>, db: DB, dataDir: string, sees: (user: any, chatId: string) => boolean): void {
  fileTables(db);
  api.get("/api/files/:id/image", (c) => {
    const r = db.prepare("SELECT * FROM files WHERE id = ?").get(c.req.param("id")) as any;
    if (!r || !sees(c.get("user"), r.chat_id)) return c.json({ error: "no such file" }, 404);
    return imageResponse(c, dataDir, r);
  });
}

/**
 * POST /api/service/tasks/:id/files, for a task in a chat the service drives (chatIds: the chats its
 * agents are in, drivenagents.ts): an image with `data`, or a text file with `text`.
 */
export function registerServiceTaskFiles(api: Hono<any>, app: App, chatIds: (serviceId: string) => Set<string>): void {
  const { db, svc } = app;
  const deps = { db, svc, dataDir: app.cfg.dataDir };
  api.post(
    "/api/service/tasks/:id/files",
    bodyLimit({ maxSize: BODY_MAX_BYTES, onError: (c) => c.json({ error: `the body is over ${BODY_MAX_BYTES / 1024 / 1024} MB` }, 400) }),
    async (c) => {
      let b: any;
      try {
        b = await c.req.json();
      } catch {
        return c.json({ error: "the body must be JSON" }, 400);
      }
      if (!b || typeof b !== "object") return c.json({ error: "the body must be a JSON object" }, 400);
      const s = (c as any).get("service") as ServiceAccount;
      const t = svc.task(c.req.param("id"));
      if (!t || t.archivedAt || !chatIds(s.id).has(t.chatId)) return c.json({ error: "no such task" }, 404);
      const driven = drivenAgents(db, s.id);
      const a = (t.assigneeType === "agent" && driven.find((x) => x.id === t.assigneeId)) || driven.find((x) => x.id === t.createdBy);
      if (!a) return c.json({ error: `${s.name} may attach files only to the tasks of the agents it drives` }, 403);
      if (!svc.isMember(t.chatId, "agent", a.id)) return c.json({ error: `@${a.handle} isn't in that task's chat` }, 409);
      const hasData = b.data !== undefined;
      const hasText = b.text !== undefined;
      if (hasData === hasText) return c.json({ error: "give data (an image's bytes in base64) or text: one of the two" }, 400);
      let stored: StoredFile[];
      try {
        const at = { chatId: t.chatId, taskId: t.id, agentId: a.id, name: b.name };
        if (hasData) stored = [attachTaskImage(deps, { ...at, data: b.data })];
        else if (typeof b.text !== "string") return c.json({ error: "text is the file's text, as a string" }, 400);
        else stored = attachTaskText(deps, { ...at, text: b.text, markdown: b.markdown === true });
      } catch (e) {
        if (e instanceof FileRefusal) return c.json({ error: e.message }, 400);
        throw e;
      }
      return c.json({ files: stored.map((f) => fileJson(db.prepare("SELECT * FROM files WHERE id = ?").get(f.id))) });
    },
  );
}
