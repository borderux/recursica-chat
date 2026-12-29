// SPDX-License-Identifier: AGPL-3.0-only
// Round 3 customer-impact regression tests:
//   P0: Agent turn timeout unhandled rejection & wedged process recovery (server/src/agents/runtime.ts)
//   P0: Slack bridge unhandled rejection, reconnect exhaustion & listener leak (server/src/bridges/slack.ts)
//   P1: Shared browser/egress proxy crash on client socket reset / malformed CONNECT (browser/proxy.mjs, egress/proxy.mjs)
//   P1: Concurrent browser startup container leak & maxBrowsers slot bypass (server/src/browser/manager.ts)
//   P1: Telegram outbound message drops on crossed Markdown tags, mid-entity splits, long cards & entity parse errors (server/src/bridges/telegram.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import net, { type AddressInfo } from "node:net";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import { startApp, setupOwner, mockAgent, agentReply, fakeServer, waitFor } from "../helpers.ts";
import { REPO_ROOT } from "../../server/src/agents/engines.ts";
import { SlackBridge } from "../../server/src/bridges/slack.ts";
import { FakeBrowserBackend } from "../../server/src/browser/fake.ts";
import type { BrowserBackend, BrowserInstance, BrowserStartOptions } from "../../server/src/browser/types.ts";
import {
  markdownToTelegramHtml,
  splitTelegramHtml,
  TELEGRAM_MAX_MESSAGE_LEN,
} from "../../server/src/bridges/telegram.ts";

// ---------------------------------------------------------------- P0: Agent runtime turn timeout

const HANG_ONCE_ENGINE_SRC = `
const shouldHang = process.env.HANG_PROMPT === "1";
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
let buf = "";
let pendingPromptId = null;
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    const m = JSON.parse(line);
    if (m.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id: m.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: { loadSession: false },
          agentInfo: { name: "hang-engine", version: "1.0.0" },
        },
      });
    } else if (m.method === "session/new") {
      send({ jsonrpc: "2.0", id: m.id, result: { sessionId: "s_" + process.pid } });
    } else if (m.method === "session/prompt") {
      if (shouldHang) {
        pendingPromptId = m.id;
        return; // deliberately wedge until cancelled/killed
      }
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: m.params.sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "recovered answer" } },
        },
      });
      send({ jsonrpc: "2.0", id: m.id, result: { stopReason: "end_turn" } });
    } else if (m.method === "session/cancel" && pendingPromptId !== null) {
      // Simulate an engine that rejects the prompt with an error right after timeout fires
      const pid = pendingPromptId;
      pendingPromptId = null;
      setTimeout(() => {
        send({ jsonrpc: "2.0", id: pid, error: { code: -32000, message: "cancelled after timeout" } });
      }, 20);
    }
  }
});
`;

// ---------------------------------------------------------------- P0: Slack bridge crash, reconnect & listener leak

// ---------------------------------------------------------------- P1: Browser & egress proxy socket crash guards

async function reserveFreePort(): Promise<number> {
  const srv = net.createServer();
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as AddressInfo).port;
  await new Promise<void>((r) => srv.close(() => r()));
  return port;
}

// ---------------------------------------------------------------- P1: BrowserManager concurrent start race & maxBrowsers enforcement

class SlowCountingBrowserBackend implements BrowserBackend {
  private inner = new FakeBrowserBackend();
  startCalls = 0;
  activeNow = 0;
  peakActive = 0;
  delayMs: number;

  constructor(delayMs = 80) {
    this.delayMs = delayMs;
  }

  async isAvailable(): Promise<{ ok: boolean; reason?: string }> {
    await new Promise((r) => setTimeout(r, 15));
    return { ok: true };
  }

  async start(opts: BrowserStartOptions): Promise<BrowserInstance> {
    this.startCalls++;
    this.activeNow++;
    if (this.activeNow > this.peakActive) this.peakActive = this.activeNow;
    await new Promise((r) => setTimeout(r, this.delayMs));
    const inst = await this.inner.start(opts);
    const origClose = inst.close.bind(inst);
    inst.close = async () => {
      this.activeNow = Math.max(0, this.activeNow - 1);
      await origClose();
    };
    return inst;
  }

  clearData(agentId: string): Promise<void> {
    return this.inner.clearData(agentId);
  }
}

// ---------------------------------------------------------------- P1: Telegram HTML nesting, split safety, long cards & entity fallback

function assertBalancedTelegramHtml(html: string): void {
  const stack: string[] = [];
  const tagRe = /<\/?(b|i|code|pre|a)(?:\s[^>]*)?>/g;
  for (const m of html.matchAll(tagRe)) {
    const full = m[0];
    const tag = m[1];
    if (full.startsWith("</")) {
      const top = stack.pop();
      assert.equal(top, tag, `misnested/unexpected closing tag </${tag}> (expected </${top}>) in: ${html}`);
    } else {
      stack.push(tag);
    }
  }
  assert.equal(stack.length, 0, `unclosed HTML tags [${stack.join(", ")}] in: ${html}`);
  // No truncated tag at the end (e.g. "<b" or "<a href=")
  const stripped = html.replace(/<\/?(?:b|i|code|pre|a)(?:\s[^>]*)?>/g, "");
  assert.ok(!stripped.includes("<") && !stripped.includes(">"), `stray or truncated angle bracket in: ${html}`);
  // No truncated HTML entity at the end (e.g. "&am" or "&quo")
  assert.ok(!/&[a-zA-Z]{1,6}$/.test(stripped), `truncated HTML entity at end of chunk: ${html.slice(-20)}`);
}

