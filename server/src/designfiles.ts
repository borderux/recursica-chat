// SPDX-License-Identifier: AGPL-3.0-only
// Design files people upload (uploads.ts): a .zip, .json or .css, such as a design tool's theme export
// (a zip, or the .json and .css files it holds). On a message or a task like any upload, and as the
// answer to a question whose choice asks for files (taskcomments.ts, `file: true`).
//
// - A file is what its bytes say, never its name, checked on the server:
//   - .json: UTF-8 that parses as JSON;
//   - .css: UTF-8 text with no NUL byte;
//   - .zip: a zip read only by its table of contents, never unpacked here. Its entries are .json and
//     .css files alone, each at the top: no folder, no path (no "/", "\", "..", a drive or a leading
//     "."), no link, no encryption, no ZIP64, no name twice; at most 50 entries, 20 MB unpacked, and
//     100 times its size.
// - At most 5 MB a file.
// - Read only by the people and agents in the chat: an admin who isn't in it doesn't download one.
// - The server never parses a zip's files, and the web app never opens or shows any of these files: a
//   download is always an attachment (attachfiles.ts). Whoever reads them, such as an agent's service through
//   GET /api/service/files/:id, checks their contents itself.
import type { DB } from "./db.ts";

export const DESIGN = {
  fileBytes: 5 * 1024 * 1024,
  /** Files in one answer: one zip, or up to this many .json and .css files. */
  answerFiles: 8,
  zipEntries: 50,
  zipUnpackedBytes: 20 * 1024 * 1024,
  zipRatio: 100,
};

/** The design files' extensions. */
export const DESIGN_TYPES = ["zip", "json", "css"] as const;
export type DesignType = (typeof DESIGN_TYPES)[number];

const ext = (name: string) => (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? "").toLowerCase();
export const designType = (name: string): DesignType | undefined => (DESIGN_TYPES as readonly string[]).includes(ext(name)) ? (ext(name) as DesignType) : undefined;

/**
 * Checks a design file's bytes against its name. Returns "zip" or "text" (a .json or .css, whose text
 * is its own). `refuse` throws, with the reason a person reads.
 */
export function sniffDesign(name: string, data: Buffer, refuse: (msg: string) => never): "zip" | "text" {
  const t = designType(name);
  if (!t) return refuse(`Can't use ${name}: it isn't a .zip, .json or .css file`);
  if (!data.length) return refuse(`Can't use ${name}: it's empty`);
  if (data.length > DESIGN.fileBytes) return refuse(`Can't use ${name}: it's over ${DESIGN.fileBytes / 1024 / 1024} MB`);
  if (t === "zip") {
    if (data.length < 4 || data.readUInt32LE(0) !== 0x04034b50) return refuse(`Can't use ${name}: it isn't a zip, as its bytes show`);
    const why = zipRefusal(data);
    return why ? refuse(`Can't use ${name}: ${why}`) : "zip";
  }
  if (data.includes(0)) return refuse(`Can't use ${name}: it isn't text, it has a NUL byte as a binary file does`);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return refuse(`Can't use ${name}: it isn't UTF-8 text`);
  }
  if (t === "json") {
    try {
      JSON.parse(text.replace(/^﻿/, ""));
    } catch {
      return refuse(`Can't use ${name}: it isn't JSON, it doesn't parse`);
    }
  }
  return "text";
}

/**
 * Why a design zip is refused, read from its table of contents alone, or undefined. Stricter than
 * attachfiles.ts's checkZip, which takes agents' zips: no folders at all, and .json and .css entries only.
 */
