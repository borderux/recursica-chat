// SPDX-License-Identifier: AGPL-3.0-only
// Pictures and PDF pages (server/src/uploads.ts, pdfpages.ts, viewfile.ts): people upload PNG and
// JPEG files, checked by their bytes and size; a PDF's page is drawn as a PNG in the PDF reader's
// container and kept with its file; services get a page's PNG; agents look at a picture or a page
// with view_file, which asks the agent's own model provider's vision route and nothing else. A
// stand-in drawer takes the container's place and a fake gateway the model's. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { startApp, setupOwner, mockAgent, fakeServer, Client, type Harness } from "./helpers.ts";
import { noOutsideNetwork } from "./no-network.ts";
import { readOutput, sniff, UPLOAD, type RunResult } from "../server/src/uploads.ts";
import { pageAsked, pageDockerArgs, pageScript, PAGES, readPage, type PageRun } from "../server/src/pdfpages.ts";
import { answerText, VIEW, visionRequest, visionRoute } from "../server/src/viewfile.ts";
import { pictureSize } from "../server/src/taskimages.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { isPicture } from "../web/src/filepicture.ts";

const PASSWORD = "example-password-1";

const chunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
};
const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ihdr = (width: number, height: number) => {
  const h = Buffer.alloc(13);
  h.writeUInt32BE(width, 0);
  h.writeUInt32BE(height, 4);
  h[8] = 8; // bit depth
  h[9] = 0; // greyscale
  return chunk("IHDR", h);
};
/** A real PNG: width x height, grey. */
function png(width = 2, height = 2): Buffer {
  const rows = Buffer.concat(Array.from({ length: height }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(width, 0x80)])));
  return Buffer.concat([SIG, ihdr(width, height), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
/** A PNG's header alone, saying any size: enough for the checks, which decode nothing. */
const pngHead = (width: number, height: number) => Buffer.concat([SIG, ihdr(width, height), chunk("IEND", Buffer.alloc(0))]);
/** A JPEG's markers: start, an APP0 segment, a start of frame with its size, end. */
function jpeg(width = 3, height = 2): Buffer {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, 0, 0, 0, 0, 0x01, 0x01, 0x11, 0x00]);
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.from([0xff, 0xd9])]);
}
const pdf = (marker: string) => Buffer.from(`%PDF-1.4\n% ${marker}\n1 0 obj << >> endobj\n%%EOF\n`);
const textOut = (pages: number, text: string) => `Title: x\nPages:          ${pages}\n==INFO-END 0\n${text}\n==TEXT-END 0\n`;
const readText = async (b: Buffer): Promise<RunResult> => {
  const m = /% (\S+)/.exec(b.toString("latin1"))?.[1] ?? "";
  if (m === "scan") return { code: 0, stdout: textOut(3, "\f\f"), timedOut: false };
  return { code: 0, stdout: textOut(3, "The brief says the study covers Sundays."), timedOut: false };
};

async function setup() {
  const h = await startApp();
  h.app.uploads.runner = readText;
  const drawn: { page: number; dpi: number }[] = [];
  h.app.uploads.pages.runner = async (_pdf, page, dpi): Promise<PageRun> => {
    drawn.push({ page, dpi });
    if (page === 2) return { code: 1, png: Buffer.alloc(0), timedOut: false };
    return { code: 0, png: png(4 + page, 6), timedOut: false };
  };
  const owner = await setupOwner(h);
  assert.equal((await owner.post("/api/users", { email: "person-a@example.com", name: "person-a", password: PASSWORD, role: "member" })).status, 200);
  const a = new Client(h.url);
  assert.equal((await a.post("/api/login", { email: "person-a@example.com", password: PASSWORD })).status, 200);
  const designer = await mockAgent(owner, "designer");
  const researcher = await mockAgent(owner, "researcher");
  serviceCommand(h.app.db, "service-create", ["example-service"]);
  serviceCommand(h.app.db, "service-drive", ["example-service", "designer"]);
  const token = serviceCommand(h.app.db, "service-token", ["example-service"]).stdout ?? "";
  const group = (await a.post("/api/chats", { name: "Group", agents: [designer.id] })).json.chat;
  const ctx = (ag: any, chatId = group.id) => ({ agent: h.app.svc.agent(ag.id)!, chatId, requester: { type: "user" as const, id: "" } });
  return { h, owner, a, designer, researcher, group, token, drawn, ctx };
}
const upload = async (h: Harness, c: Client, path: string, files: { name: string; data: Buffer }[], body?: string) => {
  const form = new FormData();
  if (body !== undefined) form.append("body", body);
  for (const f of files) form.append("file", new Blob([new Uint8Array(f.data)]), f.name);
  const r = await fetch(h.url + path, { method: "POST", headers: { origin: h.url, cookie: c.cookie }, body: form });
  const text = await r.text();
  let json: any = text;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: r.status, json };
};

