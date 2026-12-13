// SPDX-License-Identifier: AGPL-3.0-only
// The Metrics page (web/src/screens/Metrics.tsx, web/src/modelmetrics.ts): a main navigation item for
// every signed-in person; range, bucket and agent choices; plain wording for each number; a note when
// metrics aren't set up and when there were no calls; tables with captions and column headers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ALL_AGENTS,
  DASH_NOTE,
  FIRST_VIEW,
  NOT_SET_UP,
  RANGE_CHOICES,
  bucketLabel,
  count,
  defaultBucket,
  emptyNote,
  failedNote,
  metricsPath,
  nextView,
  rate,
  seconds,
  viewerTimeZone,
} from "../web/src/modelmetrics.ts";
import { RANGES, BUCKETS } from "../server/src/modelmetrics.ts";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("the page offers the server's ranges, and starts at 24 hours by hour for all agents", () => {
  assert.deepEqual(RANGE_CHOICES.map((r) => r.value), [...RANGES]);
  assert.deepEqual(RANGE_CHOICES.map((r) => r.label), ["24 hours", "7 days", "30 days"]);
  assert.deepEqual(FIRST_VIEW, { range: "24h", bucket: "hour", agent: "" });
  assert.equal(defaultBucket("24h"), "hour");
  assert.equal(defaultBucket("7d"), "day");
  assert.equal(defaultBucket("30d"), "day");
  assert.ok((BUCKETS as readonly string[]).includes(defaultBucket("7d")));
});

test("switching range, bucket and agent: a new range starts at its own bucket, and both buckets stay open", () => {
  let v = nextView(FIRST_VIEW, { range: "7d" });
  assert.deepEqual(v, { range: "7d", bucket: "day", agent: "" });
  v = nextView(v, { bucket: "hour" });
  assert.deepEqual(v, { range: "7d", bucket: "hour", agent: "" }, "by hour over 7 days is allowed");
  v = nextView(v, { agent: "designer" });
  assert.deepEqual(v, { range: "7d", bucket: "hour", agent: "designer" });
  v = nextView(v, { range: "24h" });
  assert.deepEqual(v, { range: "24h", bucket: "hour", agent: "designer" }, "the agent stays when the range changes");
  assert.deepEqual(nextView(v, { range: "24h" }), v, "the same range changes nothing");
  v = nextView(v, { agent: "" });
  assert.equal(v.agent, "", "back to all agents");
});

test("the address for each view", () => {
  assert.equal(metricsPath(FIRST_VIEW), "/api/metrics/models?range=24h&bucket=hour");
  assert.equal(metricsPath({ range: "30d", bucket: "day", agent: "designer" }), "/api/metrics/models?range=30d&bucket=day&agent=designer");
  // The viewer's time zone goes along, so the gateway starts each day at the viewer's midnight.
  assert.equal(metricsPath({ range: "7d", bucket: "day", agent: "" }, "America/Los_Angeles"), "/api/metrics/models?range=7d&bucket=day&tz=America%2FLos_Angeles");
  assert.equal(typeof viewerTimeZone(), "string");
});

test("each number reads plainly, and no data reads as a dash", () => {
  assert.equal(count(12480), "12,480");
  assert.equal(count(null), "—");
  assert.equal(rate(41.53), "41.5 tokens/sec");
  assert.equal(rate(1234.4), "1,234 tokens/sec");
  assert.equal(rate(null), "—");
  assert.equal(seconds(350), "0.35 sec");
  assert.equal(seconds(12_340), "12.3 sec");
  assert.equal(seconds(75_000), "75 sec");
  assert.equal(seconds(null), "—");
  assert.equal(failedNote(3), "3 failed");
  assert.equal(failedNote(0), "");
  assert.equal(failedNote(null), "");
});

test("bucket labels: an hour and a day, both in the viewer's time", () => {
  assert.equal(bucketLabel("2026-01-02T15:00:00Z", "hour", "UTC"), "Jan 2, 3 PM");
  assert.equal(bucketLabel("2026-01-02T00:00:00Z", "day", "UTC"), "Jan 2");
  assert.equal(bucketLabel("not a time", "day"), "not a time");
  // The gateway starts a Los Angeles day at 08:00 UTC: the label is that day, not the UTC one.
  assert.equal(bucketLabel("2026-12-12T08:00:00Z", "day", "America/Los_Angeles"), "Dec 12");
  assert.equal(bucketLabel("2026-12-12T18:30:00Z", "day", "Asia/Kolkata"), "Dec 13");
  // The dash under the tables is explained, with why an answer may have no output speed.
  assert.match(DASH_NOTE, /dash/);
  assert.match(DASH_NOTE, /streamed/);
});

test("the notes: not set up, and no calls in the view", () => {
  assert.equal(NOT_SET_UP, "Metrics aren't set up for this workspace.");
  assert.equal(emptyNote(FIRST_VIEW), "No model calls in the last 24 hours.");
  assert.equal(emptyNote({ range: "7d", bucket: "day", agent: "designer" }), "designer made no model calls in the last 7 days.");
  assert.equal(ALL_AGENTS, "All agents");
});

test("the page is in the main navigation and its route, for everyone signed in", () => {
  const app = read("web/src/App.tsx");
  assert.match(app, /\{item\("metrics", "signal", "Metrics", "\/metrics"\)\}/);
  assert.match(app, /case "metrics":[\s\S]*?<MetricsScreen \/>/);
  // No role check guards the item: every signed-in person sees it.
  const line = app.split("\n").find((l) => l.includes('item("metrics"'))!;
  assert.doesNotMatch(line, /isAdmin|isBuilder|role/);
  const api = read("server/src/api.ts");
  const session = api.indexOf('throw new HttpError(401, "Please sign in")');
  const mounted = api.indexOf("registerModelMetrics(api)");
  assert.ok(session > 0 && mounted > session, "the route is mounted behind the session check");
});

test("the page shows totals and per-bucket tables with captions and headers, a loading state, the empty and not-set-up notes, and failed calls", () => {
  const page = read("web/src/screens/Metrics.tsx");
  for (const s of ["<caption>", 'scope="col"', "Totals for each route and model", "Output speed, median", "Output speed, slowest 10%", "First token, median", "First token, slowest 10%", "Tokens in", "Tokens out", "Loading metrics", "NOT_SET_UP", "emptyNote(view)", "failedNote(l.failed)", "ALL_AGENTS", "DASH_NOTE", "metricsPath(view, viewerTimeZone())", 'role="alert"']) {
    assert.ok(page.includes(s), s);
  }
  assert.doesNotMatch(page, /dangerouslySetInnerHTML/);
});
