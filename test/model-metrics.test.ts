// SPDX-License-Identifier: AGPL-3.0-only
// The Metrics route (server/src/modelmetrics.ts): every signed-in person reads the model gateway's
// summaries through this server, with the gateway's key kept here. Unset settings say "not set up";
// a bad range, bucket or agent is refused before the gateway is asked; a gateway that fails, refuses
// the key or doesn't answer in time gives a plain sentence, never a stack or the key.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { startApp, setupOwner, fakeServer, Client, type Harness } from "./helpers.ts";
import { KEY_REFUSED, NOT_AVAILABLE, metricsSettings, metricsTiming } from "../server/src/modelmetrics.ts";

const KEY = "example-metrics-key-0123456789abcdef";

const SUMMARY = {
  range: "24h",
  bucket: "hour",
  generated_at: "2026-01-02T03:04:05Z",
  agents: ["designer", "other", "bad name with spaces"],
  rows: [
    { start: "2026-01-02T02:00:00Z", route: "example-route", model: "example-model", calls: 4, failed: 1, tokens_in: 1200, tokens_out: 800, tps_median: 41.5, tps_p10: 22.25, ttft_median_ms: 350, ttft_p90_ms: 900, prompt: "never shown" },
  ],
  totals: [{ route: "example-route", model: "example-model", calls: 4, failed: 1, tokens_in: 1200, tokens_out: 800, tps_median: 41.5, tps_p10: null, ttft_median_ms: 350, ttft_p90_ms: 900, key: KEY }],
};

const SETTINGS = ["CIRCLECHAT_METRICS_URL", "CIRCLECHAT_METRICS_KEY", "CIRCLECHAT_METRICS_KEY_FILE"];
function withSettings(values: Record<string, string>): () => void {
  const before = Object.fromEntries(SETTINGS.map((k) => [k, process.env[k]]));
  for (const k of SETTINGS) delete process.env[k];
  Object.assign(process.env, values);
  return () => {
    for (const k of SETTINGS) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
  };
}

async function member(h: Harness, owner: Client): Promise<Client> {
  const r = await owner.post("/api/users", { email: "person-a@example.com", name: "Person A", password: "example-password-1", role: "member" });
  assert.equal(r.status, 200);
  const c = new Client(h.url);
  assert.equal((await c.post("/api/login", { email: "person-a@example.com", password: "example-password-1" })).status, 200);
  return c;
}

test("signed out, the route is refused; with no settings, a member is told metrics aren't set up", async () => {
  const restore = withSettings({});
  const h = await startApp();
  try {
    assert.equal((await new Client(h.url).get("/api/metrics/models")).status, 401);
    const owner = await setupOwner(h);
    const m = await member(h, owner);
    const r = await m.get("/api/metrics/models?range=7d");
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { configured: false });
  } finally {
    await h.close();
    restore();
  }
});

test("a member gets the gateway's summary, asked with the key; only the named fields come back, never the key", async () => {
  const gw = await fakeServer(() => ({ body: SUMMARY }));
  const restore = withSettings({ CIRCLECHAT_METRICS_URL: gw.url + "/", CIRCLECHAT_METRICS_KEY: KEY });
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const m = await member(h, owner);
    const r = await m.get("/api/metrics/models?range=24h&bucket=hour&agent=designer");
    assert.equal(r.status, 200);
    assert.equal(gw.calls.length, 1);
    const call = gw.calls[0];
    assert.equal(call.method, "GET");
    assert.equal(call.headers.authorization, `Bearer ${KEY}`);
    const asked = new URL(call.url, "http://gateway");
    assert.equal(asked.pathname, "/metrics/v1/summary");
    assert.deepEqual(Object.fromEntries(asked.searchParams), { range: "24h", bucket: "hour", agent: "designer" });
    assert.ok(!JSON.stringify(r.json).includes(KEY), "the key never reaches the browser");
    assert.ok(!JSON.stringify(r.json).includes("never shown"), "fields the contract doesn't name are dropped");
    assert.deepEqual(r.json.agents, ["designer", "other"], "a name that isn't an agent name is dropped");
    assert.deepEqual(r.json.totals, [{ route: "example-route", model: "example-model", calls: 4, failed: 1, tokensIn: 1200, tokensOut: 800, tpsMedian: 41.5, tpsP10: null, ttftMedianMs: 350, ttftP90Ms: 900 }]);
    assert.equal(r.json.rows[0].start, "2026-01-02T02:00:00Z");
    assert.equal(r.json.configured, true);
    // The default bucket follows the range: by hour for 24 hours, by day for longer.
    await m.get("/api/metrics/models?range=30d");
    assert.deepEqual(Object.fromEntries(new URL(gw.calls[1].url, "http://gateway").searchParams), { range: "30d", bucket: "day" });
    // The viewer's time zone goes to the gateway as it came.
    await m.get("/api/metrics/models?range=7d&bucket=day&tz=" + encodeURIComponent("America/Los_Angeles"));
    assert.deepEqual(Object.fromEntries(new URL(gw.calls[2].url, "http://gateway").searchParams), { range: "7d", bucket: "day", tz: "America/Los_Angeles" });
  } finally {
    await h.close();
    await gw.close();
    restore();
  }
});

