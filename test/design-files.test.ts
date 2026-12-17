// SPDX-License-Identifier: AGPL-3.0-only
// Design files (server/src/designfiles.ts): a .zip, .json or .css a person uploads, such as a design
// tool's theme export, checked by its bytes on the server; read only by the people and agents in its
// chat; and a question's choice answered with them (`file: true`, server/src/taskcomments.ts).
// Generic names only; every file here is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, Client, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { makeZip } from "../server/src/attachfiles.ts";
import { answerFilesRefusal, DESIGN, sniffDesign, zipRefusal } from "../server/src/designfiles.ts";
import { sniff, ZIP_NO_TEXT } from "../server/src/uploads.ts";

const refuse = (m: string): never => {
  throw new Error(m);
};
const json = (v: unknown) => Buffer.from(JSON.stringify(v));
const css = Buffer.from(":root { --example-color-primary: #224466; }\n");
/** A theme export as a design tool makes one: .json and .css files at the top of a zip. */
const exportZip = () =>
  makeZip([
    { name: "example_tokens.json", data: json({ color: { primary: "#224466" } }) },
    { name: "example_manifest.json", data: json({ version: "1.0.0" }) },
    { name: "example_variables.css", data: css },
  ]);
const cd = (b: Buffer) => b.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
const patched = (fn: (b: Buffer) => void) => {
  const b = exportZip();
  fn(b);
  return b;
};

