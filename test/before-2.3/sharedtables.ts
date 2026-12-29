// The database code as it was before CircleChat 2.3 was joined, unchanged. Only going-back.test.ts uses it.
// SPDX-License-Identifier: AGPL-3.0-only
// Two tables that upstream CircleChat has too, under the same names: files and task_comments. Each side
// made its own, with different columns. This file makes one table of each that three programs can all
// read: this server, the version of it from before this file, and upstream's code once it is merged.
//
// - It runs first when the database opens (db.ts openDb), before the schema. So the schema's own
//   statements, which make a table only when it's missing, find these, and upstream's indexes their columns.
// - files: this server's columns (task_id, agent_id, user_id) and upstream's (uploader_type,
//   uploader_id, mime, width, height), in one row. A trigger fills in the side an insert leaves out, so
//   every insert, of either side, gives a whole row.
// - files.message_id takes NULL (this server: a file on a task alone) and '' (upstream: an upload its
//   message hasn't named yet). It no longer points at messages: '' names no message. Upstream deletes
//   uploads left at '' for a day. A file on a task alone is NULL, so that never reaches it.
// - task_comments: this server's created_at, and upstream's ts as a column worked out from it.
//   Upstream's reads work. An insert that names ts fails: comments are added through taskcomments.ts.
//
// Going back needs no change to the database: the version from before this file reads and writes both
// tables as they are (test/shared-tables.test.ts runs its statements on them).
import type { DatabaseSync } from "node:sqlite";

const FILES = `(
  id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  message_id TEXT, task_id TEXT NOT NULL DEFAULT '',
  agent_id TEXT NOT NULL DEFAULT '', name TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, created_at INTEGER NOT NULL,
  user_id TEXT NOT NULL DEFAULT '',
  uploader_type TEXT NOT NULL DEFAULT '' CHECK (uploader_type IN ('','user','agent')), uploader_id TEXT NOT NULL DEFAULT '',
  mime TEXT NOT NULL DEFAULT '', width INTEGER, height INTEGER
)`;

/** A file's type by its name, for a row whose insert names none. */
const MIMES: [string, string][] = [
  ["txt", "text/plain"],
  ["md", "text/markdown"],
  ["csv", "text/csv"],
  ["json", "application/json"],
  ["vtt", "text/vtt"],
  ["css", "text/css"],
  ["pdf", "application/pdf"],
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["zip", "application/zip"],
];
const mimeOf = (name: string) => `CASE ${MIMES.map(([e, m]) => `WHEN ${name} LIKE '%.${e}' THEN '${m}'`).join(" ")} ELSE 'application/octet-stream' END`;

const FILES_FILL = `CREATE TRIGGER IF NOT EXISTS files_fill AFTER INSERT ON files BEGIN
  UPDATE files SET
    uploader_type = CASE WHEN NEW.uploader_type != '' THEN NEW.uploader_type WHEN NEW.user_id != '' THEN 'user' ELSE 'agent' END,
    uploader_id = CASE WHEN NEW.uploader_id != '' THEN NEW.uploader_id WHEN NEW.user_id != '' THEN NEW.user_id ELSE NEW.agent_id END,
    user_id = CASE WHEN NEW.user_id = '' AND NEW.uploader_type = 'user' THEN NEW.uploader_id ELSE NEW.user_id END,
    agent_id = CASE WHEN NEW.agent_id = '' AND NEW.uploader_type = 'agent' THEN NEW.uploader_id ELSE NEW.agent_id END,
    mime = CASE WHEN NEW.mime != '' THEN NEW.mime ELSE ${mimeOf("NEW.name")} END
  WHERE id = NEW.id;
END;`;

// table_xinfo, not table_info: it also lists a column worked out from another, such as ts
const columns = (db: DatabaseSync, table: string) => (db.prepare(`SELECT name FROM pragma_table_xinfo('${table}')`).all() as { name: string }[]).map((c) => c.name);

/** The files table. An older one, of any age, is rebuilt once with every row kept. */
export function sharedFiles(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS files ${FILES}`);
  if (!columns(db, "files").includes("uploader_type")) {
    // SQLite's way to change a column: foreign keys off around the rebuild, then on again
    const fk = (db.prepare("PRAGMA foreign_keys").get() as any)?.foreign_keys;
    db.exec("PRAGMA foreign_keys = OFF");
    try {
      db.exec("BEGIN IMMEDIATE");
      const cols = columns(db, "files");
      if (!cols.includes("uploader_type")) {
        const user = cols.includes("user_id") ? "user_id" : "''"; // a table from before people's uploads
        const count = (t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as any).n;
        db.exec(`CREATE TABLE files_new ${FILES};
INSERT INTO files_new(rowid, id, chat_id, message_id, task_id, agent_id, name, size, sha256, created_at, user_id, uploader_type, uploader_id, mime)
  SELECT rowid, id, chat_id, message_id, task_id, agent_id, name, size, sha256, created_at, ${user},
    CASE WHEN ${user} != '' THEN 'user' ELSE 'agent' END, CASE WHEN ${user} != '' THEN ${user} ELSE agent_id END, ${mimeOf("name")} FROM files;`);
        if (count("files_new") !== count("files")) throw new Error("the files table's rebuild lost a row, so it was undone");
        db.exec("DROP TABLE files; ALTER TABLE files_new RENAME TO files;");
      }
      db.exec("COMMIT");
    } catch (e) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw e;
    } finally {
      if (fk) db.exec("PRAGMA foreign_keys = ON");
    }
  }
  db.exec(`CREATE INDEX IF NOT EXISTS files_task ON files(task_id);
CREATE INDEX IF NOT EXISTS files_chat ON files(chat_id);
CREATE INDEX IF NOT EXISTS files_message ON files(message_id);
${FILES_FILL}`);
}

/** The task_comments table. taskcomments.ts adds the columns of questions and answers. An older table gains ts in place. */
export function sharedTaskComments(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS task_comments (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  author_type TEXT NOT NULL CHECK (author_type IN ('user','agent')), author_id TEXT NOT NULL,
  body TEXT NOT NULL, created_at INTEGER NOT NULL, deleted_at INTEGER, deleted_by TEXT NOT NULL DEFAULT '',
  ts INTEGER GENERATED ALWAYS AS (created_at) VIRTUAL
);`);
  if (!columns(db, "task_comments").includes("ts")) db.exec("ALTER TABLE task_comments ADD COLUMN ts INTEGER GENERATED ALWAYS AS (created_at) VIRTUAL");
  db.exec("CREATE INDEX IF NOT EXISTS task_comments_task ON task_comments(task_id, created_at)");
}

/** Both, before the schema (db.ts openDb). */
export function sharedTables(db: DatabaseSync): void {
  sharedFiles(db);
  sharedTaskComments(db);
}