test("a picture is what its bytes say: a PNG or a JPEG, its size read from its header, within the limits", () => {
  assert.deepEqual(pictureSize(png(5, 7)), { width: 5, height: 7 });
  assert.deepEqual(pictureSize(jpeg(640, 480)), { width: 640, height: 480 });
  assert.equal(pictureSize(Buffer.from("not a picture")), null);
  assert.equal(pictureSize(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), null, "a JPEG with no frame");
  assert.equal(sniff("photo.png", png()), "image");
  assert.equal(sniff("photo.jpg", jpeg()), "image");
  assert.equal(sniff("photo.JPEG", jpeg()), "image");
  assert.throws(() => sniff("photo.png", jpeg()), /photo\.png isn't a PNG: its bytes are a JPEG's/);
  assert.throws(() => sniff("photo.jpg", png()), /photo\.jpg isn't a JPEG: its bytes are a PNG's/);
  assert.throws(() => sniff("photo.png", Buffer.from("<svg onload=x>")), /isn't a PNG: its bytes aren't a picture's/);
  assert.throws(() => sniff("photo.png", Buffer.alloc(0)), /is empty/);
  assert.throws(() => sniff("photo.png", pngHead(0, 5)), /damaged/);
  assert.throws(() => sniff("wide.png", pngHead(UPLOAD.pictureSide + 1, 10)), /wide\.png is 10001 × 10 pixels: a picture is at most 10,000 pixels a side and 40 million pixels/);
  assert.throws(() => sniff("big.jpg", jpeg(8000, 8000)), /at most 10,000 pixels a side and 40 million pixels/);
  assert.equal(sniff("ok.png", pngHead(UPLOAD.pictureSide, 4000)), "image");
  assert.throws(() => sniff("page.svg", Buffer.from("<svg/>")), /people upload PDF, PNG, JPEG, \.txt, \.md, \.zip, \.json and \.css files only/);
  // the web picker offers them, and shows .png and .jpg as pictures
  const accept = /export const UPLOAD_ACCEPT = "([^"]+)"/.exec(readFileSync(join(import.meta.dirname, "..", "web", "src", "ui", "files.tsx"), "utf8"))![1].split(",");
  for (const t of [".png", ".jpg", ".jpeg", "image/png", "image/jpeg", ".pdf"]) assert.ok(accept.includes(t), t);
  assert.ok(isPicture("photo.png") && isPicture("photo.jpg") && !isPicture("photo.svg"));
});

