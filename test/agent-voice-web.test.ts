// SPDX-License-Identifier: AGPL-3.0-only
// Agent voice in the web app (web/src/agentvoice.ts): what each message becomes with the setting on,
// and that with it off every message shows as before. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { agentVoiceOn, answered, answerRows, inRows, helperCard, helperControls, helperHref, helperStateLabel, linkParts, plansShownAsStatus, quietLine, setAgentVoice, shownLine, statusView, voiceOf, WAITING_LINE } from "../web/src/agentvoice.ts";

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

test("an answer that was a status message: shown as the agent's text with its rows under it, its plan card still hidden", () => {
  const rows = [{ id: "helper-a", name: "Summary", line: "All sections", state: "done" }];
  const msgs = [msg("plan", { planId: "plan_a" }), msg("text", { answer: true, line: "I drafted the page.", helpers: rows, done: true, planId: "plan_a" }, "I drafted the page.\n\nThe report is on its card.")];
  const plans = plansShownAsStatus(msgs, true);
  assert.deepEqual([...plans], ["plan_a"]);
  assert.deepEqual(voiceOf(msgs[0], plans, true), { as: "hidden" }, "the plan's card stays hidden");
  assert.equal(voiceOf(msgs[1], plans, true), null, "the thread shows it as the agent's text message");
  assert.equal(answered(msgs[1]), true);
  assert.deepEqual(answerRows(msgs[1]), rows);
  assert.deepEqual(answerRows(msg("text", { helpers: rows }, "hi")), [], "rows only on an answer");
  assert.equal(answered(msg("status", { answer: true })), false);
  assert.deepEqual([...plansShownAsStatus(msgs, false)], [], "off: as before");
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

test("a status message's rows: every helper is a row, controls only while running or waiting and no stop asked", () => {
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
  assert.deepEqual(view.rows.map((h) => h.id), ["a", "b", "c", "d", "e"], "a helper backgrounded through the API is an ordinary row");
  assert.deepEqual(view.rows.map((h) => helperControls(h, false)), [true, true, true, false, false], "none once a stop is asked, none on a done helper");
  assert.equal(helperControls({ state: "waiting" }, false), true);
  assert.equal(helperControls({ state: "running" }, true), false, "a done message has no controls");
  for (const s of ["failed", "stopped"] as const) assert.equal(helperControls({ state: s }, false), false, s);
  assert.deepEqual(view.rows.map(helperStateLabel), ["working", "next", "working", "stopping", "done"]);
  assert.deepEqual(statusView(undefined), { line: "", done: false, rows: [] });
});

test("a helper's card: its name opens the task its row stands for, on the board", () => {
  assert.equal(statusView({ helpers: [{ id: "a", name: "List screen states", line: "", state: "done", taskId: "t1" }] }).rows[0].taskId, "t1", "statusView keeps taskId");
  assert.equal(helperCard({ taskId: "t1" }), "/board?task=t1");
  assert.equal(helperCard({ taskId: "t 1/2" }), "/board?task=t%201%2F2", "the id is encoded");
  for (const taskId of [undefined, "", "  ", 12 as unknown as string]) assert.equal(helperCard({ taskId }), undefined, String(taskId));
});

test("a helper's links: its url on its name, and each http(s) address in its line", () => {
  assert.equal(statusView({ helpers: [{ id: "a", name: "Lookup", line: "", state: "done", url: "https://example.com/r" }] }).rows[0].url, "https://example.com/r", "statusView keeps url");
  assert.equal(helperHref({ url: "https://example.com/r" }), "https://example.com/r");
  for (const url of [undefined, "", "http://example.com/r", "javascript:alert(1)", "not a url"]) assert.equal(helperHref({ url }), undefined, String(url));

  assert.deepEqual(linkParts("See https://example.com/acme/pull/12 for the draft"), [
    { text: "See " },
    { text: "https://example.com/acme/pull/12", url: "https://example.com/acme/pull/12" },
    { text: " for the draft" },
  ]);
  assert.deepEqual(linkParts("Done: https://example.com/acme/report."), [{ text: "Done: " }, { text: "https://example.com/acme/report", url: "https://example.com/acme/report" }, { text: "." }], "a trailing period isn't part of it");
  assert.deepEqual(linkParts("(draft at http://example.com/x)"), [{ text: "(draft at " }, { text: "http://example.com/x", url: "http://example.com/x" }, { text: ")" }], "nor a closing parenthesis");
  assert.deepEqual(linkParts("https://example.com/a and https://example.com/b"), [
    { text: "https://example.com/a", url: "https://example.com/a" },
    { text: " and " },
    { text: "https://example.com/b", url: "https://example.com/b" },
  ]);
  assert.deepEqual(linkParts("Reading section 3"), [{ text: "Reading section 3" }], "no address");
  assert.deepEqual(linkParts(""), []);
  assert.deepEqual(linkParts("javascript:alert(1) and <b>x</b>"), [{ text: "javascript:alert(1) and <b>x</b>" }], "javascript: isn't linked; the rest stays text");
});

test("a row's lines stand right under it, and a row with a task hides the list of that task's plan", () => {
  const row = (id: string, more = {}) => ({ id, name: id, line: "", state: "running" as const, ...more });
  assert.deepEqual(inRows([row("pages"), row("preview"), row("list", { under: "pages" }), row("lost", { under: "gone" }), row("form", { under: "pages" })]).map((r) => r.id), ["pages", "list", "form", "preview", "lost"]);
  const plan = { kind: "plan", meta: { planId: "p2", steps: [{ id: "t1" }, { id: "t2" }] } };
  const other = { kind: "plan", meta: { planId: "p3", steps: [{ id: "t9" }] } };
  assert.deepEqual([...plansShownAsStatus([plan, other, { kind: "status", meta: { planId: "p1", helpers: [row("list", { under: "pages", taskId: "t2" })] } }], true)].sort(), ["p1", "p2"]);
});

const WEB = new URL("../web/", import.meta.url).pathname;
/** A status row's text, rendered to HTML on the server, as the browser would build it. */
async function renderVoiceText(text: string): Promise<string> {
  const { createServer } = await import("vite");
  const vite = await createServer({ root: WEB, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    const { VoiceText } = await vite.ssrLoadModule("/src/ui/agentvoice.tsx");
    const req = createRequire(join(WEB, "package.json"));
    const { createElement } = req("react");
    const { renderToStaticMarkup } = req("react-dom/server");
    return renderToStaticMarkup(createElement(VoiceText, { text }));
  } finally {
    await vite.close();
  }
}

test("a status row's time markers show in the reader's zone, as everywhere else, and its links stay links", async () => {
  const html = await renderVoiceText("Approved by @person-a, {time:2026-12-06T20:43:04Z}. See https://example.com/acme/pull/12");
  assert.ok(!html.includes("{time:"), html);
  assert.match(html, /^Approved by @person-a, <time class="local-time" dateTime="2026-12-06T20:43:04Z" title="[^"]+">[^<]+<\/time>\. See <a href="https:\/\/example\.com\/acme\/pull\/12" target="_blank" rel="noopener noreferrer">https:\/\/example\.com\/acme\/pull\/12<\/a>$/, html);
  assert.equal(await renderVoiceText("Reading {time:2026-13-40T99:00Z}"), "Reading {time:2026-13-40T99:00Z}", "a marker that isn't a real time stays as written");
});

test("a status line while the work goes on: an ellipsis in place of its full stop, none after its own mark; done, as written", () => {
  assert.deepEqual(shownLine("I'm waiting for a person to approve the map.", false), { text: "I'm waiting for a person to approve the map", ellipsis: true });
  assert.deepEqual(shownLine("I'm mapping the week plan", false), { text: "I'm mapping the week plan", ellipsis: true });
  assert.deepEqual(shownLine("Can you check the frame?", false), { text: "Can you check the frame?", ellipsis: false });
  assert.deepEqual(shownLine("Still going…", false), { text: "Still going…", ellipsis: false });
  assert.deepEqual(shownLine("", false), { text: "", ellipsis: false });
  assert.deepEqual(shownLine("I finished the map.", true), { text: "I finished the map.", ellipsis: false });
});
