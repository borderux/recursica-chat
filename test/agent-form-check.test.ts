// SPDX-License-Identifier: AGPL-3.0-only
// The add-an-agent form and the provider dialog say what's missing instead of closing or doing nothing
// (web/src/agentformcheck.ts): each check names its field, a summary line, a failed save's message, and
// the checks agree with what the server refuses (POST /api/agents, PUT /api/providers/:id). Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner } from "./helpers.ts";
import { MENTION_ALL } from "../server/src/services.ts";
import {
  MENTION_ALL_HANDLES,
  agentProblems,
  noProblems,
  problemsSummary,
  providerId,
  providerModels,
  providerProblems,
  saveError,
  type ProviderDraft,
} from "../web/src/agentformcheck.ts";

const draft = (x: Partial<ProviderDraft> = {}): ProviderDraft => ({ id: "", label: "Acme", kind: "openai-compatible", apiKey: "", models: "acme-small", ...x });

test("provider dialog: an empty Models list or a missing key is named next to its field", () => {
  assert.deepEqual(providerProblems(draft()), {});
  assert.deepEqual(providerProblems(draft({ models: "" })), { models: "Add at least one model." });
  assert.deepEqual(providerProblems(draft({ models: " , ,  " })), { models: "Add at least one model." });
  // Anthropic and OpenAI always need a key; an OpenAI-compatible server often runs locally without one
  assert.deepEqual(providerProblems(draft({ kind: "anthropic" })), { apiKey: "Enter the API key." });
  assert.deepEqual(providerProblems(draft({ kind: "openai", apiKey: "   " })), { apiKey: "Enter the API key." });
  assert.deepEqual(providerProblems(draft({ kind: "openai", apiKey: "sk-example" })), {});
  // editing a provider whose key is saved: an empty field keeps the saved key
  assert.deepEqual(providerProblems(draft({ kind: "anthropic" }), true), {});
  // the name makes the ID when the ID field is empty
  assert.deepEqual(providerProblems(draft({ label: "" })), { label: "Enter a name." });
  assert.deepEqual(providerProblems(draft({ label: "!!!" })), { label: "Use at least one letter or number in the name." });
  assert.deepEqual(providerProblems(draft({ label: "", id: "acme" })), {});
  const all = providerProblems(draft({ label: "", kind: "anthropic", models: "" }));
  assert.deepEqual(Object.keys(all).sort(), ["apiKey", "label", "models"]);
});

test("provider dialog: Save sends the same ID and models as before", () => {
  assert.equal(providerId({ id: "", label: "Acme Models!" }), "acmemodels");
  assert.equal(providerId({ id: "acme-1", label: "Other" }), "acme-1");
  assert.deepEqual(providerModels("acme-small, acme-large  acme/tiny"), ["acme-small", "acme-large", "acme/tiny"]);
});

test("add an agent: name, handle and engine are named next to their fields", () => {
  const ready = { id: "example-engine", name: "Example", installed: true, installing: false };
  assert.deepEqual(agentProblems({ name: "Designer", handle: "designer", engine: "example-engine" }, { engine: ready }), {});
  assert.deepEqual(agentProblems({ name: "", handle: "", engine: "example-engine" }, { engine: ready }), { name: "Enter a name." });
  // a name with no letters or digits makes no handle
  assert.deepEqual(agentProblems({ name: "***", handle: "", engine: "example-engine" }), { handle: "Pick a handle. Use letters, numbers, - or _." });
  for (const h of ["d", "1designer", "-designer", "a".repeat(31)])
    assert.equal(agentProblems({ name: "Designer", handle: h, engine: "e" }).handle, "The handle must start with a letter and be 2 to 30 characters.", h);
  assert.equal(agentProblems({ name: "All", handle: "all", engine: "e" }).handle, "@all is kept for mentioning every agent. Pick another handle.");
  assert.equal(agentProblems({ name: "Designer", handle: "designer", engine: "e" }, { taken: ["designer"] }).handle, "@designer is taken. Pick another handle.");
  assert.equal(agentProblems({ name: "kit two", handle: "kit3", engine: "e" }, { names: ["Writer", "Kit-Two"] }).name, "Another agent is named Kit-Two. Pick another name.");
  assert.deepEqual(agentProblems({ name: "Designer", handle: "designer", engine: "" }), { engine: "Pick an engine." });
  const off = { ...ready, installed: false };
  assert.equal(agentProblems({ name: "Designer", handle: "designer", engine: off.id }, { engine: off, canInstall: true }).engine, "Install Example first, or pick another engine.");
  assert.equal(agentProblems({ name: "Designer", handle: "designer", engine: off.id }, { engine: off }).engine, "Ask an admin to install Example, or pick another engine.");
  // an engine still installing is fine: the agent starts once it's ready
  assert.deepEqual(agentProblems({ name: "Designer", handle: "designer", engine: off.id }, { engine: { ...off, installing: true } }), {});
});

test("summary line and save errors", () => {
  assert.equal(problemsSummary({}), "");
  assert.ok(noProblems({}));
  assert.equal(problemsSummary({ models: "Add at least one model." }), "Add at least one model.");
  assert.equal(problemsSummary({ models: "Add at least one model.", apiKey: "Enter the API key." }), "Fix the 2 fields marked below.");
  assert.equal(saveError(new Error("@designer is taken")), "@designer is taken");
  assert.equal(saveError(new Error("")), "Couldn't save. Try again.");
  assert.equal(saveError("Network error"), "Network error");
});

test("the form's checks agree with what the server refuses", async () => {
  assert.deepEqual([...MENTION_ALL].sort(), [...MENTION_ALL_HANDLES].sort());
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const taken: string[] = [];
    for (const handle of ["d", "1designer", "all", "designer", "designer"]) {
      const flagged = !noProblems(agentProblems({ name: "Designer", handle, engine: "e" }, { taken }));
      const r = await owner.post("/api/agents", { name: "Designer", handle });
      assert.equal(r.status === 200, !flagged, `${handle}: ${JSON.stringify(r.json)}`);
      if (r.status === 200) taken.push(handle);
    }
    // a refusal the form can't see coming comes back as a message the form shows
    const again = await owner.post("/api/agents", { name: "Designer", handle: "designer" });
    assert.equal(again.status, 400);
    assert.match(String(again.json.error), /@designer is taken/);
    assert.equal((await owner.post("/api/agents", { name: "", handle: "designer2" })).status, 400);
    // the server takes a provider with no models and no key, so the dialog is what stops it
    const p = await owner.put("/api/providers/acme", { kind: "anthropic", baseUrl: "", label: "Acme", models: [] });
    assert.equal(p.status, 200);
    assert.ok(!noProblems(providerProblems(draft({ kind: "anthropic", models: "" }))));
  } finally {
    await h.close();
  }
});
