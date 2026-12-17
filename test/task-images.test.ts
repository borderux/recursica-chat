// SPDX-License-Identifier: AGPL-3.0-only
// Images on a task (server/src/taskimages.ts): a service attaches a PNG or JPEG for the agent the
// task belongs to, checked by its bytes; people who see the chat get it inline from the image route,
// with the headers that keep it a picture; everything else stays a download, unchanged. The web app
// shows .png and .jpg files from that route (web/src/filepicture.ts). Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { startApp, setupOwner, mockAgent, Client, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { setArchived } from "../server/src/archive.ts";
import { decodeBase64, IMAGE_MAX_BYTES, pictureType } from "../server/src/taskimages.ts";
import { FileRefusal } from "../server/src/attachfiles.ts";
import { isPicture, pictureSrc } from "../web/src/filepicture.ts";

const svcCall = (h: Harness, t: string) => async (method: string, path: string, body?: unknown) => {
  const r = await fetch(h.url + path, {
    method,
    headers: { authorization: `Bearer ${t}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json: any = text;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: r.status, json };
};

/** A real PNG: width x height, grey, 8-bit greyscale. */
function png(width = 2, height = 2): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // greyscale
  const rows = Buffer.concat(Array.from({ length: height }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(width, 0x80)])));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
/** The start and end of a JPEG: what the server checks is its first bytes. */
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9]);
const b64 = (b: Buffer) => b.toString("base64");

async function person(h: Harness, owner: Client, name: string, email: string): Promise<{ c: Client; id: string }> {
  const r = await owner.post("/api/users", { email, name, password: "example-password-1", role: "member" });
  assert.equal(r.status, 200);
  const c = new Client(h.url);
  assert.equal((await c.post("/api/login", { email, password: "example-password-1" })).status, 200);
  return { c, id: r.json.user.id };
}

/** A chat with a person, a driven agent and an agent nobody drives; a person outside it; a task for each agent. */
async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const a = await person(h, owner, "Person A", "person-a@example.com");
  const outsider = await person(h, owner, "Person B", "person-b@example.com");
  const designer = await mockAgent(owner, "designer");
  const writer = await mockAgent(owner, "writer");
  const db = h.app.db;
  serviceCommand(db, "service-create", ["example-service"]);
  serviceCommand(db, "service-drive", ["example-service", "designer"]);
  const service = svcCall(h, serviceCommand(db, "service-token", ["example-service"]).stdout ?? "");
  const chat = (await a.c.post("/api/chats", { name: "acme map", agents: [designer.id, writer.id] })).json.chat;
  const svc = h.app.svc;
  const task = svc.createTask({ chatId: chat.id, title: "Approve the map", assigneeType: "agent", assigneeId: designer.id, createdBy: designer.id });
  const writers = svc.createTask({ chatId: chat.id, title: "Review the copy", assigneeType: "agent", assigneeId: writer.id, createdBy: a.id });
  return { owner, a, outsider, designer, writer, service, chat, task, writers };
}

const raw = (h: Harness, path: string, c?: Client) => fetch(h.url + path, { headers: c?.cookie ? { cookie: c.cookie } : {} });

test("a service attaches a PNG and a JPEG to a task: on the task alone, as the agent's own, listed with its other files", async () => {
  const h = await startApp();
  try {
    const { a, designer, service, chat, task } = await seed(h);
    const before = (await a.c.get(`/api/chats/${chat.id}/messages`)).json.messages.length;
    const week = png(3, 2);
    const r = await service("POST", `/api/service/tasks/${task.id}/files`, { name: "week.png", data: b64(week) });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(
      r.json.files.map((f: any) => [f.name, f.size, f.taskId, f.messageId, f.agentId, f.chatId]),
      [["week.png", week.length, task.id, null, designer.id, chat.id]],
    );
    const photo = await service("POST", `/api/service/tasks/${task.id}/files`, { name: "shift-entry.jpg", data: b64(jpeg) });
    assert.equal(photo.status, 200, JSON.stringify(photo.json));
    assert.equal(photo.json.files[0].name, "shift-entry.jpg");
    // a text file goes the same way
    const notes = await service("POST", `/api/service/tasks/${task.id}/files`, { name: "notes.txt", text: "Regions, fields, states.\n" });
    assert.equal(notes.status, 200, JSON.stringify(notes.json));
    assert.equal((await a.c.get(`/api/chats/${chat.id}/messages`)).json.messages.length, before, "no message in the chat");
    assert.deepEqual((await a.c.get(`/api/files?task=${task.id}`)).json.files.map((f: any) => f.name), ["week.png", "shift-entry.jpg", "notes.txt"]);
    assert.deepEqual((await service("GET", `/api/service/files?task=${task.id}`)).json.files.map((f: any) => f.name), ["week.png", "shift-entry.jpg", "notes.txt"]);

    // the download route is unchanged: an attachment, as bytes, never shown
    const dl = await raw(h, `/api/files/${r.json.files[0].id}`, a.c);
    assert.equal(dl.status, 200);
    assert.equal(dl.headers.get("content-type"), "application/octet-stream");
    assert.match(dl.headers.get("content-disposition") ?? "", /^attachment; filename="week\.png"/);
    assert.equal(dl.headers.get("cache-control"), "private, no-store");
    assert.ok(Buffer.from(await dl.arrayBuffer()).equals(week), "the bytes, exactly");

    // deleted like the agent's other files on a task alone
    const fid = photo.json.files[0].id;
    assert.equal((await service("DELETE", `/api/service/files/${fid}`)).status, 200);
    assert.equal(existsSync(join(h.dir, "files", fid)), false);
    assert.deepEqual((await a.c.get(`/api/files?task=${task.id}`)).json.files.map((f: any) => f.name), ["week.png", "notes.txt"]);
  } finally {
    await h.close();
  }
});

test("the service's refusals: names, bytes, size, base64, and tasks that aren't its agents'", async () => {
  const h = await startApp();
  try {
    const { a, owner, service, task, writers } = await seed(h);
    const post = (tid: string, b: any) => service("POST", `/api/service/tasks/${tid}/files`, b);
    const refused = async (b: any, re: RegExp, status = 400, tid = task.id) => {
      const r = await post(tid, b);
      assert.equal(r.status, status, JSON.stringify(r.json));
      assert.match(r.json.error, re);
    };
    await refused({ name: "week.png", data: b64(Buffer.from("not a picture at all")) }, /week\.png: its bytes are not a PNG/);
    await refused({ name: "week.png", data: b64(jpeg) }, /week\.png: its bytes are not a PNG/);
    await refused({ name: "week.jpg", data: b64(png()) }, /week\.jpg: its bytes are not a JPEG/);
    await refused({ name: "week.svg", data: b64(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>')) }, /an image is a \.png or \.jpg file/);
    await refused({ name: "week.html", data: b64(png()) }, /an image is a \.png or \.jpg file/);
    await refused({ name: "week.txt", data: b64(png()) }, /an image is a \.png or \.jpg file/);
    await refused({ name: "week.png", data: "%%% not base64 %%%" }, /data is not base64/);
    await refused({ name: "week.png", data: "iVBORw0KGgo" }, /data is not base64/);
    await refused({ name: "week.png", data: "" }, /data is empty/);
    await refused({ name: "week.png", data: 42 }, /data is missing/);
    await refused({ name: "week.png" }, /give data .* or text/);
    await refused({ name: "week.png", data: b64(png()), text: "x" }, /give data .* or text/);
    const big = Buffer.concat([png(), Buffer.alloc(IMAGE_MAX_BYTES)]);
    await refused({ name: "week.png", data: b64(big) }, /over 5 MB/);
    // the task of an agent the service doesn't drive, a task out of its chats, an archived task
    await refused({ name: "week.png", data: b64(png()) }, /may attach files only to the tasks of the agents it drives/, 403, writers.id);
    const elsewhere = (await owner.post("/api/chats", { name: "elsewhere" })).json.chat;
    const hidden = h.app.svc.createTask({ chatId: elsewhere.id, title: "Not the service's", createdBy: a.id });
    await refused({ name: "week.png", data: b64(png()) }, /no such task/, 404, hidden.id);
    await refused({ name: "week.png", data: b64(png()) }, /no such task/, 404, "t_nothing");
    setArchived(h.app, "task", task.id, true, "test");
    await refused({ name: "week.png", data: b64(png()) }, /no such task/, 404);
    const r = await fetch(`${h.url}/api/service/tasks/${task.id}/files`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(r.status, 401, "a service's token is needed");
    assert.equal((h.app.db.prepare("SELECT COUNT(*) AS n FROM files").get() as any).n, 0, "nothing stored");
  } finally {
    await h.close();
  }
});

test("the image route: a PNG or JPEG inline, for people who see the chat; anything else 404", async () => {
  const h = await startApp();
  try {
    const { a, outsider, service, task } = await seed(h);
    const week = png(4, 3);
    const fid = (await service("POST", `/api/service/tasks/${task.id}/files`, { name: "week.png", data: b64(week) })).json.files[0].id;
    const r = await raw(h, `/api/files/${fid}/image`, a.c);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "image/png");
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    assert.match(r.headers.get("content-disposition") ?? "", /^inline; filename="week\.png"/);
    assert.equal(r.headers.get("cross-origin-resource-policy"), "same-origin");
    assert.equal(r.headers.get("cache-control"), "private, max-age=300");
    assert.equal(r.headers.get("content-security-policy"), "default-src 'none'; sandbox");
    assert.ok(Buffer.from(await r.arrayBuffer()).equals(week), "the bytes, exactly");

    const jid = (await service("POST", `/api/service/tasks/${task.id}/files`, { name: "shift-entry.jpg", data: b64(jpeg) })).json.files[0].id;
    const j = await raw(h, `/api/files/${jid}/image`, a.c);
    assert.equal(j.status, 200);
    assert.equal(j.headers.get("content-type"), "image/jpeg");

    // a person who can't see the chat, and no session at all
    assert.equal((await raw(h, `/api/files/${fid}/image`, outsider.c)).status, 404);
    assert.equal((await raw(h, `/api/files/${fid}/image`)).status, 401);
    assert.equal((await raw(h, `/api/files/f_nothing/image`, a.c)).status, 404);
    // a text file, and a file named .png whose bytes aren't a PNG: never shown
    const tid = (await service("POST", `/api/service/tasks/${task.id}/files`, { name: "notes.txt", text: "<script>1</script>\n" })).json.files[0].id;
    assert.equal((await raw(h, `/api/files/${tid}/image`, a.c)).status, 404);
    h.app.db.prepare("UPDATE files SET name = 'notes.png' WHERE id = ?").run(tid);
    assert.equal((await raw(h, `/api/files/${tid}/image`, a.c)).status, 404);
    // and a PNG's bytes under a name that isn't an image's
    h.app.db.prepare("UPDATE files SET name = 'week.txt' WHERE id = ?").run(fid);
    assert.equal((await raw(h, `/api/files/${fid}/image`, a.c)).status, 404);
  } finally {
    await h.close();
  }
});

test("pictureType and decodeBase64: by the bytes, strictly", () => {
  assert.equal(pictureType(png()), "image/png");
  assert.equal(pictureType(jpeg), "image/jpeg");
  assert.equal(pictureType(png().subarray(0, 8)), null, "a signature with no IHDR");
  assert.equal(pictureType(Buffer.from("GIF89a")), null);
  assert.equal(pictureType(Buffer.from("<svg/>")), null);
  assert.equal(pictureType(Buffer.from("RIFF\0\0\0\0WEBPVP8 ")), null);
  assert.ok(decodeBase64(b64(png()), 1024).equals(png()));
  assert.ok(decodeBase64(b64(png()).replace(/(.{8})/g, "$1\n"), 1024).equals(png()), "line breaks are fine");
  assert.throws(() => decodeBase64("QQ=", 1024), FileRefusal);
  assert.throws(() => decodeBase64("Q=Q=", 1024), FileRefusal);
  assert.throws(() => decodeBase64("QUJD", 2), /over/);
  assert.throws(() => decodeBase64("data:image/png;base64,QUJD", 1024), /not base64/);
});

test("the web app shows .png and .jpg files as pictures from the image route, and nothing else", () => {
  for (const name of ["week.png", "Shift Entry.PNG", "shift-entry.jpg"]) assert.equal(isPicture(name), true, name);
  for (const name of ["week.svg", "week.html", "week.png.html", "week.js", "week.gif", "week.webp", "week.jpeg", "notes.txt", "png", "week.png "]) assert.equal(isPicture(name), false, name);
  assert.equal(pictureSrc("f_a/b"), "/api/files/f_a%2Fb/image");
});
