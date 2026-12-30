// SPDX-License-Identifier: AGPL-3.0-only
// Tests for Feature 6: files and images in chat, agent inbox delivery, chat_attach,
// search, Slack bridge, orphan cleanup, export and delete.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanFileName, contentDisposition, formatBytes, formulasWithoutResult, sniffFile } from "../server/src/files.ts";
import { writeZip } from "../server/src/zip.ts";
import { isLocalFileImageSrc, extractLocalMdImages } from "../web/src/ui/markdownImages.ts";

/** Minimal valid 2x3 PNG buffer (IHDR + IDAT + IEND). */
function makePng(width = 2, height = 3): Buffer {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write("IHDR", 12, "ascii");
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8; // bit depth
  buf[25] = 2; // RGB
  return buf;
}

/** Minimal GIF89a header with width x height. */
function makeGif(width = 16, height = 12): Buffer {
  const buf = Buffer.alloc(14);
  buf.write("GIF89a", 0, "ascii");
  buf.writeUInt16LE(width, 6);
  buf.writeUInt16LE(height, 8);
  return buf;
}

/** Minimal JPEG with SOF0 dimensions. */
function makeJpeg(width = 32, height = 24): Buffer {
  return Buffer.from([
    0xff, 0xd8, // SOI
    0xff, 0xc0, 0x00, 0x0b, 0x08, // SOF0
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
    0xff, 0xd9, // EOI
  ]);
}

/** Minimal WebP VP8X header with width x height. */
function makeWebp(width = 40, height = 30): Buffer {
  const buf = Buffer.alloc(30);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(22, 4);
  buf.write("WEBP", 8, "ascii");
  buf.write("VP8X", 12, "ascii");
  buf.writeUInt32LE(10, 16);
  const w = width - 1;
  const h = height - 1;
  buf[24] = w & 0xff;
  buf[25] = (w >> 8) & 0xff;
  buf[26] = (w >> 16) & 0xff;
  buf[27] = h & 0xff;
  buf[28] = (h >> 8) & 0xff;
  buf[29] = (h >> 16) & 0xff;
  return buf;
}

async function uploadRaw(baseUrl: string, cookie: string, chatId: string, name: string, data: Buffer | string, contentType = "application/octet-stream") {
  const r = await fetch(`${baseUrl}/api/chats/${chatId}/files`, {
    method: "POST",
    headers: { cookie, "x-file-name": encodeURIComponent(name), "content-type": contentType },
    body: typeof data === "string" ? data : new Uint8Array(data),
  });
  const text = await r.text();
  let json: any = text;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: r.status, json };
}