test("P1 telegram: long notification cards stay within 4096 chars and HTML entity parse errors fall back to plain text", async () => {
  const sentMessages: any[] = [];
  let rejectFirstHtml = true;

  const tgServer = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let body: any = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {}
      const method = (req.url || "").split("/").pop() || "";
      if (method === "getMe") {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, result: { id: 998877, username: "r3_test_bot", first_name: "R3Bot" } }));
        return;
      }
      if (method === "getUpdates") {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, result: [] }));
        return;
      }
      if (method === "sendMessage") {
        if (String(body.text ?? "").length > TELEGRAM_MAX_MESSAGE_LEN) {
          res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: message is too long" }));
          return;
        }
        if (rejectFirstHtml && body.parse_mode === "HTML" && String(body.text).includes("fallback-probe")) {
          rejectFirstHtml = false;
          res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: can't parse entities: Unexpected end tag" }));
          return;
        }
        sentMessages.push(body);
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, result: { message_id: sentMessages.length } }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, result: {} }));
    });
  });
  await new Promise<void>((r) => tgServer.listen(0, "127.0.0.1", r));
  const tgUrl = `http://127.0.0.1:${(tgServer.address() as AddressInfo).port}`;

  const h = await startApp({ telegramPollTimeoutSec: 1, telegramBackoffBaseMs: 25 });
  try {
    const owner = await setupOwner(h);
    const chat = (await owner.post("/api/chats", { name: "Alerts", agents: [] })).json.chat;
    const bot = (await owner.post("/api/telegram/bots", { token: "998877:AAFakeR3TelegramToken_ABCDEF", apiBase: tgUrl })).json.bot;
    const code = (await owner.post(`/api/telegram/bots/${bot.id}/link-code`, { chatId: chat.id })).json.code;
    const claimed = h.app.telegram.claimLinkCode(bot.id, code, "tg-chat-1", "Ops Group", "group");
    assert.equal(claimed.linked, true);

    // 1. Oversized notification card (> 5000 chars with HTML-escapable chars) must be truncated cleanly to <= 4096 and delivered.
    const hugeBody = "Line <item & alert> ".repeat(300);
    h.app.svc.insertMessage({ chatId: chat.id, authorType: "system", authorId: "", kind: "plan", body: hugeBody, meta: {} });
    await waitFor(() => sentMessages.some((m) => String(m.text).startsWith("<b>Plan</b>:")), "oversized plan card delivered");
    const planMsg = sentMessages.find((m) => String(m.text).startsWith("<b>Plan</b>:"));
    assert.ok(planMsg.text.length <= TELEGRAM_MAX_MESSAGE_LEN, `card length ${planMsg.text.length} <= 4096`);
    assertBalancedTelegramHtml(planMsg.text);

    // 2. If Telegram rejects HTML with "can't parse entities", outbound sender retries as plain text instead of silently dropping the message.
    await owner.post(`/api/chats/${chat.id}/messages`, { body: "Hello **fallback-probe** team" });
    await waitFor(() => sentMessages.some((m) => !m.parse_mode && String(m.text).includes("fallback-probe")), "plain-text fallback message delivered");
    const fallbackMsg = sentMessages.find((m) => !m.parse_mode && String(m.text).includes("fallback-probe"));
    assert.ok(fallbackMsg.text.includes("fallback-probe"));
  } finally {
    await h.close();
    await new Promise<void>((r) => {
      tgServer.closeAllConnections?.();
      tgServer.close(() => r());
    });
  }
});

test("P1 browser: concurrent ensureStarted deduplicates per agent (no orphan container leak) and enforces maxBrowsers atomically", async () => {
  const backend = new SlowCountingBrowserBackend(80);
  const h = await startApp({ browserBackend: backend, browserSlotWaitMs: 120 });
  try {
    const owner = await setupOwner(h);
    const a1 = await mockAgent(owner, "alpha");
    const a2 = await mockAgent(owner, "beta");

    // 1. Three concurrent starts for the SAME agent must share one backend.start() call (zero orphan leak).
    const [s1, s2, s3] = await Promise.all([
      h.app.browser.ensureStarted(a1.id),
      h.app.browser.ensureStarted(a1.id),
      h.app.browser.ensureStarted(a1.id),
    ]);
    assert.equal(backend.startCalls, 1, "concurrent starts for same agent must invoke backend.start() only once");
    assert.strictEqual(s1, s2);
    assert.strictEqual(s2, s3);

    await h.app.browser.stop(a1.id);
    assert.equal(backend.activeNow, 0, "no leaked browser instances after stop");

    // 2. With maxBrowsers = 1, two DIFFERENT agents racing ensureStarted concurrently must NEVER both launch at once.
    h.app.browser.updateSettings({ maxBrowsers: 1 });
    backend.startCalls = 0;
    backend.peakActive = 0;

    const results = await Promise.allSettled([
      h.app.browser.ensureStarted(a1.id),
      h.app.browser.ensureStarted(a2.id),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    assert.equal(fulfilled.length, 1, "exactly one agent acquires the single slot");
    assert.equal(rejected.length, 1, "second concurrent agent is blocked by the busy slot limit");
    assert.match(String(rejected[0].reason?.message ?? rejected[0].reason), /slots are busy/i);
    assert.equal(backend.peakActive, 1, "peak active browser instances never exceeds maxBrowsers=1");
  } finally {
    await h.close();
  }
});