test("a person uploads pictures to a message: stored as every upload is, shown inline, and agents told to use view_file", async () => {
  const { h, a, designer, group, ctx } = await setup();
  try {
    const r = await upload(
      h,
      a,
      `/api/chats/${group.id}/files`,
      [
        { name: "screen.png", data: png(3, 3) },
        { name: "photo.jpeg", data: jpeg() },
      ],
      "Two screens to look at.",
    );
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const [shot, photo] = r.json.files;
    assert.equal(photo.name, "photo.jpg", "a .jpeg is kept as .jpg");
    assert.deepEqual(
      r.json.message.meta.files.map((f: any) => [f.name, "text" in f]),
      [
        ["screen.png", false],
        ["photo.jpg", false],
      ],
      "a picture has no text state",
    );
    const row = h.app.db.prepare("SELECT * FROM files WHERE id = ?").get(shot.id) as any;
    assert.ok(row.user_id && row.message_id === r.json.message.id);
    assert.ok(existsSync(join(h.dir, "files", shot.id)), "the bytes in data/files");
    assert.equal(h.app.db.prepare("SELECT COUNT(*) AS n FROM file_texts WHERE file_id = ?").get(shot.id)!.n, 0);
    const d = h.app.db.prepare("SELECT text FROM service_requests WHERE agent_id = ? ORDER BY created_at DESC LIMIT 1").get(designer.id) as any;
    assert.match(d.text, /\nAttached:\n- screen\.png \(f_[\w-]+\), a picture: look at it with view_file\n- photo\.jpg \(f_[\w-]+\), a picture: look at it with view_file$/);
    // shown inline from the image route, a download otherwise
    const img = await fetch(`${h.url}/api/files/${shot.id}/image`, { headers: { cookie: a.cookie } });
    assert.equal(img.status, 200);
    assert.equal(img.headers.get("content-type"), "image/png");
    assert.equal(img.headers.get("x-content-type-options"), "nosniff");
    assert.equal((await fetch(`${h.url}/api/files/${photo.id}/image`, { headers: { cookie: a.cookie } })).headers.get("content-type"), "image/jpeg");
    // read_file says how to look at it; the text route says the same
    assert.equal((await h.app.gateway.call("read_file", { id: shot.id }, ctx(designer))).text, "screen.png: no text to read: it's a picture: look at it with view_file.");
    assert.deepEqual((await a.get(`/api/files/${shot.id}/text`)).json.state, "none");
    // the same limits: a lie and an over-sized picture refused, nothing stored
    const before = h.app.db.prepare("SELECT COUNT(*) AS n FROM files").get()!.n;
    assert.match((await upload(h, a, `/api/chats/${group.id}/files`, [{ name: "fake.png", data: Buffer.from("GIF89a") }])).json.error, /fake\.png isn't a PNG/);
    assert.match((await upload(h, a, `/api/chats/${group.id}/files`, [{ name: "huge.png", data: Buffer.alloc(UPLOAD.fileBytes + 1, 1) }])).json.error, /huge\.png is over 10 MB/);
    assert.equal(h.app.db.prepare("SELECT COUNT(*) AS n FROM files").get()!.n, before);
    // on a task too
    const task = (await a.post("/api/tasks", { chatId: group.id, title: "Look at the screens" })).json.task;
    assert.equal((await upload(h, a, `/api/tasks/${task.id}/files`, [{ name: "flow.png", data: png() }])).status, 200);
  } finally {
    await h.close();
  }
});

test("a page's drawing: the container's flags and script, its output read and checked, the page and dpi in range", () => {
  const args = pageDockerArgs("cc-pdfpage-x", 3, 100, "sha256:" + "b".repeat(64));
  const flag = (f: string) => args[args.indexOf(f) + 1];
  assert.equal(flag("--network"), "none");
  assert.equal(flag("--memory"), "256m");
  assert.equal(flag("--cpus"), "1");
  assert.ok(args.includes("--read-only"));
  assert.equal(flag("--cap-drop"), "ALL");
  assert.equal(flag("--user"), "65534:65534");
  assert.ok(args.includes("sha256:" + "b".repeat(64)));
  assert.equal(args.at(-1), "cat > /tmp/in.pdf && pdftoppm -png -r 100 -f 3 -l 3 -singlefile /tmp/in.pdf /tmp/page && cat /tmp/page.png");
  assert.throws(() => pageScript(1.5, 100));
  assert.throws(() => pageScript(1, Number.NaN));

  const ok = readPage({ code: 0, png: png(10, 12), timedOut: false }, 100);
  assert.ok("png" in ok && ok.png.length > 0);
  const why = (r: PageRun) => ("reason" in readPage(r, 150) ? (readPage(r, 150) as any).reason : "");
  assert.equal(why({ code: null, png: Buffer.alloc(0), timedOut: false, failed: "spawn docker ENOENT" }), "the PDF reader isn't available");
  assert.equal(why({ code: null, png: Buffer.alloc(0), timedOut: true }), "it took longer than 30 seconds to draw the page");
  assert.equal(why({ code: null, png: Buffer.alloc(0), timedOut: false, tooBig: true }), "the page's picture is over 5 MB at 150 dpi: ask for a lower dpi");
  assert.equal(why({ code: 99, png: Buffer.alloc(0), timedOut: false }), "the page couldn't be drawn: the PDF may be damaged or encrypted");
  assert.equal(why({ code: 0, png: jpeg(), timedOut: false }), "the page couldn't be drawn: the PDF may be damaged or encrypted", "a PNG or nothing");
  assert.equal(why({ code: 0, png: pngHead(5000, 10), timedOut: false }), "the page is 5000 × 10 pixels at 150 dpi, over 4096 a side: ask for a lower dpi");

  assert.deepEqual(pageAsked("2", undefined, 3), { page: 2, dpi: PAGES.dpi });
  assert.deepEqual(pageAsked(1, "150", null), { page: 1, dpi: 150 });
  assert.deepEqual(pageAsked(4, undefined, 3), { error: "the PDF has 3 pages", status: 404 });
  for (const p of [0, -1, 1.5, "x", 301]) assert.equal((pageAsked(p, undefined, null) as any).status, 400, String(p));
  for (const dpi of [49, 201, "x", 99.5]) assert.equal((pageAsked(1, dpi, null) as any).status, 400, String(dpi));
  // a scan has no text, but its page count is kept, so its pages can be drawn
  assert.deepEqual(readOutput({ code: 0, stdout: textOut(4, "\f\f\f"), timedOut: false }), { state: "failed", reason: "it has no text in it, such as a scan", pages: 4, pagesRead: 4, text: "" });
});

test("services get a PDF's page as a PNG: drawn once, kept with the file, removed with it; only in their chats", async () => {
  const { h, a, owner, group, token, drawn } = await setup();
  try {
    const get = (path: string, t = token) => fetch(h.url + path, { headers: { authorization: `Bearer ${t}` } });
    const r = await upload(h, a, `/api/chats/${group.id}/files`, [
      { name: "brief.pdf", data: pdf("ok") },
      { name: "notes.txt", data: Buffer.from("notes") },
    ]);
    const [brief, notes] = r.json.files.map((f: any) => f.id);
    await h.app.uploads.idle();
    const one = await get(`/api/service/files/${brief}/pages/1`);
    assert.equal(one.status, 200);
    assert.equal(one.headers.get("content-type"), "image/png");
    assert.equal(one.headers.get("x-page-count"), "3");
    assert.equal(one.headers.get("x-content-type-options"), "nosniff");
    assert.match(one.headers.get("content-disposition") ?? "", /^inline; filename="brief-page-1\.png"/);
    const bytes = Buffer.from(await one.arrayBuffer());
    assert.deepEqual(pictureSize(bytes), { width: 5, height: 6 });
    const kept = join(h.dir, "file-pages", brief, "1-100.png");
    assert.ok(existsSync(kept), "kept with the file, in the server's own data");
    assert.equal(statSync(kept).mode & 0o777, 0o600);
    assert.equal((await get(`/api/service/files/${brief}/pages/1`)).status, 200);
    assert.deepEqual(drawn, [{ page: 1, dpi: 100 }], "drawn once");
    assert.equal((await get(`/api/service/files/${brief}/pages/3?dpi=150`)).status, 200);
    assert.ok(existsSync(join(h.dir, "file-pages", brief, "3-150.png")));

    const err = async (path: string) => {
      const res = await get(path);
      return [res.status, ((await res.json()) as any).error];
    };
    assert.deepEqual(await err(`/api/service/files/${brief}/pages/4`), [404, "the PDF has 3 pages"]);
    assert.deepEqual(await err(`/api/service/files/${brief}/pages/0`), [400, "page is a whole number from 1 to 300"]);
    assert.deepEqual(await err(`/api/service/files/${brief}/pages/1?dpi=600`), [400, "dpi is a whole number from 50 to 200"]);
    assert.deepEqual(await err(`/api/service/files/${brief}/pages/2`), [422, "brief.pdf, page 2: the page couldn't be drawn: the PDF may be damaged or encrypted"]);
    assert.deepEqual(await err(`/api/service/files/${notes}/pages/1`), [400, "notes.txt isn't a PDF"]);
    assert.deepEqual(await err(`/api/service/files/f_none/pages/1`), [404, "no such file"]);
    assert.equal((await fetch(`${h.url}/api/service/files/${brief}/pages/1`)).status, 401, "a service's token is needed");
    // a chat none of the service's agents are in
    const other = (await owner.post("/api/chats", { name: "Other", agents: [] })).json.chat;
    const elsewhere = await upload(h, owner, `/api/chats/${other.id}/files`, [{ name: "other.pdf", data: pdf("ok") }]);
    assert.deepEqual(await err(`/api/service/files/${elsewhere.json.files[0].id}/pages/1`), [404, "no such file"]);

    // the upload deleted: its pages go with it; pages of files gone some other way go at the next start
    assert.equal((await a.del(`/api/files/${brief}`)).status, 200);
    assert.ok(!existsSync(join(h.dir, "file-pages", brief)));
    mkdirSync(join(h.dir, "file-pages", "f_gone"), { recursive: true });
    assert.equal(h.app.uploads.pages.sweep(), 1);
    assert.ok(!existsSync(join(h.dir, "file-pages", "f_gone")));
  } finally {
    await h.close();
  }
});

test("view_file: a picture or a PDF's page goes to the agent's own provider's vision route, and the answer comes back as text", async () => {
  const { h, a, owner, designer, researcher, group, ctx } = await setup();
  const seen: any[] = [];
  let answer: { status?: number; body?: any } = { body: { choices: [{ message: { role: "assistant", content: "A sign-in screen with two fields: Email and Password." } }] } };
  const gw = await fakeServer((req) => (seen.push(req), answer));
  const guard = noOutsideNetwork();
  try {
    h.app.upsertProvider({ id: "gateway", kind: "openai-compatible", baseUrl: `${gw.url}/v1`, apiKey: "example-agent-key", models: ["general"] });
    const r = await upload(h, a, `/api/chats/${group.id}/files`, [
      { name: "screen.png", data: png(3, 3) },
      { name: "brief.pdf", data: pdf("ok") },
      { name: "notes.txt", data: Buffer.from("notes") },
    ]);
    const [shot, brief, notes] = r.json.files.map((f: any) => f.id);
    await h.app.uploads.idle();

    const said = await h.app.gateway.call("view_file", { id: shot, question: "What fields are on this screen?" }, ctx(designer));
    assert.equal(said.isError, false, said.text);
    assert.equal(said.text, "screen.png, as the vision model sees it:\n\nA sign-in screen with two fields: Email and Password.");
    assert.equal(seen.length, 1);
    assert.equal(seen[0].method, "POST");
    assert.equal(seen[0].url, "/v1/chat/completions");
    assert.equal(seen[0].headers.authorization, "Bearer example-agent-key", "the agent's own provider key");
    assert.equal(seen[0].body.model, "vision");
    assert.equal(seen[0].body.stream, false);
    const parts = seen[0].body.messages[0].content;
    assert.deepEqual(parts[0], { type: "text", text: "What fields are on this screen?" });
    assert.equal(parts[1].type, "image_url");
    assert.equal(parts[1].image_url.url, `data:image/png;base64,${png(3, 3).toString("base64")}`);

    // a PDF's page: drawn, then looked at; without a page, its text
    const page = await h.app.gateway.call("view_file", { id: brief, page: 3 }, ctx(designer));
    assert.match(page.text, /^brief\.pdf, page 3 of 3, as the vision model sees it:\n\nA sign-in screen/);
    assert.match(seen[1].body.messages[0].content[0].text, /^This is brief\.pdf, page 3 of 3\. Describe this picture fully/);
    assert.match(seen[1].body.messages[0].content[1].image_url.url, /^data:image\/png;base64,/);
    assert.match((await h.app.gateway.call("view_file", { id: brief }, ctx(designer))).text, /^brief\.pdf, 3 pages, characters 0–\d+ of \d+\n\nThe brief says/);
    assert.equal((await h.app.gateway.call("view_file", { id: brief, page: 9 }, ctx(designer))).text, "brief.pdf: the PDF has 3 pages.");
    assert.equal((await h.app.gateway.call("view_file", { id: brief, page: 2 }, ctx(designer))).text, "brief.pdf, page 2: the page couldn't be drawn: the PDF may be damaged or encrypted.");
    assert.equal((await h.app.gateway.call("view_file", { id: notes }, ctx(designer))).text, "notes.txt isn't a picture or a PDF: read its text with read_file.");
    assert.equal(seen.length, 2, "nothing sent for those");

    // the route's name is a setting
    process.env.CIRCLECHAT_VISION_ROUTE = "example-vision";
    try {
      assert.equal(visionRoute(), "example-vision");
      await h.app.gateway.call("view_file", { id: shot }, ctx(designer));
      assert.equal(seen.at(-1).body.model, "example-vision");
    } finally {
      delete process.env.CIRCLECHAT_VISION_ROUTE;
    }
    assert.equal(visionRoute(), "vision");

    // the gateway refuses the route: said plainly
    answer = { status: 400, body: { error: { message: "Invalid model name passed in model=vision" } } };
    assert.equal(
      (await h.app.gateway.call("view_file", { id: shot }, ctx(designer))).text,
      'screen.png: You have no vision route: the model gateway refused the "vision" route (400: Invalid model name passed in model=vision). Ask a person to describe it, or an admin to give you the route.',
    );
    answer = { status: 500, body: { error: { message: "out of memory" } } };
    assert.equal((await h.app.gateway.call("view_file", { id: shot }, ctx(designer))).text, "screen.png: The vision model couldn't look at it (500: out of memory).");
    answer = { body: { choices: [{ message: { content: "" } }] } };
    assert.match((await h.app.gateway.call("view_file", { id: shot }, ctx(designer))).text, /The vision model gave no answer/);

    // only in the agent's own chats
    const outside = await h.app.gateway.call("view_file", { id: shot }, ctx(researcher));
    assert.equal(outside.isError, true);
    assert.match(outside.text, /no file .* in a chat you are in/);
    // an agent with no provider is told so
    h.app.removeProvider("gateway");
    assert.equal(
      (await h.app.gateway.call("view_file", { id: shot }, ctx(designer))).text,
      "screen.png: You can't look at pictures: no model provider is set up for you. Ask a person to describe it, or an admin to set one up.",
    );
    // a provider that isn't OpenAI-compatible: nothing sent
    const n = seen.length;
    h.app.upsertProvider({ id: "other", kind: "anthropic", baseUrl: `${gw.url}`, apiKey: "example-agent-key", models: ["general"] });
    assert.equal((await owner.patch(`/api/agents/${designer.id}`, { model: "other:general" })).status, 200);
    assert.match((await h.app.gateway.call("view_file", { id: shot }, ctx(designer))).text, /isn't an OpenAI-compatible model gateway/);
    assert.equal(seen.length, n);
    assert.deepEqual(guard.attempts, [], "nothing left this machine");
  } finally {
    guard.release();
    await gw.close();
    await h.close();
  }
});

test("view_file's request and the answer's shapes", () => {
  const req = visionRequest("vision", "image/jpeg", Buffer.from([1, 2, 3]), "What is it?");
  assert.deepEqual(req, {
    model: "vision",
    stream: false,
    max_tokens: VIEW.maxTokens,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "What is it?" },
          { type: "image_url", image_url: { url: "data:image/jpeg;base64,AQID" } },
        ],
      },
    ],
  });
  assert.equal(answerText({ choices: [{ message: { content: " A chart. " } }] }), "A chart.");
  assert.equal(answerText({ choices: [{ message: { content: [{ type: "text", text: "A " }, { type: "text", text: "chart." }] } }] }), "A chart.");
  assert.equal(answerText({}), "");
  assert.equal(readFileSync(join(import.meta.dirname, "..", "images", "pdftext", "Dockerfile"), "utf8").includes("pdftoppm"), true, "the image's notes name the page drawer");
});