test("file helpers: cleanFileName, sniffFile, contentDisposition, formatBytes", () => {
  assert.equal(cleanFileName("../../etc/passwd"), "passwd");
  assert.equal(cleanFileName("...hidden\nfile\"name;.pdf"), "hiddenfilename.pdf");
  assert.equal(cleanFileName(""), "file");
  const longName = "a".repeat(250) + ".pdf";
  const cleaned = cleanFileName(longName);
  assert.equal(cleaned.length, 200);
  assert.ok(cleaned.endsWith(".pdf"));

  assert.deepEqual(sniffFile(makePng(120, 80), "x.bin"), { mime: "image/png", width: 120, height: 80 });
  assert.deepEqual(sniffFile(makeJpeg(320, 200), "x.bin"), { mime: "image/jpeg", width: 320, height: 200 });
  assert.deepEqual(sniffFile(makeGif(16, 12), "x.bin"), { mime: "image/gif", width: 16, height: 12 });
  assert.deepEqual(sniffFile(makeWebp(64, 48), "x.bin"), { mime: "image/webp", width: 64, height: 48 });
  assert.deepEqual(sniffFile(Buffer.from("%PDF-1.7\n"), "doc.pdf"), { mime: "application/pdf" });
  // SVG and HTML are never sniffed as inline image/html types
  assert.deepEqual(sniffFile(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"), "evil.svg"), { mime: "application/octet-stream" });
  assert.deepEqual(sniffFile(Buffer.from("<html><body>hi</body></html>"), "page.html"), { mime: "application/octet-stream" });

  const cd = contentDisposition("attachment", 'report "Q4" café.pdf');
  assert.match(cd, /^attachment; filename="report Q4 caf_.pdf"; filename\*=UTF-8''/);
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatBytes(1_500_000), "1.4 MB");
});

test("markdown images allow only relative workspace /api/files/<id> URLs", () => {
  assert.equal(isLocalFileImageSrc("/api/files/f_abc123_XYZ-9"), true);
  for (const bad of [
    undefined,
    "",
    "https://evil.example/a.png",
    "http://localhost:3100/api/files/f_abc123",
    "//evil.example/api/files/f_abc123",
    "/api/files/f_abc123?download=1",
    "/api/files/f_abc123#frag",
    "/api/files/../secret",
    "/api/files/not_a_file_id",
    "data:image/png;base64,AAAA",
    "/avatars/set/classic-sky.png",
  ]) {
    assert.equal(isLocalFileImageSrc(bad), false, `should reject: ${bad}`);
  }
  const md = "See ![Chart](/api/files/f_chart1) and `![Ignored](/api/files/f_code)` and ![Remote](https://evil.test/x.png)";
  assert.deepEqual(extractLocalMdImages(md), [{ src: "/api/files/f_chart1", name: "Chart", downloadUrl: "/api/files/f_chart1?download=1" }]);
});

/** A small Excel file whose cells are given as sheet XML. */
const xlsx = (cells: string) =>
  writeZip([
    { path: "[Content_Types].xml", content: "<Types/>" },
    { path: "xl/worksheets/sheet1.xml", content: `<worksheet><sheetData><row r="1">${cells}</row></sheetData></worksheet>` },
  ]);
const NO_RESULT = '<c r="A1"><v>40</v></c><c r="B1"><v>9.2</v></c><c r="C1"><f>A1+B1</f><v></v></c><c r="D1" s="2"><f>SUM(A1:B1)</f><v/></c>';

test("Excel formulas without a saved result are found", () => {
  assert.equal(formulasWithoutResult(xlsx(NO_RESULT)), 2);
  assert.equal(formulasWithoutResult(xlsx('<c r="C1" s="1"/><c r="D1"><f>A1+B1</f></c>')), 1, "no value at all, after an empty cell");
  assert.equal(formulasWithoutResult(xlsx('<c r="C1"><f>A1+B1</f><v>0</v></c><c r="D1"><f>A1*2</f><v>0</v></c>')), 2, "xlsxwriter saves 0 everywhere");
  assert.equal(formulasWithoutResult(xlsx('<c r="C1"><f>A1+B1</f><v>49.2</v></c><c r="D1"><f>A1-40</f><v>0</v></c>')), 0, "one real 0 is fine");
  assert.equal(formulasWithoutResult(xlsx('<c r="C1" t="str"><f>IF(A1,"","x")</f><v></v></c>')), 0, "an empty text is a result");
  assert.equal(formulasWithoutResult(xlsx('<c r="A1"><v>40</v></c>')), 0);
  assert.equal(formulasWithoutResult(Buffer.from("not a zip")), 0);
});

test("files in the message box stay when you look into another chat; long names keep their end", async () => {
  const { attachmentKey, changeAttachments, dropAttachments, nextAttachmentId, onAttachments, pendingAttachments, shortFileName } = await import("../web/src/attachments.ts");
  const a = attachmentKey("u_1", "c_a");
  const b = attachmentKey("u_1", "c_b");
  let told = 0;
  let stopped = 0;
  const off = onAttachments(() => told++);
  const x = nextAttachmentId();
  const y = nextAttachmentId();
  assert.notEqual(x, y);
  changeAttachments(a, (cur) => [...cur, { localId: x, name: "a.pdf", size: 1, isImage: false, status: "uploading", progress: 0, abort: () => stopped++ }]);
  changeAttachments(a, (cur) => [...cur, { localId: y, name: "b.pdf", size: 1, isImage: false, status: "ready", progress: 100 }]);
  assert.equal(pendingAttachments(b).length, 0, "another chat has its own box");
  assert.equal(pendingAttachments(attachmentKey("u_2", "c_a")).length, 0, "and so has another person");
  assert.deepEqual(pendingAttachments(a).map((f) => f.name), ["a.pdf", "b.pdf"]);
  assert.equal(pendingAttachments(a), pendingAttachments(a), "the same list until something changes");
  dropAttachments(a, x);
  assert.equal(stopped, 1, "removing a file stops its upload");
  assert.deepEqual(pendingAttachments(a).map((f) => f.name), ["b.pdf"]);
  dropAttachments(a);
  assert.equal(pendingAttachments(a).length, 0);
  assert.equal(told, 4);
  off();

  assert.equal(shortFileName("quote.pdf"), "quote.pdf");
  const [docx, sheet] = ["docx", "xlsx"].map((e) => shortFileName(`Quote_for_the_large_garden_in_Douglas_with_gravel_path_v2.${e}`));
  assert.ok(docx.length <= 40 && docx.endsWith("path_v2.docx") && docx.startsWith("Quote_for"), docx);
  assert.notEqual(docx, sheet);
});
