// SPDX-License-Identifier: AGPL-3.0-only
// The steps of a page in an agent's work bubble (server/src/rowsteps.ts, web/src/rowsteps.ts). Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { parseSteps, withStepClocks } from "../server/src/rowsteps.ts";
import { countOf, lineOf, openedRows, opensItself, stepClock, stepName } from "../web/src/rowsteps.ts";
import { pageNumbers } from "../web/src/pagenumbers.ts";

const STEPS = [
  { id: "parts", name: "Choose and arrange the parts", state: "done", ms: 41_000 },
  { id: "form", name: "Plan the form", state: "skipped" },
  { id: "phone", name: "Plan the phone layout", state: "running" },
  { id: "copy", name: "Write the copy", state: "waiting" },
];

test("a page's steps are kept as sent, its running step counts, and the step over the pages has their sum", async () => {
  const h = await startApp();
  try {
    const owner = await setupOwner(h);
    const designer = await mockAgent(owner, "designer");
    const { svc, db } = h.app;
    serviceCommand(db, "service-create", ["example-service"]);
    serviceCommand(db, "service-drive", ["example-service", "designer"]);
    const token = serviceCommand(db, "service-token", ["example-service"]).stdout ?? "";
    const service = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, json: (await r.json()) as any };
    };
    const chat = (await owner.post("/api/chats", { name: "example-app", agents: [designer.id] })).json.chat;
    assert.equal((await service("GET", "/api/service/features")).json.rowSteps, true);
    const task = (title: string) => svc.createTask({ chatId: chat.id, title, assigneeType: "agent", assigneeId: designer.id, createdBy: designer.id }).id as string;
    const [list, form] = [task("Order list"), task("Order form")];
    svc.updateTask(list, { status: "working" });
    const rows = (steps: object[], state = "running") => [
      { id: "pages", name: "Design pages", line: "", state: "running" },
      { id: "list", name: "Order list", line: "Plan the phone layout", state, taskId: list, under: "pages", steps },
      { id: "form", name: "Order form", line: "", state: "waiting", taskId: form, under: "pages", steps: STEPS.map(({ ms: _, ...s }) => ({ ...s, state: "waiting" })) },
    ];
    const post = await service("POST", `/api/service/chats/${chat.id}/status`, { agent: "designer", line: "Designing.", helpers: rows(STEPS) });
    assert.equal(post.status, 201, JSON.stringify(post.json));
    const id = post.json.messageId as string, row = (i: number) => svc.message(id)!.meta.helpers[i];
    assert.deepEqual((await service("GET", `/api/service/status/${id}`)).json.helpers[1].steps, STEPS, "the service reads what it sent");
    const since = row(1).steps[2].clock.since;
    assert.ok(since);
    assert.deepEqual([row(1).steps[0].clock, row(2).steps[0].clock, row(0).clock], [undefined, undefined, row(1).clock]);
    // only a line changes: the steps and their time stay
    await service("PATCH", `/api/service/status/${id}`, { line: "Designing the pages." });
    assert.equal(row(1).steps[2].clock.since, since);
    // it asks a person: neither the page nor its step counts on
    svc.updateTask(list, { status: "needs_you" });
    assert.deepEqual([row(1).steps[2].clock.since, row(0).clock.since], [null, null]);
    svc.updateTask(list, { status: "working" });
    assert.ok(row(1).steps[2].clock.since);
    // done, and once more after a check
    const again = [STEPS[0], STEPS[1], { ...STEPS[2], state: "done", ms: 9_000 }, { ...STEPS[2], try: 2 }, STEPS[3]];
    assert.equal((await service("PATCH", `/api/service/status/${id}`, { helpers: rows(again) })).status, 200);
    assert.deepEqual([row(1).steps[2].clock.since, row(1).steps[2].ms, row(1).steps[3].try, !!row(1).steps[3].clock.since], [null, 9_000, 2, true]);
    await service("PATCH", `/api/service/status/${id}`, { done: true });
    assert.equal(row(1).steps[3].clock.since, null, "nothing counts once the work has ended");
  } finally {
    await h.close();
  }
});

test("a list that can't be is refused, with the reason", () => {
  const no = (v: unknown) => assert.match((parseSteps(v, "helper 1") as { error: string }).error, /helper 1/, JSON.stringify(v));
  for (const v of ["x", Array(21).fill(STEPS[0]), [{}], [{ ...STEPS[0], name: " " }], [{ ...STEPS[0], name: "x".repeat(61) }], [{ ...STEPS[0], state: "failed" }], [{ ...STEPS[0], ms: -1 }], [{ ...STEPS[0], try: 0 }], [STEPS[0], STEPS[0]]]) no(v);
  assert.equal(parseSteps(undefined, "helper 1"), undefined);
  assert.equal(parseSteps([], "helper 1"), undefined);
});

