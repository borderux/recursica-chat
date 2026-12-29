// SPDX-License-Identifier: AGPL-3.0-only
// Going back: the version from before CircleChat 2.3 works on a database that this version has used, with
// every row kept. test/before-2.3 holds that version's own database code, unchanged. This proves the
// tables; the whole old program on a copy of a real database is tried before an install.
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openDb } from "../server/src/db.ts";
import { openDb as openBefore } from "./before-2.3/db.ts";

const tablesOf = (db: DatabaseSync) => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as any[]).map((t) => t.name as string);
const columnsOf = (db: DatabaseSync, t: string) => (db.prepare(`PRAGMA table_info("${t}")`).all() as any[]).map((c) => ({ ...c }));
const counts = (db: DatabaseSync, tables: string[]) => Object.fromEntries(tables.map((t) => [t, (db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get() as any).n]));

/** One made-up row in every table: a text column holds a value its CHECK allows, when it has one. */
function fill(db: DatabaseSync, tables: string[], tag: string): string[] {
  const filled: string[] = [];
  db.exec("PRAGMA foreign_keys = OFF");
  for (const t of tables) {
    const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(t) as any).sql as string;
    const cols = columnsOf(db, t).filter((c) => c.pk || (c.notnull && c.dflt_value === null));
    if (!cols.length) continue;
    const single = /CHECK\s*\(\s*id\s*=\s*1\s*\)/i.test(sql); // a table of one row
    if (single && counts(db, [t])[t]) continue;
    const value = (c: any) => {
      const check = new RegExp(`\\b${c.name}\\b[^,]*?CHECK\\s*\\(\\s*${c.name}\\s+IN\\s*\\(\\s*'([^']*)'`, "i").exec(sql);
      if (check) return check[1];
      if (single && c.name === "id") return 1;
      return /INT|REAL|NUM/i.test(c.type) ? tag.length : `${tag}_${c.name}`;
    };
    db.prepare(`INSERT INTO "${t}"(${cols.map((c) => `"${c.name}"`).join(", ")}) VALUES(${cols.map(() => "?").join(", ")})`).run(...cols.map(value));
    filled.push(t);
  }
  db.exec("PRAGMA foreign_keys = ON");
  return filled;
}

test("a schedule's last run from before the update is forgotten once, since it was in UTC", () => {
  const dir = mkdtempSync(join(tmpdir(), "cc-test-"));
  try {
    const path = join(dir, "circlechat.db");
    let db = openBefore(path) as DatabaseSync;
    db.prepare("INSERT INTO triggers(id, kind, name, schedule, chat_id, agent_id, prompt, last_run_minute, created_at) VALUES('t1', 'schedule', 'Brief', '0 9 * * *', 'c1', 'a1', 'go', '2026-12-28T17:00', 1)").run();
    db.close();
    const last = () => (db.prepare("SELECT last_run_minute AS m FROM triggers WHERE id = 't1'").get() as any).m;
    db = openDb(path) as DatabaseSync;
    assert.equal(last(), "");
    db.prepare("UPDATE triggers SET last_run_minute = '2026-12-29T09:00' WHERE id = 't1'").run();
    db.close();
    db = openDb(path) as DatabaseSync;
    assert.equal(last(), "2026-12-29T09:00", "and only once: a restart in the same minute doesn't run it twice");
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the old version opens a database this version used, writes to every table it knows, and nothing is lost", () => {
  const dir = mkdtempSync(join(tmpdir(), "cc-test-"));
  try {
    const path = join(dir, "circlechat.db");
    // it begins as the old version's database, with rows
    let db = openBefore(path) as DatabaseSync;
    const old = tablesOf(db);
    assert.ok(old.includes("chats") && old.includes("tasks") && old.length > 10, "the old tables were read");
    fill(db, old, "a");
    const first = counts(db, old);
    db.close();

    // this version opens it, and uses its own tables
    db = openDb(path) as DatabaseSync;
    assert.deepEqual(counts(db, old), first, "bringing it up to date keeps every row");
    const all = tablesOf(db);
    for (const t of old) assert.ok(all.includes(t), `${t} is still there`);
    fill(db, all, "bb");
    const second = counts(db, all);
    db.close();
    copyFileSync(path, join(dir, "saved.db"));

    // back: the old version opens the same file, and its inserts still fit
    db = openBefore(path) as DatabaseSync;
    assert.deepEqual(counts(db, all), second, "going back keeps every row, also of the new tables");
    const again = fill(db, old, "ccc");
    assert.deepEqual(again.length > 10, true);
    const third = counts(db, all);
    for (const t of again) assert.equal(third[t], second[t] + 1, t);
    db.close();

    // and forward once more, from there and from the save
    for (const p of [path, join(dir, "saved.db")]) {
      db = openDb(p) as DatabaseSync;
      assert.equal((db.prepare("PRAGMA integrity_check").get() as any).integrity_check, "ok");
      assert.deepEqual(counts(db, all), p === path ? third : second);
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("what an old table gained never gets in the old version's way: each new column is empty or has a default", () => {
  const dir = mkdtempSync(join(tmpdir(), "cc-test-"));
  try {
    const before = openBefore(join(dir, "before.db")) as DatabaseSync;
    const after = openDb(join(dir, "after.db")) as DatabaseSync;
    for (const t of tablesOf(before)) {
      const was = columnsOf(before, t);
      const is = columnsOf(after, t);
      for (const c of was) assert.ok(is.some((x) => x.name === c.name), `${t}.${c.name} is gone`);
      for (const c of is.filter((x) => !was.some((y) => y.name === x.name))) assert.ok(!c.notnull || c.dflt_value !== null, `${t}.${c.name} must be filled, and the old version doesn't know it`);
    }
    before.close();
    after.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