test("a design file is what its bytes say: JSON that parses, CSS text, a zip of top-level .json and .css files", () => {
  assert.equal(sniffDesign("example_tokens.json", json({ a: 1 }), refuse), "text");
  assert.equal(sniffDesign("example.json", Buffer.from("﻿{}"), refuse), "text", "a byte-order mark is fine");
  assert.equal(sniffDesign("example.css", css, refuse), "text");
  assert.equal(sniffDesign("Example-Export.ZIP", exportZip(), refuse), "zip");
  assert.equal(sniff("example.css", css), "text", "uploads.ts sends design names here");
  assert.equal(sniff("export.zip", exportZip()), "zip");
  for (const [name, data, why] of [
    ["example.json", Buffer.from("{ not json"), /isn't JSON/],
    ["example.json", Buffer.from([0x7b, 0x00, 0x7d]), /NUL byte/],
    ["example.css", Buffer.from([0xc3, 0x28]), /isn't UTF-8 text/],
    ["example.css", Buffer.alloc(0), /it's empty/],
    ["export.zip", Buffer.from("PK but not really"), /isn't a zip/],
    ["export.zip", json({}), /isn't a zip/],
    ["example.json", Buffer.alloc(DESIGN.fileBytes + 1, 0x20), /Can't use example\.json: it's over 5 MB/],
  ] as const)
    assert.throws(() => sniffDesign(name, data, refuse), why, name);
  assert.throws(() => sniff("example.html", Buffer.from("<script>")), /people upload PDF, PNG, JPEG, \.txt, \.md, \.zip, \.json and \.css files only/);
});

test("a design zip: read by its table of contents alone; paths, folders, other types, links, encryption and bombs refused", () => {
  assert.equal(zipRefusal(exportZip()), undefined);
  const one = (name: string, data: Buffer = json({})) => makeZip([{ name, data }]);
  for (const [what, zip, why] of [
    ["traversal", one("../example.json"), /has a path/],
    ["a folder", one("theme/example.json"), /has a path/],
    ["a backslash", one("theme\\example.json"), /has a path/],
    ["an absolute path", one("/etc/example.json"), /has a path/],
    ["a drive", one("C:example.json"), /has a path/],
    ["a hidden file", one(".example.json"), /has a path/],
    ["another type", one("example.js", Buffer.from("alert(1)")), /isn't a \.json or \.css file/],
    ["a zip in the zip", one("inner.zip", exportZip()), /isn't a \.json or \.css file/],
    ["a name twice", makeZip([{ name: "a.json", data: json({}) }, { name: "A.json", data: json({}) }]), /holds A\.json twice/],
    ["encrypted", patched((b) => b.writeUInt16LE(0x0801, cd(b) + 8)), /is encrypted/],
    ["a link", patched((b) => b.writeUInt32LE((0o120777 << 16) >>> 0, cd(b) + 38)), /is a link/],
    ["a bomb", patched((b) => b.writeUInt32LE(DESIGN.zipUnpackedBytes + 1, cd(b) + 24)), /unpacks to more than 20 MB/],
    ["a ratio", patched((b) => b.writeUInt32LE(b.length * DESIGN.zipRatio + 1, cd(b) + 24)), /over 100 times its size/],
    ["no table", exportZip().subarray(0, 40), /no table of contents/],
    ["too many", makeZip(Array.from({ length: DESIGN.zipEntries + 1 }, (_, i) => ({ name: `f${i}.json`, data: json({}) }))), /more than 50 files/],
  ] as const)
    assert.match(zipRefusal(Buffer.from(zip)) ?? "", why, what);
});

test("one answer's files: one zip alone, or up to 8 .json and .css files", () => {
  assert.equal(answerFilesRefusal(["export.zip"]), undefined);
  assert.equal(answerFilesRefusal(["a.json", "b.css"]), undefined);
  assert.match(answerFilesRefusal([]) ?? "", /choose the files/);
  assert.match(answerFilesRefusal(["export.zip", "a.json"]) ?? "", /one zip, or with the \.json and \.css files, not both/);
  assert.match(answerFilesRefusal(["one.zip", "two.zip"]) ?? "", /not both/);
  assert.match(answerFilesRefusal(["a.pdf"]) ?? "", /\.zip, \.json and \.css files only/);
  assert.match(answerFilesRefusal(Array.from({ length: 9 }, (_, i) => `f${i}.css`)) ?? "", /at most 8 files/);
});

// ---------------------------------------------------------------- through the server
const call = (h: Harness, auth: Record<string, string>) => async (method: string, path: string, body?: unknown) => {
  const r = await fetch(h.url + path, {
    method,
    // a service refuses a browser's headers; a person's session needs its origin
    headers: { ...(auth.cookie ? { origin: h.url } : {}), ...auth, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let j: any = text;
  try {
    j = JSON.parse(text);
  } catch {}
  return { status: r.status, json: j, headers: r.headers, text };
};
const upload = async (h: Harness, c: Client, path: string, files: { name: string; data: Buffer }[]) => {
  const form = new FormData();
  for (const f of files) form.append("file", new Blob([new Uint8Array(f.data)]), f.name);
  const r = await fetch(h.url + path, { method: "POST", headers: { origin: h.url, cookie: c.cookie }, body: form });
  return { status: r.status, json: (await r.json()) as any };
};

async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const people: { c: Client; id: string }[] = [];
  for (const email of ["person-a@example.com", "person-b@example.com", "person-c@example.com"]) {
    const r = await owner.post("/api/users", { email, name: email.split("@")[0], password: "example-password-1", role: "member" });
    assert.equal(r.status, 200);
    const c = new Client(h.url);
    assert.equal((await c.post("/api/login", { email, password: "example-password-1" })).status, 200);
    people.push({ c, id: r.json.user.id as string });
  }
  const [a, b, outsider] = people;
  const designer = await mockAgent(owner, "designer");
  serviceCommand(h.app.db, "service-create", ["example-service"]);
  serviceCommand(h.app.db, "service-drive", ["example-service", "designer"]);
  const token = serviceCommand(h.app.db, "service-token", ["example-service"]).stdout ?? "";
  const service = call(h, { authorization: `Bearer ${token}` });
  // the owner, an admin, isn't in this chat
  const chat = (await a.c.post("/api/chats", { name: "acme theme", users: [b.id], agents: [designer.id] })).json.chat;
  const task = h.app.svc.createTask({ chatId: chat.id, title: "Set up the theme", assigneeType: "agent", assigneeId: designer.id, createdBy: a.id });
  h.app.svc.updateTask(task.id, { status: "needs_you" });
  return { owner, a, b, outsider, designer, service, chat, task };
}

test("uploads: a design zip on a message has no text to read; .json and .css have theirs; only the chat's people download them", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const r = await upload(h, s.a.c, `/api/chats/${s.chat.id}/files`, [
      { name: "export.zip", data: exportZip() },
      { name: "example_tokens.json", data: json({ color: "#224466" }) },
      { name: "example_variables.css", data: css },
    ]);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(
      r.json.message.meta.files.map((f: any) => [f.name, f.text]),
      [
        ["export.zip", "failed"],
        ["example_tokens.json", "ok"],
        ["example_variables.css", "ok"],
      ],
    );
    const [zip, tokens] = r.json.files;
    // a member downloads it, always as an attachment that runs nothing
    const dl = await call(h, { cookie: s.b.c.cookie })("GET", `/api/files/${zip.id}`);
    assert.equal(dl.status, 200);
    assert.equal(dl.headers.get("content-type"), "application/octet-stream");
    assert.match(dl.headers.get("content-disposition") ?? "", /^attachment;/);
    assert.equal(dl.headers.get("x-content-type-options"), "nosniff");
    assert.match(dl.headers.get("content-security-policy") ?? "", /sandbox/);
    assert.deepEqual((await s.b.c.get(`/api/files/${zip.id}/text`)).json, { state: "failed", reason: ZIP_NO_TEXT, pages: null, pagesRead: null, text: "" });
    // an admin outside the chat, and anyone else outside it, don't
    for (const who of [s.owner, s.outsider.c]) {
      assert.equal((await call(h, { cookie: who.cookie })("GET", `/api/files/${zip.id}`)).status, 404);
      assert.equal((await who.get(`/api/files/${tokens.id}/text`)).status, 404);
      assert.ok(!(await who.get(`/api/files?chat=${s.chat.id}`)).json.files?.some((f: any) => f.id === zip.id));
    }
    // the driven agent's service reads them: the zip's bytes, the JSON's text
    const raw = await s.service("GET", `/api/service/files/${zip.id}`);
    assert.equal(raw.status, 200);
    assert.equal((await s.service("GET", `/api/service/files/${tokens.id}/text`)).json.text, JSON.stringify({ color: "#224466" }));
  } finally {
    await h.close();
  }
});

test("uploads: the server refuses a wrong type, a file over 5 MB and a zip with paths, whatever the browser sent", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    for (const [files, why] of [
      [[{ name: "export.exe", data: Buffer.from("MZ") }], /files only/],
      [[{ name: "export.zip", data: Buffer.from("not a zip at all") }], /isn't a zip/],
      [[{ name: "example.json", data: Buffer.alloc(DESIGN.fileBytes + 1, 0x20) }], /over 5 MB/],
      [[{ name: "export.zip", data: makeZip([{ name: "../../example.json", data: json({}) }]) }], /has a path/],
      [[{ name: "export.zip", data: makeZip([{ name: "theme/example.css", data: css }]) }], /has a path/],
    ] as const) {
      const r = await upload(h, s.a.c, `/api/tasks/${s.task.id}/files`, files as any);
      assert.equal(r.status, 400, JSON.stringify(r.json));
      assert.match(r.json.error, why);
    }
    assert.equal((await s.a.c.get(`/api/files?task=${s.task.id}`)).json.files.length, 0, "nothing stored");
  } finally {
    await h.close();
  }
});

test("a file choice: answered with the person's own uploads on the task, kept with the answer, read by the service", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    // the service sees the feature, and asks
    assert.equal((await s.service("GET", "/api/service/features")).json.fileAnswers, true);
    const choices = [
      { value: "upload", label: "Upload a theme export", file: true },
      { value: "default", label: "Use the default theme" },
    ];
    const asked = await s.service("POST", `/api/service/tasks/${s.task.id}/comments`, { body: "Which theme should the prototype use?", choices });
    assert.equal(asked.status, 201, JSON.stringify(asked.json));
    assert.deepEqual(asked.json.comment.choices[0], { value: "upload", label: "Upload a theme export", file: true });
    const bad = await s.service("POST", `/api/service/tasks/${s.task.id}/comments`, {
      body: "x",
      choices: [{ value: "a", label: "A", file: true, note: true }, { value: "b", label: "B" }],
    });
    assert.match(bad.json.error, /takes files or waits for a note, not both/);
    const qid = asked.json.comment.id;
    const answer = (c: Client, body: unknown) => call(h, { cookie: c.cookie })("POST", `/api/tasks/${s.task.id}/comments/${qid}/answer`, body);

    const mine = (await upload(h, s.a.c, `/api/tasks/${s.task.id}/files`, [{ name: "export.zip", data: exportZip() }])).json.files[0];
    const loose = (await upload(h, s.a.c, `/api/tasks/${s.task.id}/files`, [{ name: "a.json", data: json({}) }, { name: "b.css", data: css }])).json.files;
    const theirs = (await upload(h, s.b.c, `/api/tasks/${s.task.id}/files`, [{ name: "export.zip", data: exportZip() }])).json.files[0];
    for (const [body, why] of [
      [{ choice: "upload" }, /files must be a list/],
      [{ choice: "upload", files: [] }, /files must be a list/],
      [{ choice: "upload", files: [theirs.id] }, /files you uploaded to this task/],
      [{ choice: "upload", files: ["f_none"] }, /files you uploaded to this task/],
      [{ choice: "upload", files: [mine.id, loose[0].id] }, /not both/],
      [{ choice: "default", files: [mine.id] }, /doesn't take files/],
    ] as const) {
      const r = await answer(s.a.c, body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.match(r.json.error, why);
    }
    const ok = await answer(s.a.c, { choice: "upload", files: [mine.id] });
    assert.equal(ok.status, 201, JSON.stringify(ok.json));
    const q = (await s.service("GET", `/api/service/tasks/${s.task.id}/comments`)).json.comments.find((c: any) => c.id === qid);
    assert.equal(q.answer.choice, "upload");
    assert.deepEqual(q.answer.files, [{ id: mine.id, name: "export.zip", size: exportZip().length, sha256: q.answer.files[0].sha256 }]);
    assert.match(q.answer.files[0].sha256, /^[0-9a-f]{64}$/);
    // the same shape on the people's side; and the service downloads the zip by its id
    const seen = (await s.b.c.get(`/api/tasks/${s.task.id}/comments`)).json.comments.find((c: any) => c.id === qid);
    assert.deepEqual(seen.answer.files, q.answer.files);
    assert.equal((await s.service("GET", `/api/service/files/${mine.id}`)).status, 200);
    assert.equal(h.app.svc.task(s.task.id)!.status, "working", "the task moves on, as for any choice");
  } finally {
    await h.close();
  }
});

test("a file choice answered with loose .json and .css files", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const asked = await s.service("POST", `/api/service/tasks/${s.task.id}/comments`, {
      body: "Which theme?",
      choices: [
        { value: "upload", label: "Upload a theme export", file: true },
        { value: "default", label: "Use the default theme" },
      ],
    });
    const files = (await upload(h, s.a.c, `/api/tasks/${s.task.id}/files`, [{ name: "a.json", data: json({}) }, { name: "b.css", data: css }])).json.files;
    const r = await call(h, { cookie: s.a.c.cookie })("POST", `/api/tasks/${s.task.id}/comments/${asked.json.comment.id}/answer`, { choice: "upload", files: files.map((f: any) => f.id) });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const q = (await s.service("GET", `/api/service/tasks/${s.task.id}/comments`)).json.comments.find((c: any) => c.id === asked.json.comment.id);
    assert.deepEqual(
      q.answer.files.map((f: any) => f.name),
      ["a.json", "b.css"],
    );
  } finally {
    await h.close();
  }
});
