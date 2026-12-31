// SPDX-License-Identifier: AGPL-3.0-only
// Every time that counts, and every time that says how long something took, reads the same: "50s", "1m 15s",
// "1h 31m 50s" (web/src/workclock.ts). The last test looks for any other way of writing one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { clockText, measuredText } from "../web/src/workclock.ts";

const S = 1000, M = 60 * S, H = 60 * M;

test("a duration leaves out zero parts at the front, and keeps those behind", () => {
  const all: [number, string][] = [
    [-5, "0s"], [0, "0s"], [999, "0s"], [50 * S, "50s"], [M - 1, "59s"],
    [M, "1m 0s"], [M + 15 * S, "1m 15s"], [2 * M, "2m 0s"], [H - 1, "59m 59s"],
    [H, "1h 0m 0s"], [H + 5 * S, "1h 0m 5s"], [H + 31 * M + 50 * S, "1h 31m 50s"], [26 * H, "26h 0m 0s"],
  ];
  for (const [ms, text] of all) assert.equal(clockText(ms), text);
});

test("a measured average keeps parts of a second below a minute", () => {
  for (const [ms, text] of [[0, "0.00s"], [350, "0.35s"], [9_994, "9.99s"], [9_996, "10.0s"], [12_340, "12.3s"], [59_960, "1m 0s"], [75_000, "1m 15s"]] as [number, string][]) assert.equal(measuredText(ms), text);
});

test("its digits have one width everywhere it stands", () => {
  const css = readFileSync(new URL("../web/src/workclock.css", import.meta.url), "utf8");
  assert.match(css, /\.work-clock \{[^}]*tabular-nums/);
});

test("nothing in the web app writes a duration in a way of its own", () => {
  const src = new URL("../web/src", import.meta.url).pathname;
  // the time of day and dates (schedule.ts), and how long AGO something was, which is a moment and no duration (ago)
  const fine: Record<string, RegExp> = { "workclock.ts": /./, "schedule.ts": /pad2|Every \$\{/, "ui/ui.tsx": / ago`/ };
  const own = [
    /padStart\(2/,
    /\$\{[^}]*\} ?(?:h|m|s|min|mins|sec|secs|hours?|minutes?|seconds?)(?=[`"' .,;)<]|$)/,
    /\{[^{}]*\} ?(?:min|mins|sec|secs|hours?|minutes?|seconds?)\s*(?:<|$)/,
  ];
  const found: string[] = [];
  for (const f of readdirSync(src, { recursive: true, encoding: "utf8" })) {
    if (!/\.tsx?$/.test(f)) continue;
    readFileSync(join(src, f), "utf8").split("\n").forEach((line, n) => {
      if (/^\s*(?:\/\/|\*|\/\*)/.test(line)) return;
      if (own.some((x) => x.test(line)) && !fine[relative(src, join(src, f))]?.test(line)) found.push(`${f}:${n + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
  assert.deepEqual(found, [], "use clockText or measuredText (web/src/workclock.ts)");
});
