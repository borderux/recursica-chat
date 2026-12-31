// SPDX-License-Identifier: AGPL-3.0-only
// What a task made, as links (server/src/taskresults.ts, web/src/taskresults.ts), and a question that shows as an
// ordinary message with small buttons (server/src/questionmessage.ts). Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { addressRefusal, resultAddresses } from "../server/src/resultaddresses.ts";
import { newestOf, openLabel, openText, opensMade, saidOf, resultHref } from "../web/src/taskresults.ts";

// the addresses results may lead to (server/src/resultaddresses.ts)
const LIST = "https://example.com";
process.env.CIRCLECHAT_RESULT_ADDRESSES = LIST;

const PNG = Buffer.from("89504e470d0a1a0a0000000d494844520000002800000014080200000000000000", "hex");

async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const designer = await mockAgent(owner, "designer");
  const other = await mockAgent(owner, "reviewer");
  for (const c of [["service-create", "example-service"], ["service-drive", "example-service", "designer"]]) serviceCommand(h.app.db, c[0], c.slice(1));
  const token = serviceCommand(h.app.db, "service-token", ["example-service"]).stdout ?? "";
  const service = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  const chat = (await owner.post("/api/chats", { name: "acme launch", agents: [designer.id, other.id] })).json.chat;
  const make = (title: string, agentId: string) => h.app.svc.createTask({ chatId: chat.id, title, assigneeType: "agent", assigneeId: agentId, createdBy: agentId }).id as string;
  const file = async (task: string, name: string) => ((r) => (r.file ?? r.files[0]).id as string)((await service("POST", `/api/service/tasks/${task}/files`, { name, data: PNG.toString("base64") })).json);
  return { owner, service, chat, designer, other, make, file };
}

test("a task carries what it made: checked links, live, also once it's done, and without what is gone", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const task = s.make("Map user flows", s.designer.id);
    const put = (results: unknown, id = task) => s.service("PUT", `/api/service/tasks/${id}/results`, { results });
    assert.equal((await s.service("GET", "/api/service/features")).json.taskResults, true);
    const picture = await s.file(task, "layout.png");
    const elsewhere = await s.file(s.make("Another task", s.designer.id), "other.png");
    const url = "https://example.com/repo/blob/abc123/flows.md";
    for (const [bad, why] of [
      [undefined, /a list/],
      [Array.from({ length: 41 }, () => ({ name: "x", url })), /0 to 40/],
      [[{ name: "", url }], /name/],
      [[{ name: "x".repeat(61), url }], /name/],
      [[{ name: "x" }], /one of the two/],
      [[{ name: "x", url, file: picture }], /one of the two/],
      [[{ name: "x", url: "http://example.com" }], /https/],
      [[{ name: "x", url: "javascript:alert(1)" }], /https/],
      [[{ name: "x", url: "https://a:b@example.com" }], /password/],
      [[{ name: "x", url, newest: "data:text/html,x" }], /newest/],
      [[{ name: "x", file: elsewhere }], /on this task/],
      [[{ name: "x", url, picture: elsewhere }], /on this task/],
      [[{ name: "x", url, onclick: "x" }], /it takes/],
    ] as const) {
      const r = await put(bad);
      assert.equal(r.status, 400, JSON.stringify(bad)?.slice(0, 80));
      assert.match(r.json.error, why);
    }
    assert.equal("results" in h.app.svc.task(task), false, "nothing without results");
    let events = 0;
    h.app.svc.bus.onEvent((e: any) => e.type === "task" && e.task.id === task && events++);
    const results = [{ name: "User flows", url, newest: "https://example.com/repo/blob/main/flows.md" }, { name: "Layout", url, picture }];
    assert.deepEqual((await put(results)).json.task.results, results);
    assert.equal(events, 1);
    await put(results);
    assert.equal(events, 1, "the same again tells nobody");
    assert.deepEqual((await s.owner.get(`/api/tasks?chat=${s.chat.id}`)).json.tasks.find((t: any) => t.id === task).results, results, "for people too");
    h.app.svc.updateTask(task, { status: "done" });
    assert.equal((await put([...results, { name: "Drawing", file: picture }, { name: "Wireframe", picture }])).status, 200, "after it's done, and only a picture");
    h.app.db.prepare("DELETE FROM files WHERE id = ?").run(picture);
    assert.deepEqual(h.app.svc.task(task).results, [results[0], { name: "Layout", url }], "a picture that is gone, and a result whose file is gone");
    assert.equal("results" in (await put([])).json.task, false);
    assert.equal((await put(results.slice(0, 1), s.make("Review", s.other.id))).status, 403, "another agent's task");
    assert.equal((await put([], "t_none")).status, 404);
    assert.deepEqual([resultHref({ url }), resultHref({ file: "f 1" })], [url, "/api/files/f%201"]);
  } finally {
    await h.close();
  }
});

