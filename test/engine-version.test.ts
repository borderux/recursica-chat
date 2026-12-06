// SPDX-License-Identifier: AGPL-3.0-only
// An engine's version on the agent's page (web/src/engineversion.ts): the name and version, the digest
// only on hover. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { engineLabel, engineVersion } from "../web/src/engineversion.ts";

const DIGEST = "sha256:" + "0123456789abcdef".repeat(4);

test("a version with an image digest shows the version, the full one on hover", () => {
  assert.deepEqual(engineVersion(`v0.23.1@${DIGEST}`), { shown: "v0.23.1", full: `v0.23.1@${DIGEST}` });
  assert.equal(engineLabel("Example Engine", `v0.23.1@${DIGEST}`), "Example Engine v0.23.1");
});

test("a plain version shows as it is, with nothing more on hover", () => {
  assert.deepEqual(engineVersion("1.4.0"), { shown: "1.4.0", full: "" });
  assert.equal(engineLabel("Example Engine", "1.4.0"), "Example Engine 1.4.0");
  assert.equal(engineLabel("Example Engine", ""), "Example Engine");
  assert.equal(engineLabel("Example Engine", "  "), "Example Engine");
});

test("only a digest: its first 12 characters, the rest on hover", () => {
  assert.deepEqual(engineVersion(DIGEST), { shown: "0123456789ab", full: DIGEST });
});
