// SPDX-License-Identifier: AGPL-3.0-only
// Agent voice in the web app (web/src/agentvoice.ts): what each message becomes with the setting on,
// and that with it off every message shows as before. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { agentVoiceOn, backgroundLine, helperControls, helperStateLabel, plansShownAsStatus, quietLine, setAgentVoice, statusView, voiceOf, WAITING_LINE } from "../web/src/agentvoice.ts";

const msg = (kind: string, meta: Record<string, any> = {}, body = "") => ({ kind, meta, body });

test("the setting: on only when the server says so", () => {
  setAgentVoice(undefined);
  assert.equal(agentVoiceOn(), false, "an older server: off");
  setAgentVoice(false);
  assert.equal(agentVoiceOn(), false);
  setAgentVoice(true);
  assert.equal(agentVoiceOn(), true);
});

test("on: a status message is the agent's, its plan card hidden, a service note and the waiting note as the agent", () => {
  const msgs = [msg("plan", { planId: "plan_a" }, "Build example-app's page"), msg("plan", { planId: "plan_b" }), msg("status", { planId: "plan_a", line: "I'm drafting" })];
  const plans = plansShownAsStatus(msgs, true);
  assert.deepEqual([...plans], ["plan_a"]);
  assert.deepEqual(voiceOf(msgs[0], plans, true), { as: "hidden" }, "the card the status message stands in for");
  assert.equal(voiceOf(msgs[1], plans, true), null, "another plan's card shows");
  assert.deepEqual(voiceOf(msgs[2], plans, true), { as: "status" });
  assert.deepEqual(voiceOf(msg("service", { service: "example-service", agent: "designer" }, "I'm starting on the draft."), plans, true), { as: "note", agent: "designer", text: "I'm starting on the draft." });
  assert.equal(voiceOf(msg("service", { service: "example-service", agent: "" }, "A note."), plans, true), null, "a note for no agent stays a note");
  assert.deepEqual(voiceOf(msg("system", { reason: "service_waiting", agent: "designer" }, "Messages for @designer go to example-service, which hasn't picked this one up yet."), plans, true), {
    as: "note",
    agent: "designer",
    text: WAITING_LINE,
  });
  assert.equal(voiceOf(msg("system", { reason: "hop_limit" }, "x"), plans, true), null);
  assert.equal(voiceOf(msg("text", {}, "hi"), plans, true), null);
});

test("off: every message as before", () => {
  const msgs = [msg("plan", { planId: "plan_a" }), msg("status", { planId: "plan_a", line: "I'm drafting" })];
  const plans = plansShownAsStatus(msgs, false);
  assert.equal(plans.size, 0);
  for (const m of [...msgs, msg("service", { agent: "designer" }, "A note."), msg("system", { reason: "service_waiting", agent: "designer" })]) assert.equal(voiceOf(m, plans, false), null, m.kind);
});

test("quiet lines: a quiet note or hand-off is hidden and notifies no one with the setting on, as before with it off", () => {
  const plans = new Set<string>();
  const note = msg("service", { service: "example-service", agent: "", quiet: true }, "Review of example-app#12 queued.");
  const named = msg("service", { service: "example-service", agent: "designer", quiet: true }, "Review of example-app#12 queued.");
  const handoff = msg("text", { service: "example-service", quiet: true }, "@reviewer please review example-app#12.");
  for (const m of [note, named, handoff]) {
    assert.deepEqual(voiceOf(m, plans, true), { as: "hidden" }, m.kind);
    assert.equal(quietLine(m, true), true, m.kind);
    assert.equal(voiceOf(m, plans, false), null, `${m.kind}, off`);
    assert.equal(quietLine(m, false), false, `${m.kind}, off`);
  }
  for (const m of [msg("service", { agent: "", quiet: "true" }, "x"), msg("text", {}, "hi"), msg("status", { quiet: true, line: "I'm drafting" }), msg("system", { quiet: true })])
    assert.equal(quietLine(m, true), false, `${m.kind} ${JSON.stringify(m.meta)}`);
  assert.deepEqual(voiceOf(msg("status", { quiet: true, line: "I'm drafting" }), plans, true), { as: "status" }, "only notes and text messages are quiet");
});

test("a status message's rows: backgrounded helpers collapse, controls only while running or waiting", () => {
  const view = statusView({
    line: "I'm reading section 3 of 10",
    done: false,
    helpers: [
      { id: "a", name: "Summary", line: "Reading", state: "running" },
      { id: "b", name: "Outline", line: "", state: "waiting", request: "background" },
      { id: "c", name: "Proofread", line: "", state: "running", request: "background" },
      { id: "d", name: "Draft", line: "", state: "running", request: "stop" },
      { id: "e", name: "Lookup", line: "", state: "done" },
    ],
  });
  assert.equal(view.line, "I'm reading section 3 of 10");
  assert.deepEqual(view.rows.map((h) => h.id), ["a", "d", "e"]);
  assert.equal(view.background, 2);
  assert.equal(backgroundLine(view.background), "2 in the background");
  assert.deepEqual(view.rows.map((h) => helperControls(h, false)), [true, false, false], "none once a stop is asked, none on a done helper");
  assert.equal(helperControls({ state: "waiting" }, false), true);
  assert.equal(helperControls({ state: "running" }, true), false, "a done message has no controls");
  for (const s of ["failed", "stopped"] as const) assert.equal(helperControls({ state: s }, false), false, s);
  assert.deepEqual(view.rows.map(helperStateLabel), ["working", "stopping", "done"]);
  assert.deepEqual(statusView(undefined), { line: "", done: false, rows: [], background: 0 });
});
