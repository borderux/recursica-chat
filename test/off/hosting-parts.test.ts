// SPDX-License-Identifier: AGPL-3.0-only
// Hosting features: TLS proxy trust, first-boot seed file, data export, workspace delete,
// and the tools-only listener for agent containers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import type { AddressInfo } from "node:net";
import { startApp, setupOwner, mockAgent, agentReply, Client } from "../helpers.ts";
import { agentListenSpec, requestIsHttps, requestHost, applySeedFile, resolveListenAddress } from "../../server/src/hosting.ts";
import { createAgentServer } from "../../server/src/server.ts";
import { hashPassword } from "../../server/src/crypto.ts";

const loginCookie = async (url: string, headers: Record<string, string>) => {
  const r = await fetch(url + "/api/login", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ email: "tash@lumen.test", password: "correct horse battery" }),
  });
  assert.equal(r.status, 200);
  return r.headers.get("set-cookie") ?? "";
};

test("on plain Linux the listener for agents opens on the docker bridge by itself", () => {
  const host = "127.0.0.1";
  assert.deepEqual(agentListenSpec({ host, platform: "linux" }), { spec: "docker0", auto: true });
  assert.deepEqual(agentListenSpec({ host, platform: "linux", listen: "10.0.0.5" }), { spec: "10.0.0.5", auto: false });
  for (const o of [{ host, platform: "darwin" }, { host: "0.0.0.0", platform: "linux" }, { host, platform: "linux", listen: "off" }, { host, platform: "linux", agentUrl: "http://10.0.0.9:3100" }])
    assert.equal(agentListenSpec(o).spec, "");
});

// ---------------------------------------------------------------- hosted: one-time sign-in and Settings > Hosting

import { hostingFetch, resolveHostingUrl, setHosting, signSsoToken } from "../../server/src/hosting.ts";
import { fakeServer } from "../helpers.ts";
import { EMPTY_HOSTING_NOTICES, formatHostingDate, parseHostingNotices, paymentFailedText, upgradeWithoutPreview } from "../../web/src/hostingNotices.ts";

const SECRET = "instance-secret-0123456789abcdef";
const sso = (h: any, p: Record<string, unknown>, secret = SECRET) => fetch(`${h.url}/sso?token=${encodeURIComponent(signSsoToken(secret, { i: "inst_1", e: "tash@lumen.test", x: Date.now() + 60_000, ...p } as any))}`, { redirect: "manual" });

test("upgrade: Settings, Hosting asks first and only the question starts the move", () => {
  const src = readFileSync(new URL("../../web/src/screens/Settings.tsx", import.meta.url), "utf8");
  assert.equal(src.split('"/api/hosting/plan"').length, 2, "one place starts the move");
  assert.match(src, /onClick=\{\(\) => askUpgrade\(p\)\}/);
  assert.match(src, /upgrade\.lines\.map/);
});