export function zipRefusal(buf: Buffer): string | undefined {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) if (buf.readUInt32LE(i) === 0x06054b50) ((eocd = i), (i = -1));
  if (eocd < 0) return "the zip has no table of contents";
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOff = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOff === 0xffffffff) return "the zip is a ZIP64 archive, which is refused";
  if (!count) return "the zip is empty";
  if (count > DESIGN.zipEntries) return `the zip holds more than ${DESIGN.zipEntries} files`;
  if (cdOff + cdSize > eocd) return "the zip's table of contents is broken";
  let unpacked = 0;
  const seen = new Set<string>();
  for (let i = 0, p = cdOff; i < count; i++) {
    if (p + 46 > eocd || buf.readUInt32LE(p) !== 0x02014b50) return "the zip's table of contents is broken";
    const flags = buf.readUInt16LE(p + 8);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const mode = (buf.readUInt32LE(p + 38) >>> 16) & 0o170000;
    const n = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    if (!n || /[\\/\0]/.test(n) || /^[a-z]:/i.test(n) || n.startsWith("."))
      return `${n || "a file"} in the zip has a path: a zip of design files holds its files at the top, with no folders`;
    if (flags & 1) return `${n} in the zip is encrypted`;
    if (mode === 0o120000) return `${n} in the zip is a link`;
    if (size === 0xffffffff) return "the zip is a ZIP64 archive, which is refused";
    const e = designType(n);
    if (e !== "json" && e !== "css") return `${n} in the zip isn't a .json or .css file`;
    if (seen.has(n.toLowerCase())) return `the zip holds ${n} twice`;
    seen.add(n.toLowerCase());
    unpacked += size;
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  if (unpacked > DESIGN.zipUnpackedBytes) return `the zip unpacks to more than ${DESIGN.zipUnpackedBytes / 1024 / 1024} MB`;
  if (unpacked > buf.length * DESIGN.zipRatio) return `the zip unpacks to over ${DESIGN.zipRatio} times its size`;
  return undefined;
}

/**
 * A person's design upload is read only by the people and agents in its chat: an admin who isn't in
 * the chat doesn't download it, nor read its text.
 */
export const membersOnly = (r: { user_id?: string | null; name: string }): boolean => !!r.user_id && designType(r.name) !== undefined;

/**
 * The files of one answer, as their names say: one zip alone, or 1 to DESIGN.answerFiles .json and .css
 * files. Returns why not, or undefined.
 */
export function answerFilesRefusal(names: string[]): string | undefined {
  if (!names.length) return "choose the files to answer with";
  const types = names.map(designType);
  if (types.some((t) => t === undefined)) return "the answer takes .zip, .json and .css files only";
  if (types.includes("zip")) return names.length === 1 ? undefined : "answer with one zip, or with the .json and .css files, not both";
  return names.length > DESIGN.answerFiles ? `answer with at most ${DESIGN.answerFiles} files` : undefined;
}

// ---------------------------------------------------------------- a question answered with files
/** An answer's files, as the question's answer carries them (taskcomments.ts). */
export interface AnswerFile {
  id: string;
  name: string;
  size: number;
  sha256: string;
}

/**
 * The files a person answers a file choice with (`raw`, the request's `files`): ids of their own uploads
 * on this task: one zip, or 1 to DESIGN.answerFiles .json and .css files.
 * Returns the ids, or why not.
 */
export function answerFileIds(db: DB, taskId: string, userId: string, raw: unknown): string[] | { refusal: string } {
  if (!Array.isArray(raw) || !raw.every((x) => typeof x === "string") || !raw.length) return { refusal: "files must be a list of the ids of files you uploaded to this task" };
  const ids = [...new Set(raw as string[])];
  if (ids.length > DESIGN.answerFiles) return { refusal: `answer with at most ${DESIGN.answerFiles} files` };
  const rows = ids.map((i) => db.prepare("SELECT id, name, task_id, user_id FROM files WHERE id = ?").get(i) as any);
  if (rows.some((r) => !r || r.task_id !== taskId || r.user_id !== userId)) return { refusal: "answer with files you uploaded to this task" };
  const why = answerFilesRefusal(rows.map((r) => r.name));
  return why ? { refusal: why } : ids;
}

const storedIds = (raw: unknown): string[] => {
  try {
    const v = JSON.parse(String(raw ?? ""));
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
};

/** An answer's stored files (the answer_files column) as the API gives them; a file deleted since is left out. */
export function answerFilesJson(db: DB, raw: unknown): AnswerFile[] {
  return storedIds(raw)
    .map((i) => db.prepare("SELECT id, name, size, sha256 FROM files WHERE id = ?").get(i) as any)
    .filter(Boolean)
    .map((r) => ({ id: r.id, name: r.name, size: r.size, sha256: r.sha256 }));
}
