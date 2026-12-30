// SPDX-License-Identifier: AGPL-3.0-only
// A task list's card in the chat (web/src/plansteps.ts, web/src/ui/plancard.tsx): open tasks first, the
// finished ones as one line.
import { test } from "node:test";
import assert from "node:assert/strict";
import { finishedLine, planSteps } from "../web/src/plansteps.ts";

const t = (id: string, status: "todo" | "working" | "needs_you" | "checking" | "done" | "cancelled") => ({ id, status });

test("what waits for a person is first, then what runs, then the rest, each in the list's order", () => {
  const steps = [t("a", "done"), t("b", "todo"), t("c", "working"), t("d", "needs_you"), t("e", "todo"), t("f", "checking"), t("g", "cancelled")];
  const { open, finished } = planSteps(steps);
  assert.deepEqual(open.map((x) => x.id), ["d", "c", "f", "b", "e"]);
  assert.deepEqual(finished.map((x) => x.id), ["a", "g"]);
  assert.deepEqual(steps.map((x) => x.id), ["a", "b", "c", "d", "e", "f", "g"], "the list itself stays as it was");
});

test("the finished ones in one line", () => {
  assert.equal(finishedLine([t("a", "done"), t("b", "done")]), "2 done");
  assert.equal(finishedLine([t("a", "cancelled")]), "1 canceled");
  assert.equal(finishedLine([t("a", "done"), t("b", "cancelled"), t("c", "done")]), "2 done, 1 canceled");
  assert.equal(finishedLine([]), "");
});