test("a silent agent's step stops at the last sign, and the pages' times add up", () => {
  const page = (id: string, clock: any, state = "running") => ({ id, name: id, state, under: "pages", clock, steps: [{ id: "a", name: "A", state: "running" as const, clock: { worked: 0, since: 1_000 } }] });
  const before = [page("one", { worked: 0, since: 1_000 })];
  const out = withStepClocks([{ id: "pages", state: "running", clock: { worked: 99, since: 5 } } as any, page("one", { worked: 4_000, since: null, silent: 5_000 }), page("two", { worked: 7_000, since: null }, "done")], before, 60_000);
  assert.deepEqual(out[1].steps![0].clock, { worked: 4_000, since: null });
  assert.deepEqual(out[0].clock, { worked: 11_000, since: null, silent: 5_000 });
});

test("the pages show until all of it is done, each says what it's at in one line, and a person's choice stays", () => {
  const row = (o: object): any => ({ id: "x", name: "Design pages", state: "running", ...o });
  const pages = [row({ id: "p1", under: "x", steps: STEPS }), row({ id: "p2", under: "x", steps: STEPS })];
  const all = (o: object) => [row(o), ...pages];
  assert.deepEqual([opensItself(row({})), opensItself(row({ state: "done" }))], [true, false]);
  const page = { steps: STEPS };
  assert.deepEqual([{ clock: { worked: 0, since: 5 } }, { clock: { worked: 5, since: null } }, { state: "done" }, { state: "waiting" }].map((o) => opensItself(row({ ...page, ...o }))), [false, false, false, false]);
  const done = all({ state: "done" });
  assert.deepEqual([countOf(done[0], done), countOf(done[0], done.slice(0, 2)), countOf(row({}), all({}))], ["2 pages", "1 page", "0 of 2"]);
  assert.equal(countOf(row({ line: "3 of 7" }), all({})), "3 of 7", "as its agent says it");
  assert.equal(countOf(row({}), [row({}), { ...pages[0], state: "done" }, row({ id: "p3", under: "x", number: "2" })]), "1 of 2");
  assert.equal(countOf(row({}), [row({})]), "");
  const box = new Map<string, string>(), store = { getItem: (k: string) => box.get(k) ?? null, setItem: (k: string, v: string) => void box.set(k, v) };
  openedRows(store).set("m p1", false);
  assert.deepEqual([openedRows(store).get("m p1"), openedRows(store).get("m p2"), openedRows(undefined).get("m p1")], [false, undefined, undefined]);
});

test("a step's words and its time", () => {
  const s = (o: object): any => ({ id: "a", name: "Plan the phone layout", state: "running", clock: { worked: 1, since: 2 }, ...o });
  assert.deepEqual([s({}), s({ try: 2 }), s({ try: 9 })].map(stepName), ["Plan the phone layout", "Plan the phone layout, second try", "Plan the phone layout, try 9"]);
  assert.deepEqual([s({ ms: 5 }), s({ state: "done", ms: 5 }), s({ state: "done" }), s({ state: "skipped" }), s({ state: "waiting" })].map(stepClock), [{ worked: 1, since: 2 }, { worked: 5, since: null }, { worked: 1, since: 2 }, undefined, undefined]);
  // an open page says its step once; one that waits says why
  assert.deepEqual([lineOf(s({ line: "", steps: [s({})] }), true), lineOf(s({ line: "Waiting for its turn", steps: [s({})] }), false), lineOf(s({ line: "Waiting for its turn", steps: [s({ state: "waiting" })] }), true), lineOf(s({ line: "2 of 7" }), true)], ["", "Plan the phone layout", "Waiting for its turn", ""]);
});

test("pages are numbered by their level; one that's gone has no number, and the others keep theirs", () => {
  const at = (...l: number[]) => pageNumbers(l.map((level) => ({ level })));
  assert.deepEqual(at(1, 2, 3, 2, 2, 1, 2), ["1", "1.1", "1.1.1", "1.2", "1.3", "2", "2.1"]);
  assert.deepEqual(at(3, 1, 3), ["1", "2", "2.1"], "never deeper than one below the page above it");
  assert.deepEqual(pageNumbers([{ level: 1 }, { level: 1, gone: true }, { level: 1 }]), ["1", "", "2"]);
  assert.deepEqual(pageNumbers([{ level: 1 }, { level: 2 }, { level: 3 }, { level: 2, dialog: true }, { level: 2 }]), ["1", "1.1", "1.1.1", "", "1.2"], "a dialog has none, and none is left out for it");
  assert.deepEqual(pageNumbers([{}, {}]), ["", ""], "no levels: no numbers");
});
