// SPDX-License-Identifier: AGPL-3.0-only
// Runs of one author's bubbles in a chat's thread (web/src/bubblegroups.ts): which bubble carries the
// name line, which the avatar and time, and whose name and color each bubble carries. The rows are
// built as screens/Chats.tsx builds them, with agent voice on. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { plansShownAsStatus, voiceOf } from "../web/src/agentvoice.ts";
import { authorKey, bubbleAgent, bubbleRuns, RUN_GAP_MS, type ThreadRow } from "../web/src/bubblegroups.ts";

type Msg = { id: string; kind: string; authorType: "user" | "agent" | "system"; authorId: string; body: string; meta: Record<string, any>; ts: number };

const T0 = new Date(2026, 0, 15, 10, 0).getTime();
let n = 0;
const at = (min: number) => T0 + min * 60_000;
const agentMsg = (agent: string, min: number, kind = "text", meta: Record<string, any> = {}, body = "Here it is."): Msg => ({ id: `m${++n}`, kind, authorType: "agent", authorId: agent, body, meta, ts: at(min) });
const personMsg = (person: string, min: number, body = "Thanks."): Msg => ({ id: `m${++n}`, kind: "text", authorType: "user", authorId: person, body, meta: {}, ts: at(min) });

// the kinds screens/Chats.tsx shows as a centered note
const CENTRED = new Set(["handoff", "memory", "system", "error", "trigger", "service", "status"]);

/** The rows for a thread, as screens/Chats.tsx builds them: hidden, on its own, or a bubble. */
function rowsOf(msgs: Msg[], dividers: number[] = []): ThreadRow[] {
  const plans = plansShownAsStatus(msgs, true);
  return msgs.map((m, i) => {
    const v = voiceOf(m, plans, true);
    return {
      shown: v?.as === "hidden" ? "hidden" : v?.as === "status" ? "bubble" : v || CENTRED.has(m.kind) ? "own" : "bubble",
      author: authorKey(m),
      ts: m.ts,
      divider: i === 0 || dividers.includes(i),
    };
  });
}

/** Each shown bubble: its text, whether it has the name line and the avatar, and whose color it carries. */
function bubbles(msgs: Msg[], dividers: number[] = []) {
  const rows = rowsOf(msgs, dividers);
  const runs = bubbleRuns(rows);
  return msgs.flatMap((m, i) => (rows[i].shown === "bubble" ? [{ id: m.id, name: runs[i].first, avatar: runs[i].last, color: bubbleAgent(m) }] : []));
}

test("two agents taking turns: each bubble has its own name line, avatar and color", () => {
  const msgs = [agentMsg("designer", 0), agentMsg("researcher", 1), agentMsg("designer", 2), agentMsg("researcher", 3)];
  assert.deepEqual(bubbles(msgs), [
    { id: msgs[0].id, name: true, avatar: true, color: "designer" },
    { id: msgs[1].id, name: true, avatar: true, color: "researcher" },
    { id: msgs[2].id, name: true, avatar: true, color: "designer" },
    { id: msgs[3].id, name: true, avatar: true, color: "researcher" },
  ]);
});

test("a status message that ends as the answer, right after another agent's message, keeps its name line and color", () => {
  // the researcher posts a plan, then a status message that names it (the plan's card is hidden), then
  // the status message ends as the answer: a text message in the status message's place
  const plan = agentMsg("researcher", 1, "plan", { planId: "plan_r", steps: [] }, "Find example-app's users");
  const answer = agentMsg("researcher", 2, "text", { planId: "plan_r", line: "Done", helpers: [], done: true, answer: true }, "Here is what I found.");
  const handoff = agentMsg("researcher", 3, "text", { quiet: true, service: "example-service" }, "@designer over to you");
  const msgs = [agentMsg("designer", 0), plan, answer, handoff, agentMsg("designer", 4)];
  assert.deepEqual(bubbles(msgs), [
    { id: msgs[0].id, name: true, avatar: true, color: "designer" },
    { id: answer.id, name: true, avatar: true, color: "researcher" },
    { id: msgs[4].id, name: true, avatar: true, color: "designer" },
  ]);
});

