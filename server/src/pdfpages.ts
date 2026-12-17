// SPDX-License-Identifier: AGPL-3.0-only
// A PDF's pages as pictures: one page of a PDF in a chat, drawn as a PNG by the PDF reader's own
// container (uploads.ts), for an agent's view_file (viewfile.ts) and for services.
//
// - Drawing: poppler's pdftoppm, in the images/pdftext image the text reader uses, in the same
//   container: no network, 256 MB, one CPU, a read-only file system, no capabilities, an
//   unprivileged user, and 30 seconds. One page a run, one run at a time. The server never parses a
//   PDF: it only checks that what comes back is a PNG, by its bytes, and its size.
// - Limits: pages 1 to 300 (the text reader's limit), and never past the PDF's last page when its
//   page count is known; 50 to 200 dots per inch, 100 by default; the PNG at most 5 MB and at most
//   4,096 pixels a side. A page over those is refused with the reason, such as "ask for a lower dpi".
// - Storage: data/file-pages/<file id>/<page>-<dpi>.png, mode 600, so a page is drawn once. At most
//   40 pictures a file are kept; past that a page is drawn each time it is asked for. The pictures go
//   with their file: deleting an upload removes them, and the pictures of files gone some other way
//   (a chat deleted, say) are removed at the next start and at the next drawing.
// - Services: GET /api/service/files/:id/pages/:n[?dpi=], for a PDF in a chat of the service's, as
//   GET /api/service/files/:id is (drivenagents.ts). 200 is the PNG, inline, with nosniff, and the
//   PDF's page count in X-Page-Count when it is known; 400 for a page or dpi out of range, or a file
//   that isn't a PDF; 404 for no such file, or a page past the last; 422 with the reason the page
//   couldn't be drawn. Every error is JSON: { error }.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Hono } from "hono";
import type { DB } from "./db.ts";
import type { ServiceAccount } from "./serviceaccounts.ts";
import { dockerArgs, PDF_IMAGE } from "./uploads.ts";
import { pictureSize, pictureType } from "./taskimages.ts";
import { filesDir } from "./attachfiles.ts";

export const PAGES = {
  maxPage: 300,
  minDpi: 50,
  maxDpi: 200,
  dpi: 100,
  pngBytes: 5 * 1024 * 1024,
  side: 4096,
  keepPerFile: 40,
  seconds: 30,
};

export interface PageRun {
  code: number | null;
  png: Buffer;
  timedOut: boolean;
  /** stopped for more output than a page's picture may have */
  tooBig?: boolean;
  /** The process couldn't start, such as no docker. */
  failed?: string;
}
export type PageRunner = (pdf: Buffer, page: number, dpi: number) => Promise<PageRun>;

/** The script that draws one page: whole numbers only, checked before they get here. */
export function pageScript(page: number, dpi: number): string {
  if (!Number.isInteger(page) || !Number.isInteger(dpi) || page < 1 || dpi < 1) throw new Error("page and dpi are whole numbers");
  return `cat > /tmp/in.pdf && pdftoppm -png -r ${dpi} -f ${page} -l ${page} -singlefile /tmp/in.pdf /tmp/page && cat /tmp/page.png`;
}

/** The container that draws a page: the text reader's (uploads.ts), with the page's script. */
export function pageDockerArgs(name: string, page: number, dpi: number, image = PDF_IMAGE): string[] {
  return dockerArgs(name, image, pageScript(page, dpi));
}

