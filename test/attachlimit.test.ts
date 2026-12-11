// SPDX-License-Identifier: AGPL-3.0-only
// The message box's file limit (web/src/attachlimit.ts): a pick over the limit keeps the first files
// up to the server's limit and says which files it left out and why, never dropping one silently.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MESSAGE_FILES, addFiles, leftOutNotice } from "../web/src/attachlimit.ts";
import { UPLOAD } from "../server/src/uploads.ts";

const named = (...names: string[]) => names.map((name) => ({ name }));
const many = (n: number, from = 1) => Array.from({ length: n }, (_, k) => ({ name: `file-${from + k}.pdf` }));

test("the box's limit is the server's per-message limit", () => {
  assert.equal(MESSAGE_FILES, UPLOAD.messageFiles);
});

test("a pick within the limit keeps every file and leaves none out", () => {
  const r = addFiles(many(3), many(7, 4));
  assert.equal(r.files.length, 10);
  assert.deepEqual(r.left, []);
  assert.equal(leftOutNotice(r.left), "");
});

test("11 files picked at once: the first 10 stay, the 11th is named as left out", () => {
  const r = addFiles([], many(11));
  assert.deepEqual(r.files.map((f) => f.name), many(10).map((f) => f.name));
  assert.deepEqual(r.left, [{ name: "file-11.pdf" }]);
  assert.equal(leftOutNotice(r.left), "Only 10 files can go in one message. This file wasn't attached: file-11.pdf. Send it in another message.");
});

test("a second pick adds only up to the limit, in the order picked", () => {
  const r = addFiles(many(8), named("brief.pdf", "notes.md", "draft.txt"));
  assert.deepEqual(r.files.slice(8).map((f) => f.name), ["brief.pdf", "notes.md"]);
  assert.deepEqual(r.left, [{ name: "draft.txt" }]);
  const full = addFiles(many(10), named("late.pdf"));
  assert.equal(full.files.length, 10);
  assert.deepEqual(full.left, [{ name: "late.pdf" }]);
});

test("the notice names up to 5 files and counts the rest", () => {
  assert.equal(leftOutNotice(named("a.pdf", "b.md")), "Only 10 files can go in one message. These 2 files weren't attached: a.pdf and b.md. Send them in another message.");
  assert.equal(
    leftOutNotice(many(7)),
    "Only 10 files can go in one message. These 7 files weren't attached: file-1.pdf, file-2.pdf, file-3.pdf, file-4.pdf, file-5.pdf and 2 more. Send them in another message.",
  );
});

test("both message boxes add files through the limit and show what was left out", () => {
  const chats = readFileSync(new URL("../web/src/screens/Chats.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(chats, /\.slice\(0, 10\)/, "no box cuts the files without a word");
  assert.equal(chats.match(/addFiles\(files, /g)?.length, 2, "the message box and the starter dialog");
  assert.equal(chats.match(/setLeftOut\(leftOutNotice\(added\.left\)\)/g)?.length, 2);
  assert.equal(chats.match(/data-testid="files-left-out"/g)?.length, 2);
});
