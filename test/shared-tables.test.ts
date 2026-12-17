// SPDX-License-Identifier: AGPL-3.0-only
// The files and task_comments tables (server/src/sharedtables.ts), which upstream has too: an older
// database brought up to date with every row kept; the version from before, put back, works on the
// result with no change to it; and upstream's own schema and statements run on both tables.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "../server/src/db.ts";

/** Both tables as the version from before sharedtables.ts made them. */
const BEFORE = `
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  message_id TEXT REFERENCES messages(id) ON DELETE CASCADE, task_id TEXT NOT NULL DEFAULT '',
  agent_id TEXT NOT NULL DEFAULT '', name TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS files_task ON files(task_id);
CREATE INDEX IF NOT EXISTS files_chat ON files(chat_id);`;
const BEFORE_USER = "ALTER TABLE files ADD COLUMN user_id TEXT NOT NULL DEFAULT ''";
const BEFORE_COMMENTS = `CREATE TABLE IF NOT EXISTS task_comments (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  author_type TEXT NOT NULL CHECK (author_type IN ('user','agent')),
  author_id TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER,
  deleted_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS task_comments_task ON task_comments(task_id, created_at);`;
/** The inserts that version makes: an agent's file, a person's upload, a comment. */
const OLD_AGENT = "INSERT INTO files(id, chat_id, message_id, task_id, agent_id, name, size, sha256, created_at) VALUES(?,?,?,?,?,?,?,?,?)";
const OLD_USER = "INSERT INTO files(id, chat_id, message_id, task_id, agent_id, name, size, sha256, created_at, user_id) VALUES(?,?,?,?,?,?,?,?,?,?)";
const OLD_COMMENT = "INSERT INTO task_comments(id, task_id, author_type, author_id, body, created_at) VALUES(?,?,?,?,?,?)";

