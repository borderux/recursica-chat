// SPDX-License-Identifier: AGPL-3.0-only
// The number on the rail's Board icon (web/src/needsyoucount.ts, web/src/ui/needsyoubadge.tsx): it counts the
// Board's cards in Needs input and stays live from task events. The rail has no icon for Needs input or for
// Tasks; their addresses, and every link to them, lead to the board. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { afterTask, inNeedsYou, needsYouIds } from "../web/src/needsyoucount.ts";
import { COLUMNS, NO_FILTERS, boardForTasks, boardOf, boardUrl, filterCount, readQuery, shownColumns } from "../web/src/board.ts";
import { startApp, setupOwner, mockAgent } from "./helpers.ts";
import type { Task } from "../web/src/api.ts";

const t = (id: string, status: Task["status"], archivedAt: number | null = null) => ({ id, status, archivedAt });

test("the count: tasks in Needs you, not archived", () => {
  assert.equal(inNeedsYou(t("t1", "needs_you")), true);
  assert.equal(inNeedsYou(t("t2", "needs_you", 5)), false, "an archived task left the board");
  for (const s of ["todo", "working", "checking", "done", "cancelled"] as const) assert.equal(inNeedsYou(t("t", s)), false, s);
  assert.deepEqual([...needsYouIds([t("a", "needs_you"), t("b", "working"), t("c", "needs_you"), t("d", "needs_you", 1)])], ["a", "c"]);
});

test("a live task event: leaving counts down at once, coming in asks the board again", () => {
  const ids = new Set(["a", "b"]);
  const left = afterTask(ids, t("a", "working"));
  assert.deepEqual([...left.ids], ["b"]);
  assert.equal(left.reload, false);
  const archived = afterTask(ids, t("b", "needs_you", 9));
  assert.deepEqual([...archived.ids], ["a"], "archived: off the board");
  const came = afterTask(ids, t("c", "needs_you"));
  assert.equal(came.ids, ids, "not counted until the board says it shows it");
  assert.equal(came.reload, true);
  const same = afterTask(ids, t("a", "needs_you"));
  assert.equal(same.ids, ids, "still there: nothing changes");
  assert.equal(same.reload, false);
  const elsewhere = afterTask(ids, t("z", "working"));
  assert.equal(elsewhere.ids, ids);
  assert.equal(elsewhere.reload, false, "a task that was never in Needs you doesn't matter");
});

test("the board's column filter: one column, in the address, cleared with the rest", () => {
  const q = readQuery("?column=needs_you");
  assert.equal(q.column, "needs_you");
  assert.deepEqual(shownColumns(q).map((c) => c.key), ["needs_you"]);
  assert.equal(filterCount(q), 1, "it counts as a filter, so Clear shows");
  assert.deepEqual(shownColumns({ ...q, ...NO_FILTERS }), COLUMNS, "Clear brings back all four");
  assert.equal(boardUrl({ ...q, ...NO_FILTERS }), "/board");
  assert.equal(readQuery("?column=nonsense").column, "", "a column the board doesn't have: all of them");
  assert.equal(boardUrl(q, "t_1"), "/board?column=needs_you&task=t_1", "a task opens over the filtered board");
});

test("an address of the Tasks screen: the board, one chat's part of it, or the task's card", () => {
  assert.equal(boardForTasks(), "/board", "no filter");
  assert.equal(boardForTasks("c_1"), "/board?chat=c_1");
  assert.equal(boardForTasks("t_1"), "/board?task=t_1");
  assert.equal(boardForTasks("c_1", "t_1"), "/board?chat=c_1&task=t_1");
  assert.equal(boardForTasks("c 1&x"), "/board?chat=c+1%26x", "never more than a chat's id");
  assert.equal(boardOf(), "/board");
});

test("the rail: Board carries the number, no icon for Needs input or Tasks, and nothing in the web app links to their old addresses", () => {
  const web = new URL("../web/src/", import.meta.url);
  const app = readFileSync(new URL("App.tsx", web), "utf8");
  assert.match(app, /\{item\("board", "layers", "Board", "\/board"\)\}\s*<NeedsYouNumber n=\{needsYou\} \/>/);
  assert.doesNotMatch(app, /item\("(needs|tasks)"/);
  assert.match(app, /case "tasks":[\s\S]{0,240}<TasksRedirect /);
  assert.match(app, /case "needs":[\s\S]{0,240}<NeedsRedirect /);
  // the Tasks screen's own file is upstream's and stays as it is. The store's notice of an approval goes to
  // /needs/<id>, as the server's notices do, and NeedsRedirect finds its chat
  const files = (readdirSync(web, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && f !== "screens/Tasks.tsx");
  assert.ok(files.includes("screens/Chats.tsx"));
  for (const f of files) assert.doesNotMatch(readFileSync(new URL(f, web), "utf8"), /go\([^)]*["'`]\/(tasks\b|needs["'`])/, f);
});

test("the count equals the filtered board: GET /api/board's Needs you tasks, for the person signed in", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const agent = await mockAgent(owner, "designer");
    const svc = h.app.svc;
    const mine = (await owner.post("/api/chats", { name: "acme launch", agents: [agent.id] })).json.chat.id;
    const member = (await owner.post("/api/users", { email: "person-b@example.com", name: "Person B", password: "example-password-1", role: "member" })).json.user.id;
    // a chat the owner isn't in: an admin may get its events, but the board leaves it out
    const theirs = svc.createChat("group", "example-app", member, [{ type: "user", id: member }, { type: "agent", id: agent.id }]);
    const make = (chatId: string, title: string, status: string) => {
      const x = svc.createTask({ chatId, title, assigneeType: "agent", assigneeId: agent.id, planId: "", createdBy: agent.id });
      if (status !== "todo") svc.updateTask(x.id, { status });
      return x.id as string;
    };
    const a = make(mine, "Pick the hero image", "needs_you");
    make(mine, "Draft the page", "working");
    const b = make(mine, "Approve the copy", "needs_you");
    make(theirs, "Their question", "needs_you");
    const board = (await owner.get("/api/board")).json;
    assert.deepEqual([...needsYouIds(board.tasks)].sort(), [a, b].sort(), "the owner's board: their own chats only, as the board shows them");
    const shown = board.tasks.filter((x: Task) => shownColumns(readQuery("?column=needs_you"))[0].statuses.includes(x.status));
    assert.equal(needsYouIds(board.tasks).size, shown.length, "badge = the cards in the filtered board");
  } finally {
    await h.close();
  }
});