/** Runs the drawing in its container, with a time limit, and no more output than a page may have. */
export function pageDockerRunner(image = PDF_IMAGE, docker = "docker"): PageRunner {
  return (pdf, page, dpi) =>
    new Promise((resolve) => {
      const name = `cc-pdfpage-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const chunks: Buffer[] = [];
      let size = 0;
      let done = false;
      const p = spawn(docker, pageDockerArgs(name, page, dpi, image), { stdio: ["pipe", "pipe", "ignore"] });
      const finish = (r: Omit<PageRun, "png">) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ ...r, png: Buffer.concat(chunks) });
      };
      const stop = () => {
        p.kill("SIGKILL");
        spawn(docker, ["rm", "-f", name], { stdio: "ignore" }).on("error", () => {});
      };
      const timer = setTimeout(() => {
        stop();
        finish({ code: null, timedOut: true });
      }, PAGES.seconds * 1000);
      p.on("error", (e) => finish({ code: null, timedOut: false, failed: e.message }));
      p.stdout.on("data", (d: Buffer) => {
        size += d.length;
        if (size > PAGES.pngBytes) {
          stop();
          finish({ code: null, timedOut: false, tooBig: true });
          return;
        }
        chunks.push(d);
      });
      p.on("close", (code) => finish({ code, timedOut: false }));
      p.stdin.on("error", () => {});
      p.stdin.end(pdf);
    });
}

/** The drawing's output: the PNG, or the reason there is none. */
export function readPage(r: PageRun, dpi: number): { png: Buffer } | { reason: string } {
  if (r.failed) return { reason: "the PDF reader isn't available" };
  if (r.timedOut) return { reason: `it took longer than ${PAGES.seconds} seconds to draw the page` };
  if (r.tooBig) return { reason: `the page's picture is over ${PAGES.pngBytes / 1024 / 1024} MB at ${dpi} dpi: ask for a lower dpi` };
  if (r.code !== 0 || pictureType(r.png) !== "image/png") return { reason: "the page couldn't be drawn: the PDF may be damaged or encrypted" };
  const px = pictureSize(r.png);
  if (!px) return { reason: "the page couldn't be drawn: the PDF may be damaged or encrypted" };
  if (px.width > PAGES.side || px.height > PAGES.side)
    return { reason: `the page is ${px.width} × ${px.height} pixels at ${dpi} dpi, over ${PAGES.side} a side: ask for a lower dpi` };
  return { png: r.png };
}

/** A page and dpi asked for, as whole numbers in range, or the reason they aren't. */
export function pageAsked(rawPage: unknown, rawDpi: unknown, pages: number | null): { page: number; dpi: number } | { error: string; status: 400 | 404 } {
  const page = Number(rawPage);
  if (!Number.isInteger(page) || page < 1 || page > PAGES.maxPage) return { error: `page is a whole number from 1 to ${PAGES.maxPage}`, status: 400 };
  const dpi = rawDpi === undefined || rawDpi === null || rawDpi === "" ? PAGES.dpi : Number(rawDpi);
  if (!Number.isInteger(dpi) || dpi < PAGES.minDpi || dpi > PAGES.maxDpi) return { error: `dpi is a whole number from ${PAGES.minDpi} to ${PAGES.maxDpi}`, status: 400 };
  if (pages && page > pages) return { error: `the PDF has ${pages} page${pages === 1 ? "" : "s"}`, status: 404 };
  return { page, dpi };
}

const isPdfName = (name: string) => /\.pdf$/i.test(name);

export class PdfPages {
  readonly deps: { db: DB; dataDir: string };
  /** The process that draws a page; a test puts a stand-in here. */
  runner: PageRunner = pageDockerRunner();
  #chain: Promise<unknown> = Promise.resolve();

  constructor(deps: { db: DB; dataDir: string }) {
    this.deps = deps;
  }

  dir(fileId?: string): string {
    const root = join(this.deps.dataDir, "file-pages");
    return fileId ? join(root, fileId) : root;
  }

  /** The PDF's page count, when its text reader found it (uploads.ts), or null. */
  pageCount(fileId: string): number | null {
    const t = this.deps.db.prepare("SELECT pages FROM file_texts WHERE file_id = ?").get(fileId) as any;
    return t?.pages ?? null;
  }

  /**
   * One page of a PDF (a files row) as a PNG: from storage, or drawn now. Refuses a file that isn't
   * a PDF, and a page or dpi out of range, with the HTTP status to answer.
   */
  async page(r: { id: string; name: string }, rawPage: unknown, rawDpi?: unknown): Promise<{ png: Buffer; page: number; dpi: number; pages: number | null } | { error: string; status: 400 | 404 | 422 }> {
    if (!isPdfName(r.name)) return { error: `${r.name} isn't a PDF`, status: 400 };
    const pages = this.pageCount(r.id);
    const asked = pageAsked(rawPage, rawDpi, pages);
    if ("error" in asked) return asked;
    const { page, dpi } = asked;
    const path = join(this.dir(r.id), `${page}-${dpi}.png`);
    if (existsSync(path)) return { png: readFileSync(path), page, dpi, pages };
    const blob = join(filesDir(this.deps.dataDir), r.id);
    if (!existsSync(blob)) return { error: `${r.name} is missing from the server`, status: 422 };
    // one drawing at a time, as the text reader reads one PDF at a time
    const run = this.#chain.then(async () => {
      try {
        return readPage(await this.runner(readFileSync(blob), page, dpi), dpi);
      } catch {
        return readPage({ code: null, png: Buffer.alloc(0), timedOut: false, failed: "no reader" }, dpi);
      }
    });
    this.#chain = run.catch(() => undefined);
    const out = await run;
    if ("reason" in out) return { error: `${r.name}, page ${page}: ${out.reason}`, status: 422 };
    this.#keep(r.id, path, out.png);
    return { png: out.png, page, dpi, pages };
  }

  #keep(fileId: string, path: string, png: Buffer): void {
    // the file may have gone while its page was drawn
    if (!this.deps.db.prepare("SELECT 1 FROM files WHERE id = ?").get(fileId)) return;
    this.sweep();
    const dir = this.dir(fileId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (readdirSync(dir).length >= PAGES.keepPerFile) return;
    writeFileSync(path, png, { mode: 0o600 });
  }

  /** Removes a file's pictures. */
  remove(fileId: string): void {
    if (!/^f_[\w-]+$/.test(fileId)) return;
    rmSync(this.dir(fileId), { recursive: true, force: true });
  }

  /** Removes the pictures of files that are gone. Returns how many files' pictures it removed. */
  sweep(): number {
    const root = this.dir();
    if (!existsSync(root)) return 0;
    const has = this.deps.db.prepare("SELECT 1 FROM files WHERE id = ?");
    let n = 0;
    for (const d of readdirSync(root)) if (!has.get(d)) (rmSync(join(root, d), { recursive: true, force: true }), n++);
    return n;
  }
}