test("a result leads only to an address of this server's list", async () => {
  const at = (list: string, url: string) => addressRefusal(url, { CIRCLECHAT_RESULT_ADDRESSES: list });
  const list = "https://git.example.com/acme, https://previews.example.com:8443";
  for (const yes of ["https://git.example.com/acme", "https://git.example.com/acme/site/commit/abc", "https://previews.example.com:8443/", "https://previews.example.com:8443/a%2Fb"]) assert.equal(at(list, yes), "", yes);
  for (const no of ["https://git.example.com/", "https://git.example.com/acme-other/x", "https://git.example.com/acme/../other", "https://git.example.com/acme/%2e%2e/other", "https://git.example.com/acme/..%2Fother", "https://previews.example.com/", "https://git.example.com.evil.example/acme", "https://evil.example/https://git.example.com/acme"]) assert.match(at(list, no), /may not lead to https:/, no);
  assert.match(at("", "https://example.com/"), /no list of addresses/);
  const said: string[] = [];
  for (const bad of ["http://git.example.com", "git.example.com", "https://a:b@git.example.com", "https://*.example.com"]) assert.equal(resultAddresses({ CIRCLECHAT_RESULT_ADDRESSES: `https://example.com,${bad}` }, (l) => said.push(l)), null, bad);
  assert.equal(said.length, 4);
  assert.ok(said.every((l) => !l.includes("a:b")), "no password in the log");
  const h = await startApp();
  try {
    const s = await seed(h);
    const task = s.make("Map user flows", s.designer.id);
    const url = "https://example.com/flows", picture = await s.file(task, "layout.png");
    const put = (results: unknown) => s.service("PUT", `/api/service/tasks/${task}/results`, { results });
    const elsewhere = await put([{ name: "Flows", url: "https://elsewhere.example/flows" }]);
    assert.deepEqual([elsewhere.status, /may not lead to https:\/\/elsewhere\.example/.test(elsewhere.json.error)], [400, true]);
    assert.equal((await put([{ name: "Flows", url, newest: "https://elsewhere.example/flows" }])).status, 400);
    const row = async (to: string) => {
      const r = await s.service("POST", `/api/service/chats/${s.chat.id}/status`, { agent: "designer", line: "Working", helpers: [{ id: "s1", name: "Flows", line: "", state: "done", url: to }] });
      assert.ok(r.status < 300, JSON.stringify(r.json));
      return (await s.service("GET", `/api/service/status/${r.json.messageId}`)).json.helpers[0].url;
    };
    assert.deepEqual([await row(url), await row("https://elsewhere.example/flows")], [url, undefined]);
    await put([{ name: "Flows", url }, { name: "Layout", url, picture }]);
    assert.equal((await s.service("GET", "/api/service/features")).json.resultLinks, true);
    delete process.env.CIRCLECHAT_RESULT_ADDRESSES;
    assert.equal((await s.service("GET", "/api/service/features")).json.resultLinks, false);
    assert.deepEqual(h.app.svc.task(task).results, [{ name: "Layout", picture }], "stored before, and not on the list now");
    assert.match((await put([{ name: "Flows", url }])).json.error, /no list of addresses/);
    assert.equal((await put([{ name: "Layout", picture }])).status, 200, "a picture needs no list");
  } finally {
    process.env.CIRCLECHAT_RESULT_ADDRESSES = LIST;
    await h.close();
  }
});