function inDir(fn: (path: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "cc-test-"));
  try {
    fn(join(dir, "circlechat.db"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
/** A database with a chat, a message and a task, and the two tables as `tables` makes them. */
function older(path: string, tables: string[]): DatabaseSync {
  const db = openDb(path);
  db.exec("DROP TABLE files; DROP TABLE task_comments;");
  for (const t of tables) db.exec(t);
  db.exec(`INSERT INTO chats(id, kind, name, created_at) VALUES('c_1', 'group', 'Landing page', 1);
INSERT INTO messages(id, chat_id, author_type, author_id, kind, body, ts) VALUES('m_1', 'c_1', 'user', 'u_1', 'text', 'Here', 2);
INSERT INTO tasks(id, chat_id, title, created_at, updated_at) VALUES('t_1', 'c_1', 'Draft the landing page', 1, 1);`);
  return db;
}
const file = (db: DatabaseSync, id: string) => ({ ...(db.prepare("SELECT * FROM files WHERE id = ?").get(id) as any) });
const shape = (db: DatabaseSync) => JSON.stringify(db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY name").all());

test("an older database: every row kept, and each file gains who uploaded it and its type", () =>
  inDir((path) => {
    const old = older(path, [BEFORE, BEFORE_USER, BEFORE_COMMENTS]);
    old.prepare(OLD_AGENT).run("f_1", "c_1", null, "t_1", "a_1", "notes.md", 3, "abc", 10);
    old.prepare(OLD_USER).run("f_2", "c_1", "m_1", "", "", "Week plan.PDF", 4, "def", 11, "u_1");
    old.prepare(OLD_COMMENT).run("tcm_1", "t_1", "user", "u_1", "Use the blue palette.", 12);
    old.close();

    const db = openDb(path);
    assert.deepEqual(file(db, "f_1"), { id: "f_1", chat_id: "c_1", message_id: null, task_id: "t_1", agent_id: "a_1", name: "notes.md", size: 3, sha256: "abc", created_at: 10, user_id: "", uploader_type: "agent", uploader_id: "a_1", mime: "text/markdown", width: null, height: null });
    const up = file(db, "f_2");
    assert.deepEqual([up.message_id, up.agent_id, up.user_id, up.uploader_type, up.uploader_id, up.mime], ["m_1", "", "u_1", "user", "u_1", "application/pdf"]);
    assert.deepEqual({ ...(db.prepare("SELECT body, created_at, ts FROM task_comments").get() as any) }, { body: "Use the blue palette.", created_at: 12, ts: 12 });
    assert.equal((db.prepare("PRAGMA foreign_keys").get() as any).foreign_keys, 1);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    const made = shape(db);
    db.close();

    const again = openDb(path);
    assert.equal(shape(again), made, "opening it again changes nothing");
    assert.equal((again.prepare("SELECT COUNT(*) AS n FROM files").get() as any).n, 2);
    again.close();
  }));

test("a files table from before people's uploads, and from before files on a task alone, comes along too", () =>
  inDir((path) => {
    const old = older(path, [BEFORE.replace("message_id TEXT REFERENCES", "message_id TEXT NOT NULL REFERENCES"), BEFORE_COMMENTS]);
    old.prepare(OLD_AGENT).run("f_1", "c_1", "m_1", "", "a_1", "a.zip", 3, "abc", 10);
    old.close();
    const db = openDb(path);
    const f = file(db, "f_1");
    assert.deepEqual([f.message_id, f.agent_id, f.user_id, f.uploader_type, f.uploader_id, f.mime], ["m_1", "a_1", "", "agent", "a_1", "application/zip"]);
    db.close();
  }));

test("a rebuild that fails leaves the older table as it was", () =>
  inDir((path) => {
    const old = older(path, [BEFORE, BEFORE_COMMENTS]);
    old.prepare(OLD_AGENT).run("f_1", "c_1", "m_1", "", "a_1", "a.txt", 3, "abc", 10);
    old.exec("CREATE TABLE files_new (x TEXT)"); // in the rebuild's way
    old.close();
    assert.throws(() => openDb(path), /files_new/);
    const db = new DatabaseSync(path);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM files").get() as any).n, 1);
    db.exec("DROP TABLE files_new");
    db.close();
    const ok = openDb(path);
    assert.equal(file(ok, "f_1").uploader_id, "a_1");
    ok.close();
  }));

test("going back: the version from before reads and writes the new tables as they are, and nothing is lost on the way forward again", () =>
  inDir((path) => {
    const db = older(path, [BEFORE, BEFORE_USER, BEFORE_COMMENTS]);
    db.prepare(OLD_USER).run("f_1", "c_1", "m_1", "", "", "shot.png", 3, "abc", 10, "u_1");
    db.close();
    openDb(path).close();

    // that version's start: its table code, as it ran, on the new tables
    const back = new DatabaseSync(path);
    back.exec("PRAGMA foreign_keys = ON");
    back.exec(BEFORE);
    back.exec(BEFORE_COMMENTS);
    const info = (t: string) => back.prepare(`PRAGMA table_info(${t})`).all() as any[];
    assert.equal(info("files").find((c) => c.name === "message_id").notnull, 0, "it rebuilds a table whose message_id is NOT NULL, and would drop who uploaded each file");
    assert.ok(info("files").some((c) => c.name === "user_id"), "it adds user_id when it's missing");
    // its work
    back.prepare(OLD_AGENT).run("f_2", "c_1", null, "t_1", "a_1", "notes.txt", 3, "abc", 20);
    back.prepare(OLD_USER).run("f_3", "c_1", "m_1", "", "", "plan.csv", 3, "abc", 21, "u_2");
    back.prepare(OLD_COMMENT).run("tcm_1", "t_1", "agent", "a_1", "Done.", 22);
    assert.equal(file(back, "f_1").user_id, "u_1");
    back.close();

    const on = openDb(path);
    const who = (id: string) => [file(on, id).uploader_type, file(on, id).uploader_id, file(on, id).mime];
    assert.deepEqual([who("f_1"), who("f_2"), who("f_3")], [["user", "u_1", "image/png"], ["agent", "a_1", "text/plain"], ["user", "u_2", "text/csv"]]);
    assert.equal((on.prepare("SELECT ts FROM task_comments").get() as any).ts, 22);
    on.close();
  }));

test("upstream's schema and statements run on both tables, and its clean-up of unsent uploads never reaches a file on a task alone", () =>
  inDir((path) => {
    const db = older(path, [BEFORE, BEFORE_USER, BEFORE_COMMENTS]);
    db.prepare(OLD_AGENT).run("f_task", "c_1", null, "t_1", "a_1", "notes.md", 3, "abc", 10);
    db.prepare(OLD_COMMENT).run("tcm_1", "t_1", "user", "u_1", "Use the blue palette.", 12);
    db.close();
    const on = openDb(path);
    // upstream 2.2's db.ts
    on.exec(`CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL DEFAULT '',
  uploader_type TEXT NOT NULL CHECK (uploader_type IN ('user','agent')), uploader_id TEXT NOT NULL,
  name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
  width INTEGER, height INTEGER, sha256 TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS files_chat ON files(chat_id);
CREATE INDEX IF NOT EXISTS files_message ON files(message_id);
CREATE TABLE IF NOT EXISTS task_comments (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  author_type TEXT NOT NULL CHECK (author_type IN ('user','agent')), author_id TEXT NOT NULL,
  body TEXT NOT NULL, ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS task_comments_task_ts ON task_comments(task_id, ts);`);
    // its services.ts: an upload its message hasn't named yet, then named; and one left behind
    const add = on.prepare("INSERT INTO files(id, chat_id, message_id, uploader_type, uploader_id, name, mime, size, width, height, sha256, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)");
    add.run("f_sent", "c_1", "", "user", "u_1", "shot.png", "image/png", 3, 10, 20, "abc", 20);
    add.run("f_left", "c_1", "", "agent", "a_1", "odd.bin", "application/x-odd", 3, null, null, "abc", 21);
    on.prepare("UPDATE files SET message_id = ? WHERE id = ? AND message_id = ''").run("m_1", "f_sent");
    const sent = file(on, "f_sent");
    assert.deepEqual([sent.message_id, sent.user_id, sent.agent_id, sent.mime, sent.width], ["m_1", "u_1", "", "image/png", 10], "this server's columns are filled too");
    const left = file(on, "f_left");
    assert.deepEqual([left.user_id, left.agent_id, left.mime], ["", "a_1", "application/x-odd"]);
    const orphans = on.prepare("SELECT id FROM files WHERE message_id = '' AND created_at < ?").all(1000) as any[];
    assert.deepEqual(orphans.map((r) => r.id), ["f_left"], "never f_task");
    const c = on.prepare("SELECT * FROM task_comments WHERE task_id = ? ORDER BY ts ASC, rowid ASC").get("t_1") as any;
    assert.deepEqual([c.ts, (on.prepare("SELECT MAX(ts) AS t FROM task_comments WHERE task_id = ?").get("t_1") as any).t], [12, 12]);
    assert.throws(() => on.prepare("INSERT INTO task_comments(id, task_id, author_type, author_id, body, ts) VALUES('tcm_2', 't_1', 'user', 'u_1', 'x', 30)").run(), /generated column/, "comments are added through taskcomments.ts");
    on.close();
  }));
