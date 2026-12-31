// SPDX-License-Identifier: AGPL-3.0-only
// CIRCLECHAT_ENVIRONMENT_LABEL (server/src/pagetitle.ts): each HTML page the server serves names the
// environment first in its <title>, HTML-escaped, and so does the manifest. Scripts and styles are served as they are. A bad label
// stops the server at start.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { environmentLabel, environmentName, pageTitle, withAppName, escapeHtml, withTitle, titledStatic } from "../server/src/pagetitle.ts";
import { staticHandler } from "../server/src/api.ts";

const label = (v: string) => ({ CIRCLECHAT_ENVIRONMENT_LABEL: v });

test("unset or empty: the plain name", () => {
  assert.equal(environmentLabel({}), null);
  assert.equal(environmentLabel(label("")), null);
  assert.equal(environmentLabel(label("   ")), null);
  assert.equal(pageTitle({}), "Recursica Chat");
  assert.equal(pageTitle(label(" ")), "Recursica Chat");
});

test("set: the trimmed label, a hyphen, and the product's name", () => {
  assert.equal(environmentLabel(label("  staging ")), "staging");
  assert.equal(pageTitle(label("staging")), "staging - Recursica Chat");
  assert.equal(pageTitle(label("Example Co test")), "Example Co test - Recursica Chat");
});

test("the label counts before the workspace's name, which counts when there is no label", () => {
  assert.equal(environmentName("staging", "Acme"), "staging");
  assert.equal(environmentName(null, "Acme"), "Acme");
  assert.equal(pageTitle(label("staging"), "Acme"), "staging - Recursica Chat");
  assert.equal(pageTitle({}, " Acme\n "), "Acme - Recursica Chat");
  assert.equal(pageTitle({}, "  "), "Recursica Chat");
});

test("more than 60 characters stops the server, naming the setting", () => {
  assert.equal(environmentLabel(label("a".repeat(60))), "a".repeat(60));
  assert.equal(environmentLabel(label(` ${"a".repeat(60)} `)), "a".repeat(60), "trimmed first");
  assert.equal(environmentLabel(label("é".repeat(60))), "é".repeat(60), "characters, not bytes");
  assert.throws(() => environmentLabel(label("a".repeat(61))), /CIRCLECHAT_ENVIRONMENT_LABEL: longer than 60 characters/);
});

test("a control character stops the server, naming the setting", () => {
  for (const bad of ["acme\nstaging", "acme\rstaging", "acme\tstaging", "acme\u0000", "acme\u001b[31m", "acme\u007f", "acme\u0085x"])
    assert.throws(() => environmentLabel(label(bad)), /CIRCLECHAT_ENVIRONMENT_LABEL: has a control character/, JSON.stringify(bad));
  assert.throws(() => pageTitle(label("acme\nstaging")), /CIRCLECHAT_ENVIRONMENT_LABEL/);
});

test("escaping: & < > \" ' in the page; $ taken as it is", () => {
  assert.equal(escapeHtml(`a&b<c>d"e'f`), "a&amp;b&lt;c&gt;d&quot;e&#39;f");
  const page = "<html><head><title>Old</title></head><body></body></html>";
  assert.equal(withTitle(page, `Recursica Chat - <script>"x"&'y'</script>`), "<html><head><title>Recursica Chat - &lt;script&gt;&quot;x&quot;&amp;&#39;y&#39;&lt;/script&gt;</title></head><body></body></html>");
  assert.equal(withTitle(page, "Recursica Chat - $& $1 $$"), "<html><head><title>Recursica Chat - $&amp; $1 $$</title></head><body></body></html>");
  assert.equal(withTitle("<TITLE>\n Old \n</TITLE>", "New"), "<title>New</title>", "any case, across lines");
  assert.equal(withTitle("<p>no title</p>", "New"), "<p>no title</p>", "a page with no title is left as it is");
});

test("served: index.html and the SPA fallback get the title; scripts and styles are untouched", () => {
  const dist = mkdtempSync(join(tmpdir(), "page-title-"));
  try {
    const index = '<!doctype html><html><head><meta charset="utf-8"><title>Recursica Chat</title></head><body><div id="root"></div></body></html>';
    const js = 'document.body.innerHTML = "<title>keep</title>";';
    const css = "/* <title>keep</title> */ body { margin: 0 }";
    writeFileSync(join(dist, "index.html"), index);
    mkdirSync(join(dist, "assets"));
    writeFileSync(join(dist, "assets", "app.js"), js);
    writeFileSync(join(dist, "assets", "app.css"), css);

    const serve = titledStatic(staticHandler(dist), label("acme <staging>"));
    const want = "<title>acme &lt;staging&gt; - Recursica Chat</title>";
    for (const path of ["/", "/index.html", "/chats/c_1", "/settings?tab=people"]) {
      const f = serve(path)!;
      assert.match(f.type, /^text\/html/, path);
      const body = f.body.toString("utf8");
      assert.ok(body.includes(want), `${path}: ${body}`);
      assert.equal(body.match(/<title>/g)!.length, 1, path);
    }
    assert.equal(serve("/assets/app.js")!.body.toString("utf8"), js);
    assert.equal(serve("/assets/app.css")!.body.toString("utf8"), css);
    assert.equal(readFileSync(join(dist, "index.html"), "utf8"), index, "the file on disk is unchanged");

    const plain = titledStatic(staticHandler(dist), {});
    assert.ok(plain("/")!.body.toString("utf8").includes("<title>Recursica Chat</title>"));
    assert.equal(titledStatic(() => null, {})("/"), null, "web app not built: still nothing");

    // the workspace's name as it is at each loading
    let name = "";
    const named = titledStatic(staticHandler(dist), {}, () => name);
    const title = () => /<title>(.*)<\/title>/.exec(named("/")!.body.toString("utf8"))![1];
    assert.equal(title(), "Recursica Chat");
    name = "Acme";
    assert.equal(title(), "Acme - Recursica Chat");

    // an installed app has the same name; the rest of its manifest stays
    writeFileSync(join(dist, "manifest.webmanifest"), readFileSync(join(import.meta.dirname, "..", "web", "public", "manifest.webmanifest")));
    const app = JSON.parse(serve("/manifest.webmanifest")!.body.toString("utf8"));
    assert.deepEqual([app.name, app.short_name, app.start_url, app.icons.length], ["acme <staging> - Recursica Chat", "acme <staging> - Recursica Chat", "/", 3]);
    assert.equal(withAppName("not JSON", "x"), "not JSON");

    assert.throws(() => titledStatic(staticHandler(dist), label("a".repeat(61))), /CIRCLECHAT_ENVIRONMENT_LABEL/, "read at start");
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
});