test("a question that shows as a message: nothing waits, one choice is enough, and what asks for more is refused", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const task = s.make("Write the brief", s.designer.id);
    h.app.svc.updateTask(task, { status: "working" });
    const change = { value: "change", label: "Change", note: true };
    const ask = (more: object = {}) => s.service("POST", `/api/service/tasks/${task}/comments`, { body: "The page lists the beds.", choices: [change], optional: true, asMessage: true, ...more });
    for (const [bad, why] of [
      [{ optional: undefined }, /optional: true/],
      [{ asMessage: "yes" }, /true or false/],
      [{ stays: true }, /no stays/],
      [{ groups: [{ id: "a", label: "A", choices: [], own: true }] }, /no groups/],
      [{ takes: { choice: "undo", inMs: 180_000 } }, /no takes/],
      [{ choices: [change, { value: "approve", label: "Approve" }] }, /approval/],
      [{ choices: [change, { value: "a", label: "A" }, { value: "b", label: "B" }, { value: "c", label: "C" }] }, /1 to 3/],
    ] as const) {
      const r = await ask(bad);
      assert.equal(r.status, 400, JSON.stringify(bad));
      assert.match(r.json.error, why);
    }
    const q = (await ask({ choices: [change, { value: "undo", label: "Undo" }] })).json.comment;
    assert.equal(q.asMessage, true);
    assert.deepEqual([h.app.svc.task(task).status, h.app.svc.task(task).openQuestion ?? null], ["working", null], "it waits for nobody");
    await s.service("POST", `/api/service/chats/${s.chat.id}/agent-messages`, { agent: "designer", text: q.body, question: { taskId: task, commentId: q.id } });
    assert.equal((await s.owner.post(`/api/tasks/${task}/comments/${q.id}/answer`, { choice: "change", note: "Add a map." })).status, 201);
    const said = (h.app.svc.messages(s.chat.id) as any[]).at(-1);
    assert.deepEqual([said.authorType, said.body, said.meta.answers.commentId], ["user", "Add a map.", q.id], "the person's own words");
    assert.equal(h.app.svc.task(task).status, "working");
  } finally {
    await h.close();
  }
});