test("a range, bucket, agent or time zone the route doesn't take is refused, and the gateway isn't asked", async () => {
  const gw = await fakeServer(() => ({ body: SUMMARY }));
  const restore = withSettings({ CIRCLECHAT_METRICS_URL: gw.url, CIRCLECHAT_METRICS_KEY: KEY });
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    for (const q of ["range=1y", "bucket=minute", "agent=" + encodeURIComponent("../x"), "agent=" + encodeURIComponent("a b"), "agent=" + "a".repeat(65), "tz=" + encodeURIComponent("Not/AZone"), "tz=" + encodeURIComponent("../etc"), "tz=" + encodeURIComponent("America/Los Angeles"), "tz=" + "a".repeat(65)]) {
      const r = await owner.get(`/api/metrics/models?${q}`);
      assert.equal(r.status, 400, q);
    }
    assert.equal(gw.calls.length, 0);
  } finally {
    await h.close();
    await gw.close();
    restore();
  }
});

test("the gateway failing, refusing the key, having no metrics, or not answering in time", async () => {
  let answer: { status?: number; body?: any } = { status: 500, body: { error: "stack at line 1" } };
  const gw = await fakeServer(() => answer);
  // A gateway that takes the request and never answers.
  const silent: Server = createServer(() => {});
  await new Promise<void>((r) => silent.listen(0, "127.0.0.1", r));
  const silentUrl = `http://127.0.0.1:${(silent.address() as AddressInfo).port}`;
  const restore = withSettings({ CIRCLECHAT_METRICS_URL: gw.url, CIRCLECHAT_METRICS_KEY: KEY });
  const h = await startApp();
  const timeout = metricsTiming.timeoutMs;
  try {
    const owner = await setupOwner(h);
    let r = await owner.get("/api/metrics/models");
    assert.equal(r.status, 502);
    assert.equal(r.json.error, NOT_AVAILABLE);
    assert.ok(!JSON.stringify(r.json).includes("stack"));
    answer = { status: 401, body: { error: "no" } };
    r = await owner.get("/api/metrics/models");
    assert.equal(r.status, 502);
    assert.equal(r.json.error, KEY_REFUSED);
    answer = { status: 404, body: {} };
    r = await owner.get("/api/metrics/models");
    assert.deepEqual(r.json, { configured: false }, "a gateway with no metrics key: not set up");
    answer = { status: 200, body: "not json" };
    r = await owner.get("/api/metrics/models");
    assert.equal(r.status, 502);
    process.env.CIRCLECHAT_METRICS_URL = silentUrl;
    metricsTiming.timeoutMs = 300;
    const started = Date.now();
    r = await owner.get("/api/metrics/models");
    assert.equal(r.status, 502);
    assert.equal(r.json.error, NOT_AVAILABLE);
    assert.ok(Date.now() - started < 5000, "the route gives up on a silent gateway");
  } finally {
    metricsTiming.timeoutMs = timeout;
    await h.close();
    await gw.close();
    silent.closeAllConnections?.();
    await new Promise<void>((r) => silent.close(() => r()));
    restore();
  }
});

test("the settings: an http(s) URL and a key, from a file others can't read or anyone but its owner change, or the setting; anything else is not set up", () => {
  const dir = mkdtempSync(join(tmpdir(), "cc-metrics-"));
  try {
    const file = join(dir, "metrics.key");
    writeFileSync(file, KEY + "\n", { mode: 0o600 });
    assert.deepEqual(metricsSettings({ CIRCLECHAT_METRICS_URL: "http://gateway.example:4000/", CIRCLECHAT_METRICS_KEY_FILE: file }), { url: "http://gateway.example:4000", key: KEY });
    assert.deepEqual(metricsSettings({ CIRCLECHAT_METRICS_URL: "https://gateway.example", CIRCLECHAT_METRICS_KEY: KEY }), { url: "https://gateway.example", key: KEY });
    const open = join(dir, "open.key");
    writeFileSync(open, KEY, { mode: 0o644 });
    assert.equal(metricsSettings({ CIRCLECHAT_METRICS_URL: "http://gateway.example", CIRCLECHAT_METRICS_KEY_FILE: open }), null, "a key file others can read");
    // A key file the server's group may read, as when root owns it and the server reads it through
    // its group: read. One the group or others could change: refused.
    const shared = join(dir, "shared.key");
    writeFileSync(shared, KEY + "\n");
    chmodSync(shared, 0o440);
    assert.deepEqual(metricsSettings({ CIRCLECHAT_METRICS_URL: "http://gateway.example", CIRCLECHAT_METRICS_KEY_FILE: shared }), { url: "http://gateway.example", key: KEY }, "a key file the group can read");
    for (const mode of [0o460, 0o402, 0o404]) {
      chmodSync(shared, mode);
      assert.equal(metricsSettings({ CIRCLECHAT_METRICS_URL: "http://gateway.example", CIRCLECHAT_METRICS_KEY_FILE: shared }), null, `a key file with mode ${mode.toString(8)}`);
    }
    assert.equal(metricsSettings({ CIRCLECHAT_METRICS_URL: "http://gateway.example", CIRCLECHAT_METRICS_KEY_FILE: join(dir, "missing") }), null);
    assert.equal(metricsSettings({ CIRCLECHAT_METRICS_URL: "file:///etc/passwd", CIRCLECHAT_METRICS_KEY: KEY }), null);
    assert.equal(metricsSettings({ CIRCLECHAT_METRICS_URL: "not a url", CIRCLECHAT_METRICS_KEY: KEY }), null);
    assert.equal(metricsSettings({ CIRCLECHAT_METRICS_URL: "http://gateway.example" }), null, "no key");
    assert.equal(metricsSettings({ CIRCLECHAT_METRICS_KEY: KEY }), null, "no URL");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
