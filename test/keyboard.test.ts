// SPDX-License-Identifier: AGPL-3.0-only
// When a phone's keyboard counts as open (web/src/keyboard.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { seenHeight } from "../web/src/keyboard.ts";

test("the visible height counts only while a keyboard covers the page", () => {
  assert.equal(seenHeight({ height: 508.4, scale: 1 }, 844), 508);
  assert.equal(seenHeight({ height: 844, scale: 1 }, 844), null, "no keyboard");
  assert.equal(seenHeight({ height: 790, scale: 1 }, 844), null, "only the browser's own bar");
  assert.equal(seenHeight({ height: 422, scale: 2 }, 844), null, "zoomed in with two fingers");
});