test("a finished row's Open: a page or its picture, never a file; for a step the one thing it made; several have their names", () => {
  const made = { name: "Layout", url: "https://example.com/layout" }, url = "https://example.com/page", drawn = { name: "Wireframe", picture: "f1" }, data = { name: "Data", file: "f2" };
  const opens = (h: object, results?: object[]) => opensMade({ state: "done", ...h } as any, results as any);
  assert.deepEqual(opens({}, [made]), { href: made.url });
  assert.deepEqual(opens({}, [data]), { href: "/api/files/f2" });
  assert.deepEqual(opens({}, [drawn]), { picture: "f1", name: "Wireframe" });
  assert.deepEqual(opens({ under: "s5" }, [data, drawn]), { picture: "f1", name: "Wireframe" });
  assert.equal(opens({ under: "s5" }, [data]), undefined, "a page never opens its data");
  assert.deepEqual(opens({ under: "s5" }, [{ ...drawn, url }]), { href: url }, "the page itself, once it's there");
  assert.deepEqual(opens({ url, under: "s5" }, [drawn]), { href: url });
  // the words: a wireframe says so, and once the page is there it's the page
  const words = (h: object, results: object[]) => openText(opens(h, results)!);
  assert.equal(words({ under: "s5" }, [data, drawn]), "Open the wireframe");
  assert.equal(words({ under: "s5" }, [{ ...drawn, url }]), "Open");
  assert.equal(words({ under: "s5", url }, [drawn]), "Open");
  assert.equal(words({ under: "s5" }, [{ name: "Layout", picture: "f1" }]), "Open");
  assert.equal(words({}, [made]), "Open");
  // a screen reader hears the same words first, then the page
  assert.equal(openLabel({ picture: "f1", name: "Wireframe" }, { name: "Orders", number: "3" }), "Open the wireframe, 3 Orders");
  assert.equal(openLabel({ href: url }, { name: "Orders", number: "3" }), "Open, 3 Orders, opens in a new tab");
  assert.equal(openLabel({ href: url }, { name: "Labels" }), "Open, Labels, opens in a new tab");
  assert.equal(saidOf({ href: url }, "Labels"), "Labels, opens in a new tab");
  assert.deepEqual(opens({ url }), { href: url });
  assert.equal(opens({}, [made, data]), undefined);
  assert.equal(opens({}), undefined, "it made nothing");
  assert.equal(opens({ url: "javascript:alert(1)" }), undefined);
  assert.equal(opens({ state: "running", url }, [made]), undefined);
});

test("what was made again: Open takes the newest version, for a page and for a step", () => {
  // as a service sends them: each version beside the one before, the oldest first, the older ones with where the newest is
  const w = (n: number, last: number) => ({ name: `Wireframe, version ${n}`, ...(n < last ? { newestFile: `w${last}` } : {}), picture: `w${n}` });
  const l = (n: number, last: number) => ({ name: `Labels, version ${n}`, url: `https://example.com/labels/${n}`, ...(n < last ? { newest: `https://example.com/labels/${last}` } : {}) });
  const data = { name: "Data", url: "https://example.com/data" };
  const page = { state: "done", under: "s5" } as any, step = { state: "done" } as any, orders = { name: "Orders", number: "3" };
  for (const last of [2, 3]) {
    const drawn = Array.from({ length: last }, (_, k) => w(k + 1, last)), linked = Array.from({ length: last }, (_, k) => l(k + 1, last));
    const to = opensMade(page, drawn)!;
    assert.deepEqual(to, { picture: `w${last}`, name: `Wireframe, version ${last}` });
    assert.equal(openLabel(to, orders), "Open the wireframe, 3 Orders", "the version is no part of the words");
    assert.deepEqual(opensMade(page, linked), { href: `https://example.com/labels/${last}` });
    assert.deepEqual(opensMade(page, [...drawn, { name: "Page", url: "https://example.com/page" }]), { href: "https://example.com/page" }, "the page itself, once it's there");
    // a step that made one thing, in several versions
    assert.deepEqual(opensMade(step, linked), { href: `https://example.com/labels/${last}` });
    assert.deepEqual(opensMade(step, drawn), { picture: `w${last}`, name: `Wireframe, version ${last}` });
    // several things: no "Open", and each has its name once
    assert.equal(opensMade(step, [...linked, data]), undefined);
    assert.deepEqual(newestOf([...linked, data]).map((r) => r.name), [`Labels, version ${last}`, "Data"]);
    // the server drops a link its list doesn't allow, so an older version may say nothing: its name still does
    assert.deepEqual(opensMade(page, drawn.map(({ newestFile: _, ...r }: any) => r)), { picture: `w${last}`, name: `Wireframe, version ${last}` });
  }
  // a newer version on another task: this step still opens what it made itself
  assert.deepEqual(opensMade(step, [{ ...data, newest: "https://example.com/data/2" }]), { href: data.url });
  // the newest is gone, and only the older one is left
  assert.deepEqual(opensMade(page, [w(1, 2)]), { picture: "w1", name: "Wireframe, version 1" });
  assert.deepEqual(newestOf([]), []);
});
