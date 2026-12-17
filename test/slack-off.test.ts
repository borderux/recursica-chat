// SPDX-License-Identifier: AGPL-3.0-only
// CIRCLECHAT_SLACK (server/src/slack.ts): off, nothing on the server reaches Slack. A new bridge is
// refused, a saved one never starts and can't be turned on, Slack leaves the apps catalog, a connection
// to Slack is refused, a saved one's calls and test are refused, and /api/state says so. Unset or on,
// nothing changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, agentReply, waitFor } from "./helpers.ts";
import { isSlackUrl, slackSetting, SLACK_OFF } from "../server/src/slack.ts";

/** Runs with Slack off, and puts the setting back after. */
async function withOff<T>(f: () => Promise<T>): Promise<T> {
  const before = process.env.CIRCLECHAT_SLACK;
  process.env.CIRCLECHAT_SLACK = "off";
  try {
    return await f();
  } finally {
    if (before === undefined) delete process.env.CIRCLECHAT_SLACK;
    else process.env.CIRCLECHAT_SLACK = before;
  }
}

// a closed local port: a bridge made in these tests never reaches Slack, even while Slack is on
const NO_SLACK = { botToken: "bot-token-for-tests", appToken: "app-token-for-tests", channel: "C0TEST", apiBase: "http://127.0.0.1:9" };

test("the setting: unset or on keeps Slack, off turns it off, anything else fails closed", () => {
  assert.equal(slackSetting({}), "on");
  assert.equal(slackSetting({ CIRCLECHAT_SLACK: "on" }), "on");
  assert.equal(slackSetting({ CIRCLECHAT_SLACK: " OFF " }), "off");
  for (const v of ["no", "false", "0", "of"]) assert.throws(() => slackSetting({ CIRCLECHAT_SLACK: v }), /isn't supported/, v);
});

test("Slack's addresses: slack.com and any name under it, never a look-alike", () => {
  for (const u of ["https://slack.com/api", "https://api.slack.com/", "https://hooks.slack.com/services/x", "https://SLACK.COM.", "wss://wss-primary.slack.com/link"]) assert.ok(isSlackUrl(u), u);
  for (const u of ["https://notslack.com", "https://slack.com.example.com", "https://example.com/slack.com", "not a url"]) assert.ok(!isSlackUrl(u), u);
});

test("unset: /api/state says on, and the catalog lists Slack", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    assert.equal((await owner.get("/api/state")).json.slack, "on");
    assert.ok((await owner.get("/api/apps/catalog")).json.apps.some((a: any) => a.id === "slack"));
  } finally {
    await h.close();
  }
});

test("off: a new bridge is refused, a saved one stays stopped and can't be turned on, and it can still be deleted", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const chat = (await owner.post("/api/chats", { name: "Updates" })).json.chat;
    // saved while Slack was on (it can't start: its address is a closed local port)
    const saved = await owner.post("/api/bridges", { chatId: chat.id, ...NO_SLACK });
    assert.equal(saved.status, 200);
    h.app.bridges.get(saved.json.id)?.stop();
    h.app.bridges.delete(saved.json.id);
    await withOff(async () => {
      assert.equal((await owner.get("/api/state")).json.slack, "off");
      const refused = await owner.post("/api/bridges", { chatId: chat.id, ...NO_SLACK });
      assert.equal(refused.status, 403);
      assert.equal(refused.json.error, SLACK_OFF);
      assert.equal((await owner.get("/api/bridges")).json.bridges.length, 1, "the refused one wasn't saved");
      // at start, no bridge starts
      await h.app.startBridges();
      assert.equal(h.app.bridges.size, 0);
      await assert.rejects(h.app.startBridge(saved.json.id), (e: Error) => e.message === SLACK_OFF);
      // it can't be turned on, and it can be turned off and deleted
      assert.equal((await owner.patch(`/api/bridges/${saved.json.id}`, { enabled: true })).status, 403);
      assert.equal((await owner.patch(`/api/bridges/${saved.json.id}`, { enabled: false })).status, 200);
      assert.equal((await owner.del(`/api/bridges/${saved.json.id}`)).status, 200);
      assert.equal((await owner.get("/api/bridges")).json.bridges.length, 0);
    });
  } finally {
    await h.close();
  }
});

test("off: Slack leaves the catalog, a connection to Slack is refused, and a saved one's test and calls are refused", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const designer = await mockAgent(owner, "designer");
    // saved while Slack was on: no request reaches Slack to save one
    const saved = (await owner.post("/api/connections", { app: "http", name: "Hooks", identity: "agent", baseUrl: "https://hooks.slack.com", secret: "token-for-tests" })).json.connection;
    await owner.put(`/api/connections/${saved.id}/grants`, { grants: [{ type: "workspace" }] });
    const other = (await owner.post("/api/connections", { app: "http", name: "Billing", identity: "agent", baseUrl: "https://billing.example.com", secret: "token-for-tests" })).json.connection;
    await withOff(async () => {
      const apps = (await owner.get("/api/apps/catalog")).json.apps;
      assert.ok(!apps.some((a: any) => a.id === "slack"));
      assert.ok(apps.length > 5, "the rest of the catalog stays");
      const preset = await owner.post("/api/connections", { preset: "slack", secret: "token-for-tests" });
      assert.equal(preset.status, 403);
      assert.equal(preset.json.error, SLACK_OFF);
      const plain = await owner.post("/api/connections", { app: "http", name: "Api", identity: "agent", baseUrl: "https://api.slack.com/api", secret: "token-for-tests" });
      assert.equal(plain.status, 403);
      assert.equal((await owner.patch(`/api/connections/${other.id}`, { baseUrl: "https://slack.com/api", secret: "token-for-tests" })).status, 403);
      assert.equal((await owner.get("/api/connections")).json.connections.length, 2, "nothing refused was saved");
      const tested = await owner.post(`/api/connections/${saved.id}/test`, {});
      assert.deepEqual(tested.json, { ok: false, detail: SLACK_OFF });
      // an agent's call through the saved connection is refused before any request
      const chat = (await owner.post("/api/chats", { dmAgent: designer.id })).json.chat;
      const sent = await owner.post(`/api/chats/${chat.id}/messages`, { body: '!tool hooks_get {"path":"/services"}' });
      await agentReply(owner, chat.id, designer.id, sent.json.message.ts - 1);
      const call = await waitFor(async () => (await owner.get("/api/toollog")).json.calls.find((x: any) => x.tool === "hooks_get"), "the tool call in the log");
      assert.match(JSON.stringify(call), /Slack is off on this server/);
    });
  } finally {
    await h.close();
  }
});