/** The response for a page's PNG: inline, as the image route serves a picture (taskimages.ts). */
export function pageResponse(c: any, name: string, out: { png: Buffer; page: number; pages: number | null }) {
  const file = `${name.replace(/\.pdf$/i, "")}-page-${out.page}.png`;
  const ascii = file.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return c.body(out.png, 200, {
    "content-type": "image/png",
    "content-disposition": `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file)}`,
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    "cache-control": "private, max-age=300",
    "cross-origin-resource-policy": "same-origin",
    ...(out.pages ? { "x-page-count": String(out.pages) } : {}),
  });
}

/** GET /api/service/files/:id/pages/:n, for a PDF in a chat of the service's (chatIds, drivenagents.ts). */
export function registerServicePages(api: Hono<any>, db: DB, pages: PdfPages, chatIds: (serviceId: string) => Set<string>): void {
  api.get("/api/service/files/:id/pages/:n", async (c) => {
    const s = (c as any).get("service") as ServiceAccount;
    const r = db.prepare("SELECT * FROM files WHERE id = ?").get(c.req.param("id")) as any;
    if (!r || !chatIds(s.id).has(r.chat_id)) return c.json({ error: "no such file" }, 404);
    const out = await pages.page(r, c.req.param("n"), c.req.query("dpi"));
    if ("error" in out) return c.json({ error: out.error }, out.status);
    return pageResponse(c, r.name, out);
  });
}
