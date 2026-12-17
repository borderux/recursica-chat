// SPDX-License-Identifier: AGPL-3.0-only
// How the chat shows an agent's name and job (web/src/agentname.ts): the job in brackets on the name
// line over a message, and as the name's tooltip everywhere else; the mention a name gives, and an old
// mention's tooltip.
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleFor, jobTip, mentionedAgent, mentionTip, nameLine } from "../web/src/agentname.ts";
import { handleFor as serverHandleFor } from "../server/src/agentnames.ts";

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

test("the mention a name gives: lower case, anything else one hyphen, the same as the server's", () => {
  for (const [name, handle] of [["Ada", "ada"], ["  Ada  Two ", "ada-two"], ["Ada_2 (new)!", "ada-2-new"], ["3D", "3d"], ["***", ""], ["A", "a"]]) {
    assert.equal(handleFor(name), handle, name);
    assert.equal(serverHandleFor(name), handle, name);
  }
});

test("a mention in a message names the agent it reached, whoever has the handle now", () => {
  const ada = { id: "a_1", name: "Wren", handle: "wren", roleTitle: "Researcher" };
  const next = { id: "a_2", name: "Ada", handle: "ada", roleTitle: "Writer" };
  const agents = [ada, next];
  const tip = (mentioned?: Record<string, string>) => mentionTip(mentionedAgent(agents, "ada", mentioned), "ada");
  assert.equal(tip({ ada: "a_1" }), "Wren (Researcher)", "its agent has another name now");
  assert.equal(tip({ ada: "a_2" }), "Writer", "the one that has the handle: its job alone, as before");
  assert.equal(tip({}), undefined, "it reached no agent");
  assert.equal(tip(), "Writer", "no record, such as in a comment: who has it now");
});
