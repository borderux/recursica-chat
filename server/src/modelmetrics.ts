// SPDX-License-Identifier: AGPL-3.0-only
// Model metrics: how each model performed, from the model gateway's own record of its calls. The
// gateway keeps one line per model call (time, route, model, the calling agent's key name, tokens,
// times, success; never a prompt or an answer) and serves summaries on a read-only endpoint with a
// key of its own. This server asks it on behalf of a signed-in person, so the key stays here.
//
// - GET /api/metrics/models?range=24h|7d|30d&bucket=hour|day[&agent=<name>][&tz=<time zone>] → 200,
//   for every signed-in person. tz, the viewer's IANA time zone, goes to the gateway, which then
//   groups each day from midnight to midnight there:
//     { configured: false } when no gateway is set up for metrics (the settings below are unset, or
//       the gateway has no metrics key: it answers 404), or
//     { configured: true, range, bucket, generatedAt, agents, rows, totals } where rows are per bucket,
//       route and model, totals per route and model over the range, each with calls, failed,
//       tokensIn, tokensOut, tpsMedian, tpsP10 (output tokens per second: the median and the slowest
//       10%), ttftMedianMs and ttftP90Ms (time to first token). Any number may be null.
//   400 for a range, bucket, agent or time zone this route doesn't take; the gateway is not asked.
//   502 with a plain sentence when the gateway refuses, fails or doesn't answer in time.
// Settings, read at each request: CIRCLECHAT_METRICS_URL, the gateway's base URL (http or https),
// and the key, from the file CIRCLECHAT_METRICS_KEY_FILE names (a plain file others can't read, and
// the group and others can't write: owner root, the server's group, mode 440 is fine) or else
// CIRCLECHAT_METRICS_KEY. Only the fields above reach the browser, never the key.
import type { Hono } from "hono";
import { readFileSync, statSync } from "node:fs";

export const RANGES = ["24h", "7d", "30d"] as const;
export const BUCKETS = ["hour", "day"] as const;
/** An agent's key name as the gateway records it: letters, digits, dot, dash and underscore. */
export const AGENT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ZONE = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/;

/** A time zone the browser sent, such as America/Los_Angeles, when it is one this server knows. */
export function timeZoneName(v: string): string | null {
  if (v.length > 64 || !ZONE.test(v)) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: v });
    return v;
  } catch {
    return null;
  }
}
/** How long the gateway has to answer. Changed by the tests only. */
export const metricsTiming = { timeoutMs: 8000 };

export const NOT_AVAILABLE = "Metrics aren't available right now. Try again in a minute.";
export const KEY_REFUSED = "Metrics aren't available: the model gateway refused this server's key.";

type Env = Record<string, string | undefined>;

export interface MetricsLine {
  route: string;
  model: string;
  calls: number | null;
  failed: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  tpsMedian: number | null;
  tpsP10: number | null;
  ttftMedianMs: number | null;
  ttftP90Ms: number | null;
}

/** The gateway's URL and key, or null when either is missing or unusable. */
export function metricsSettings(env: Env = process.env): { url: string; key: string } | null {
  const url = String(env.CIRCLECHAT_METRICS_URL ?? "").trim().replace(/\/+$/, "");
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  } catch {
    return null;
  }
  let key = "";
  const file = String(env.CIRCLECHAT_METRICS_KEY_FILE ?? "").trim();
  if (file) {
    try {
      const st = statSync(file);
      if (!st.isFile() || (st.mode & 0o026) !== 0) return null; // others could read it, or the group or others change it
      key = readFileSync(file, "utf8").trim();
    } catch {
      return null;
    }
  } else key = String(env.CIRCLECHAT_METRICS_KEY ?? "").trim();
  if (!key || /\s/.test(key)) return null;
  return { url, key };
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const text = (v: unknown, max = 200): string => (typeof v === "string" ? v.slice(0, max) : "");

/** One row or total, with only the fields the contract names. */
function line(r: any): MetricsLine {
  return {
    route: text(r?.route),
    model: text(r?.model),
    calls: num(r?.calls),
    failed: num(r?.failed),
    tokensIn: num(r?.tokens_in),
    tokensOut: num(r?.tokens_out),
    tpsMedian: num(r?.tps_median),
    tpsP10: num(r?.tps_p10),
    ttftMedianMs: num(r?.ttft_median_ms),
    ttftP90Ms: num(r?.ttft_p90_ms),
  };
}

/** The gateway's summary, reduced to what the page shows. */
export function cleanSummary(body: any, asked: { range: string; bucket: string }) {
  const list = (v: unknown) => (Array.isArray(v) ? v : []);
  return {
    configured: true as const,
    range: RANGES.includes(body?.range) ? body.range : asked.range,
    bucket: BUCKETS.includes(body?.bucket) ? body.bucket : asked.bucket,
    generatedAt: text(body?.generated_at, 40),
    agents: list(body?.agents).filter((a): a is string => typeof a === "string" && AGENT_NAME.test(a)),
    rows: list(body?.rows).map((r) => ({ start: text(r?.start, 40), ...line(r) })),
    totals: list(body?.totals).map(line),
  };
}

export function registerModelMetrics(api: Hono<any>, opts: { env?: () => Env } = {}): void {
  const env = opts.env ?? (() => process.env);
  api.get("/api/metrics/models", async (c) => {
    const range = c.req.query("range") ?? "24h";
    const bucket = c.req.query("bucket") ?? (range === "24h" ? "hour" : "day");
    const agent = c.req.query("agent") ?? "";
    const tz = c.req.query("tz") ?? "";
    if (!(RANGES as readonly string[]).includes(range)) return c.json({ error: "range must be 24h, 7d or 30d" }, 400);
    if (!(BUCKETS as readonly string[]).includes(bucket)) return c.json({ error: "bucket must be hour or day" }, 400);
    if (agent && !AGENT_NAME.test(agent)) return c.json({ error: "that isn't an agent name" }, 400);
    if (tz && !timeZoneName(tz)) return c.json({ error: "tz must be a time zone, such as America/Los_Angeles" }, 400);
    const s = metricsSettings(env());
    if (!s) return c.json({ configured: false });
    const q = new URLSearchParams({ range, bucket });
    if (agent) q.set("agent", agent);
    if (tz) q.set("tz", tz);
    let res: Response;
    try {
      res = await fetch(`${s.url}/metrics/v1/summary?${q}`, {
        headers: { authorization: `Bearer ${s.key}`, accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(metricsTiming.timeoutMs),
      });
    } catch (e) {
      console.error(`metrics: the gateway didn't answer: ${(e as Error).name}`);
      return c.json({ error: NOT_AVAILABLE }, 502);
    }
    if (res.status === 404) return c.json({ configured: false });
    if (res.status === 401 || res.status === 403) {
      console.error(`metrics: the gateway refused the key (${res.status})`);
      return c.json({ error: KEY_REFUSED }, 502);
    }
    let body: any;
    try {
      body = res.ok ? await res.json() : null;
    } catch {
      body = null;
    }
    if (!res.ok || !body || typeof body !== "object") {
      console.error(`metrics: the gateway answered ${res.status}`);
      return c.json({ error: NOT_AVAILABLE }, 502);
    }
    return c.json(cleanSummary(body, { range, bucket }));
  });
}
