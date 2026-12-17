// SPDX-License-Identifier: AGPL-3.0-only
// The word people see for a plan (web/src/planword.ts, server/src/planword.ts): every visible piece of
// text takes it from there, and the code's names stay: the API's routes and fields still say "plan".
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { startApp, setupOwner, mockAgent, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { PLAN_WORD as SERVER_PLAN_WORD, planWord as serverPlanWord } from "../server/src/planword.ts";
import { PLAN_WORD, PLAN_WORDS, planWord, planWords } from "../web/src/planword.ts";
import { PLAN_MENU_TEXT, planOptions } from "../web/src/board.ts";
import { RENAME_TEXT } from "../web/src/planrename.ts";

/** A file's text with its comments left out: only the code and the strings in it. */
const code = (f: string) =>
  readFileSync(f, "utf8")
    .split("\n")
    .filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l))
    .join("\n");
const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));

test("the plan word: one line in the web app, the same on the server, and the web's text takes it from there", () => {
  assert.equal(PLAN_WORD, "Task list");
  assert.equal(PLAN_WORDS, "Task lists");
  assert.equal(planWord, PLAN_WORD.toLowerCase());
  assert.equal(planWords, PLAN_WORDS.toLowerCase());
  assert.equal(SERVER_PLAN_WORD, PLAN_WORD, "server/src/planword.ts says what web/src/planword.ts says");
  assert.equal(serverPlanWord, planWord);
  assert.ok(PLAN_MENU_TEXT.label.endsWith(` or ${planWord}`));
  assert.ok(PLAN_MENU_TEXT.all.endsWith(` and ${planWords}`));
  assert.ok(PLAN_MENU_TEXT.loose.startsWith(`${PLAN_WORDS} in no `));
  assert.equal(PLAN_MENU_TEXT.plans, PLAN_WORDS);
  assert.deepEqual(RENAME_TEXT.plan, { button: `Rename the ${planWord}`, field: `The ${planWord}'s name` });
  assert.deepEqual(planOptions(["p"], {}, {}, () => "x", () => "y"), [["p", `A ${planWord}`]]);
  // no other file's code spells the word: it changes in one line
  const word = new RegExp(`\\b${PLAN_WORD}`, "i");
  for (const dir of ["web", "server"]) {
    const root = join(import.meta.dirname, "..", dir, "src");
    const spelled = walk(root).filter((f) => !f.endsWith("planword.ts") && word.test(code(f)));
    assert.deepEqual(spelled, [], `only ${dir}/src/planword.ts has the word`);
  }
});

test("the old word is gone from the web's visible text", () => {
  const root = join(import.meta.dirname, "..", "web", "src");
  const old = [/"Plans"/, /"A plan/, /A plan's/, /Archive plan/, /Restore plan/, /Restore the plan/, /Rename the plan/, /The plan's name/, /post a plan/, /or plan\b/, /and plans`/, /Plans in no/, /<dt>Plan</, /\|\| "Plan"/, /`Plan: /, /its plans`/];
  for (const f of walk(root).filter((f) => /\.tsx?$/.test(f))) {
    const text = code(f);
    for (const r of old) assert.ok(!r.test(text), `${f}: ${r}`);
  }
});

test("the API keeps its names: the plan route, its response field, the Board's plans, and a person's rename", async () => {
  const h: Harness = await startApp();
  try {
    const owner = await setupOwner(h);
    const designer = await mockAgent(owner, "designer");
    const db = h.app.db;
    serviceCommand(db, "service-create", ["example-design"]);
    serviceCommand(db, "service-drive", ["example-design", "designer"]);
    const token = serviceCommand(db, "service-token", ["example-design"]).stdout ?? "";
    const chat = (await owner.post("/api/chats", { name: "acme page", agents: [designer.id] })).json.chat;
    const r = await fetch(`${h.url}/api/service/chats/${chat.id}/plans`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ agent: "designer", title: "Draft the page", steps: ["Draft"] }),
    });
    assert.equal(r.status, 201);
    const posted = (await r.json()) as any;
    assert.deepEqual(Object.keys(posted.plan).sort(), ["id", "messageId", "title"], "the response still names it plan");
    const pid = posted.plan.id;
    const board = (await owner.get("/api/board")).json;
    assert.equal(board.plans[pid], "Draft the page", "the Board's plans field");
    assert.deepEqual(board.options.plans, [pid]);
    const card = (await owner.get(`/api/chats/${chat.id}/messages`)).json.messages.find((m: any) => m.id === posted.plan.messageId);
    assert.equal(card.kind, "plan", "the stored kind");
    assert.equal(card.meta.planId, pid);
    const renamed = await owner.patch(`/api/plans/${pid}`, { title: "Draft the week page" });
    assert.deepEqual(renamed.json, { plan: { id: pid, title: "Draft the week page" } });
    // a refusal a person reads says the word
    assert.deepEqual((await owner.patch("/api/plans/plan_none", { title: "Nope" })).json, { error: `no such ${planWord}` });
    assert.equal((await owner.post(`/api/plans/${pid}/archive`, {})).status, 200, "the archive route");
    assert.deepEqual((await owner.post("/api/plans/plan_none/archive", {})).json, { error: `no such ${planWord}` });
  } finally {
    await h.close();
  }
});