test("a hidden message doesn't join or split a run: the bubbles around it are judged by each other", () => {
  // the researcher's own plan card, hidden, right before its answer: the answer still has its name line
  const plan = agentMsg("researcher", 0, "plan", { planId: "plan_r", steps: [] });
  const answer = agentMsg("researcher", 1, "text", { planId: "plan_r", done: true, answer: true });
  assert.deepEqual(bubbles([plan, answer]), [{ id: answer.id, name: true, avatar: true, color: "researcher" }]);

  // a quiet line between one agent's two messages: they run together, as a person sees them
  const msgs = [agentMsg("designer", 0), agentMsg("designer", 1, "text", { quiet: true }), agentMsg("designer", 2)];
  assert.deepEqual(bubbles(msgs), [
    { id: msgs[0].id, name: true, avatar: false, color: "designer" },
    { id: msgs[2].id, name: false, avatar: true, color: "designer" },
  ]);
});

test("one agent twice: one run, the name line on the first bubble and the avatar on the last, as before", () => {
  const msgs = [agentMsg("designer", 0), agentMsg("designer", 1), agentMsg("designer", 2)];
  assert.deepEqual(bubbles(msgs), [
    { id: msgs[0].id, name: true, avatar: false, color: "designer" },
    { id: msgs[1].id, name: false, avatar: false, color: "designer" },
    { id: msgs[2].id, name: false, avatar: true, color: "designer" },
  ]);
  // an answer by the same agent is one of its bubbles too
  const more = [agentMsg("designer", 0), agentMsg("designer", 1, "text", { done: true, answer: true }), agentMsg("designer", 2)];
  assert.deepEqual(
    bubbles(more).map((b) => [b.name, b.avatar]),
    [
      [true, false],
      [false, false],
      [false, true],
    ],
  );
});

test("a person between two agents: each bubble starts its own run", () => {
  const msgs = [agentMsg("designer", 0), personMsg("u_person", 1), agentMsg("researcher", 2), personMsg("u_person", 3), agentMsg("designer", 4)];
  assert.deepEqual(bubbles(msgs), [
    { id: msgs[0].id, name: true, avatar: true, color: "designer" },
    { id: msgs[1].id, name: true, avatar: true, color: undefined },
    { id: msgs[2].id, name: true, avatar: true, color: "researcher" },
    { id: msgs[3].id, name: true, avatar: true, color: undefined },
    { id: msgs[4].id, name: true, avatar: true, color: "designer" },
  ]);
});

test("a run is keyed on the author's id, never only its type", () => {
  assert.notEqual(authorKey(agentMsg("designer", 0)), authorKey(agentMsg("researcher", 0)));
  assert.notEqual(authorKey(personMsg("u_a", 0)), authorKey(agentMsg("u_a", 0)), "a person and an agent never share a run");
  // an approval runs with its agent, and carries its agent's name and color
  const ap: Msg = { id: "ap1", kind: "approval", authorType: "system", authorId: "", body: "", meta: { approvalId: "ap_1" }, ts: at(0) };
  assert.equal(authorKey(ap, "designer"), "ap:designer");
  assert.equal(bubbleAgent(ap, "designer"), "designer");
  assert.equal(bubbleAgent(personMsg("u_a", 0)), undefined);
});

test("an agent's work is one of its bubbles; a time divider ends a run, and a person's long pause", () => {
  const status = agentMsg("designer", 1, "status", { line: "Drafting", helpers: [], done: false });
  const msgs = [agentMsg("designer", 0), status, agentMsg("designer", 2)];
  assert.deepEqual(
    bubbles(msgs).map((b) => [b.name, b.avatar]),
    [
      [true, false],
      [false, false],
      [false, true],
    ],
  );
  // a day divider a minute after the last bubble: the bubble after it has its name line
  const night = [agentMsg("designer", 0), agentMsg("designer", 1)];
  assert.deepEqual(
    bubbles(night, [1]).map((b) => b.name),
    [true, true],
  );
  // a divider on a hidden message still ends the run
  const hiddenDivider = [agentMsg("designer", 0), agentMsg("designer", 1, "text", { quiet: true }), agentMsg("designer", 2)];
  assert.deepEqual(
    bubbles(hiddenDivider, [1]).map((b) => b.name),
    [true, true],
  );
  const names = (l: Msg[]) => bubbles(l).map((x) => x.name);
  assert.deepEqual(names([personMsg("u_person", 0), { ...personMsg("u_person", 0), ts: at(0) + RUN_GAP_MS }]), [true, true]);
  assert.deepEqual(names([agentMsg("designer", 0), agentMsg("designer", 25)]), [true, false], "an agent's name once, however long it worked");
});
