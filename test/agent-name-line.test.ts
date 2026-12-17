// SPDX-License-Identifier: AGPL-3.0-only
// How the chat shows an agent's name and job (web/src/agentname.ts): the job in brackets on the name
// line over a message, and as the name's tooltip everywhere else.
import { test } from "node:test";
import assert from "node:assert/strict";
import { jobTip, nameLine } from "../web/src/agentname.ts";

test("the name line: the name with the job in brackets, or the name alone", () => {
  assert.equal(nameLine({ name: "Ada", roleTitle: "Researcher" }), "Ada (Researcher)");
  assert.equal(nameLine({ name: "Ada", roleTitle: "  Researcher " }), "Ada (Researcher)", "trimmed");
  assert.equal(nameLine({ name: "Ada", roleTitle: "" }), "Ada", "no job");
  assert.equal(nameLine({ name: "Ada", roleTitle: "   " }), "Ada", "a blank job");
  assert.equal(nameLine({ name: "Ada" }), "Ada", "no job field");
});

test("a name that already holds a part in brackets shows as it is, so a job is never shown twice", () => {
  assert.equal(nameLine({ name: "Researcher (Ada)", roleTitle: "Researcher" }), "Researcher (Ada)");
  assert.equal(nameLine({ name: "Ada (Researcher)", roleTitle: "Agent" }), "Ada (Researcher)");
});

test("the tooltip on a name shown alone is the job, or none", () => {
  assert.equal(jobTip({ name: "Ada", roleTitle: "Researcher" }), "Researcher");
  assert.equal(jobTip({ name: "Ada", roleTitle: " " }), undefined);
  assert.equal(jobTip(undefined), undefined, "an agent the app doesn't know, such as a mention of a person");
});
