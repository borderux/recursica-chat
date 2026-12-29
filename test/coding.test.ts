// SPDX-License-Identifier: AGPL-3.0-only
// Work with code and web pages in a chat: open a page, stop the work, tools in the engine images.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { engineById } from "../server/src/agents/engines.ts";
import { isStopWord } from "../server/src/agents/answer.ts";

const PAGE = "<!doctype html><title>Book</title><button onclick=\"this.textContent='booked'\">Book</button>";

test("what counts as stop", () => {
  for (const s of ["stop", "Stop!", "STOP", "please stop", "stop it", "stop that now", "cancel", "cancel it please", " stop. "]) assert.ok(isStopWord(s), s);
  for (const s of ["stop by the shop", "don't stop", "cancel the booking for Ann", "when does the bus stop?", "stop the music at 10", ""])
    assert.ok(!isStopWord(s), s);
});

test("OpenClaw answers in the chat: its own ways to send a message are off", () => {
  const home = mkdtempSync(join(tmpdir(), "cc-claw-"));
  const provider = { id: "local", kind: "openai-compatible" as const, baseUrl: "http://127.0.0.1:1/v1", apiKey: "tok", models: ["m"] };
  engineById("openclaw")!.launch({ agentId: "a_c", handle: "claw", home, work: join(home, "work"), model: "m", provider, sandbox: "docker" });
  const cfg = JSON.parse(readFileSync(join(home, ".openclaw/openclaw.json"), "utf8"));
  for (const t of ["group:messaging", "group:automation", "ask_user", "sessions_send", "conversations_send"]) assert.ok(cfg.tools.deny.includes(t), t);
  assert.equal(cfg.agents.defaults.skipBootstrap, true);
});
