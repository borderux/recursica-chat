// SPDX-License-Identifier: AGPL-3.0-only
// The page's icons: the browser tab, the phone's home screen, an installed app and its notifications, and
// /favicon.ico for a browser that asks for it by itself. Each is a file of this repo that the server sends to
// anyone, the sign-in page included, and never an address on another site. Browsers keep an icon for long, so a
// new drawing gets new file names (chat-2, chat-3), and favicon.ico a new number in its address.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { staticHandler } from "../server/src/api.ts";

const WEB = join(import.meta.dirname, "..", "web");
const page = readFileSync(join(WEB, "index.html"), "utf8");
const icons = [...page.matchAll(/<link rel="(icon|apple-touch-icon)"[^>]*href="([^"]+)"[^>]*>/g)].map(([tag, rel, href]) => ({ tag, rel, href }));
const app = JSON.parse(readFileSync(join(WEB, "public", "manifest.webmanifest"), "utf8")).icons.map((i: { src: string }) => i.src) as string[];
const said = [...readFileSync(join(WEB, "public", "sw.js"), "utf8").matchAll(/(?:icon|badge): "([^"]+)"/g)].map((m) => m[1]);

test("the page names one drawing for a tab, light or dark, an .ico for browsers without SVG, and the home screen", () => {
  assert.deepEqual(icons.map((i) => i.href), ["/favicon.ico?v=2", "/icons/chat-2.svg", "/icons/chat-2-touch.png"]);
  assert.doesNotMatch(page, /prefers-color-scheme/);
  assert.equal(icons[2].rel, "apple-touch-icon");
});

test("each icon is this server's own file, served as a picture", () => {
  // web/public is copied into web/dist by the build, so the same handler serves it
  const serve = staticHandler(join(WEB, "public"));
  assert.deepEqual([app.length, said.length], [3, 2]);
  for (const href of [...icons.map((i) => i.href), ...app, ...said, "/apple-touch-icon.png"]) {
    assert.match(href, /^\/[\w./-]+(\?v=\d+)?$/, `${href}: a file here, not another site's`);
    const f = serve(href.split("?")[0]);
    assert.ok(f, `${href} is missing`);
    assert.match(f.type, /^image\//, href);
    const starts = f.body.subarray(0, 4).toString("latin1");
    assert.equal(starts, href.includes(".svg") ? "<svg" : href.includes(".ico") ? "\0\0\x01\0" : "\x89PNG", `${href} holds a picture`);
  }
});
