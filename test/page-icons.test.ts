// SPDX-License-Identifier: AGPL-3.0-only
// The page's icons: the browser tab (light and dark), the phone's home screen, and /favicon.ico for a
// browser that asks for it by itself. Each is a file of this repo that the server sends to anyone, the
// sign-in page included, and never an address on another site.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { staticHandler } from "../server/src/api.ts";

const WEB = join(import.meta.dirname, "..", "web");
const page = readFileSync(join(WEB, "index.html"), "utf8");
const icons = [...page.matchAll(/<link rel="(icon|apple-touch-icon)"[^>]*href="([^"]+)"[^>]*>/g)].map(([tag, rel, href]) => ({ tag, rel, href }));

test("the page names an icon for a light tab, a dark tab, any other browser, and the home screen", () => {
  assert.deepEqual(
    icons.map((i) => i.href),
    ["/favicon-light.png", "/favicon-dark.png", "/favicon.ico", "/apple-touch-icon.png"],
  );
  assert.match(icons[0].tag, /prefers-color-scheme: light/);
  assert.match(icons[1].tag, /prefers-color-scheme: dark/);
  assert.equal(icons[3].rel, "apple-touch-icon");
});

test("each icon is this server's own file, served as a picture", () => {
  // web/public is copied into web/dist by the build, so the same handler serves it
  const serve = staticHandler(join(WEB, "public"));
  for (const { href } of icons) {
    assert.match(href, /^\/[\w.-]+$/, `${href}: a file here, not another site's`);
    const f = serve(href);
    assert.ok(f, `${href} is missing`);
    assert.match(f.type, /^image\//, href);
    assert.equal(f.body.subarray(1, 4).toString("latin1"), "PNG", `${href} holds a picture`);
  }
});
