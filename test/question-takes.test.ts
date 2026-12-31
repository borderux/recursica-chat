// SPDX-License-Identifier: AGPL-3.0-only
// A question with a time limit (server/src/questiontakes.ts, web/src/questiontakes.ts): it counts down to a moment the
// server keeps, stops for good once somebody begins to answer, says what was taken in the agent's words, and opens
// again with "Change". Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { AGAIN_AFTER_MS, countAgain } from "../server/src/takesagain.ts";
import { againLine, canChange, counts, takingLine, tookText, watched } from "../web/src/questiontakes.ts";
import { closedLead, closedLine } from "../web/src/questionclosed.ts";

const CHOICES = [
  { value: "notice", label: "Copyright notice" },
  { value: "links", label: "Links to the main pages" },
  { value: "words", label: "Something else", note: true },
];
const TEXT = "I'm taking the copyright notice in the footer.";

async function seed() {
  const h = await startApp();
  const owner = await setupOwner(h);
  const designer = await mockAgent(owner, "designer");
  const db = h.app.db;
  serviceCommand(db, "service-create", ["example-service"]);
  serviceCommand(db, "service-drive", ["example-service", "designer"]);
  const token = serviceCommand(db, "service-token", ["example-service"]).stdout ?? "";
  const service = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  const chat = (await owner.post("/api/chats", { name: "example-app", agents: [designer.id] })).json.chat;
  const t = h.app.svc.createTask({ chatId: chat.id, title: "Design the footer", assigneeType: "agent", assigneeId: designer.id, createdBy: designer.id });
  h.app.svc.updateTask(t.id, { status: "working" });
  const at = `/api/service/tasks/${t.id}/comments`, people = `/api/tasks/${t.id}/comments`;
  const ask = (more: object = {}) => service("POST", at, { body: "What goes in the footer?", title: "What goes in the footer?", choices: CHOICES, takes: { choice: "notice", inMs: 180_000 }, ...more });
  // the moment has come
  const due = (id: string) => db.prepare("UPDATE task_comments SET takes = json_set(takes, '$.at', 1) WHERE id = ?").run(id);
  const take = (id: string, more: object = {}) => service("POST", `${at}/${id}/close`, { took: { choice: "notice", text: TEXT, ...more } });
  const read = async (id: string) => ((await service("GET", at)).json.comments as any[]).find((c) => c.id === id);
  return { h, owner, service, at, people, ask, due, take, read, now: () => h.app.svc.task(t.id) };
}
const withApp = (f: (s: Awaited<ReturnType<typeof seed>>) => Promise<void>) => async () => {
  const s = await seed();
  try {
    await f(s);
  } finally {
    await s.h.close();
  }
};

test("the server keeps the moment, and nothing is taken before it", withApp(async (s) => {
  assert.equal((await s.service("GET", "/api/service/features")).json.questionTakes, true);
  const before = Date.now();
  const q = (await s.ask()).json.comment;
  assert.equal(q.takes.choice, "notice");
  assert.ok(q.takes.at >= before + 180_000 && q.takes.at <= Date.now() + 180_000);
  const early = await s.take(q.id);
  assert.deepEqual([early.status, early.json.early, early.json.at], [409, true, q.takes.at]);
  assert.equal(s.now().status, "needs_you");
}));

test("taken when its time is up: the agent's words stay, and the task goes on", withApp(async (s) => {
  const { id } = (await s.ask()).json.comment;
  s.due(id);
  const r = await s.take(id);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual([r.json.comment.closed.choice, r.json.comment.closed.text, r.json.comment.answer], ["notice", TEXT, null]);
  assert.equal(s.now().status, "working");
  assert.equal((await s.take(id)).status, 200, "asked twice after a restart");
}));

test("once somebody has begun to answer, nothing is taken by itself", withApp(async (s) => {
  const { id } = (await s.ask()).json.comment;
  const events: any[] = [];
  s.h.app.svc.bus.onEvent((e: any) => events.push(e));
  const b = await s.owner.post(`${s.people}/${id}/begin`, {});
  assert.equal(b.status, 200, JSON.stringify(b.json));
  assert.deepEqual([typeof b.json.comment.takes.begun.at, b.json.comment.takes.at], ["number", undefined]);
  assert.deepEqual(events.map((e) => e.type), ["task_comment", "task"], "every open page and the service hear of it");
  await s.owner.post(`${s.people}/${id}/begin`, {});
  assert.equal(events.length, 2, "a second click says nothing new");
  const r = await s.take(id);
  assert.deepEqual([r.status, r.json.begun], [409, true]);
  assert.equal(s.now().openQuestion.id, id, "it still waits");
  assert.equal((await s.owner.post(`${s.people}/${id}/answer`, { choice: "links" })).status, 201);
  assert.deepEqual([(await s.take(id)).json.answered, (await s.read(id)).answer.choice], [true, "links"]);
  // work that ends takes its question along, begun or not
  const other = (await s.ask()).json.comment.id;
  await s.owner.post(`${s.people}/${other}/begin`, {});
  assert.equal((await s.service("POST", `${s.at}/${other}/close`, {})).status, 200);
}));

test("nobody goes on for five minutes: it counts again, says so, and the next click stops it", withApp(async (s) => {
  assert.equal((await s.service("GET", "/api/service/features")).json.takesAgain, true);
  const { id } = (await s.ask()).json.comment;
  const begin = (body: object = {}) => s.owner.post(`${s.people}/${id}/begin`, body);
  const b = (await begin()).json.comment;
  const last = Date.now();
  assert.deepEqual(b.takes, { choice: "notice", begun: { at: b.takes.begun.at } }, "the server's own fields stay with it");
  assert.equal(countAgain(s.h.app, last + AGAIN_AFTER_MS - 60_000), 0, "not yet");
  const events: any[] = [];
  s.h.app.svc.bus.onEvent((e: any) => events.push(e.type));
  const at = last + AGAIN_AFTER_MS + 1_000;
  assert.equal(countAgain(s.h.app, at), 1);
  assert.deepEqual((await s.read(id)).takes, { choice: "notice", at: at + 180_000, again: true });
  assert.deepEqual(events, ["task_comment", "task"]);
  assert.equal(countAgain(s.h.app, at), 0, "once");
  assert.equal((await s.take(id)).json.early, true, "and not before its minute is over");
  await begin();
  assert.equal((await s.take(id)).json.begun, true);
  assert.equal(countAgain(s.h.app, Date.now() + AGAIN_AFTER_MS), 1);
  s.due(id);
  assert.equal((await s.take(id)).status, 200);
  await s.owner.post(`${s.people}/${id}/change`, {});
  await begin();
  assert.equal(countAgain(s.h.app, Date.now() + 2 * AGAIN_AFTER_MS), 0, "one opened again counts no more");
}));

test("what was picked and not sent: a whole answer in choices, from one person, and not where the service says strict", withApp(async (s) => {
  const later = () => countAgain(s.h.app, Date.now() + AGAIN_AFTER_MS);
  const chosen = async (more: object, ...picks: unknown[]) => {
    const { id } = (await s.ask(more)).json.comment;
    for (const picked of picks) assert.equal((await s.owner.post(`${s.people}/${id}/begin`, { picked })).status, 200);
    later();
    const q = await s.read(id);
    await s.service("POST", `${s.at}/${id}/close`, {});
    return [q.takes.chosen, id, q.takes.picked];
  };
  const many = { choices: CHOICES.slice(0, 2), pick: { many: true }, takes: { choices: ["notice"], inMs: 60_000 } };
  assert.deepEqual((await chosen(many, { choices: ["links", "notice"] }))[0], { choices: ["notice", "links"] });
  assert.equal((await chosen(many, { choices: ["links"] }))[2], undefined, "who picked it stays with the server");
  assert.deepEqual((await chosen({ ...many, pick: {}, takes: { choice: "notice", inMs: 60_000 } }, { choices: ["links"] }))[0], { choice: "links" });
  for (const bad of [{ choices: [] }, { choices: ["none"] }, { choices: "links" }, "links", undefined]) assert.equal((await chosen(many, { choices: ["links"] }, bad))[0], undefined, JSON.stringify(bad));
  assert.equal((await chosen({ ...many, takes: { ...many.takes, strict: true } }, { choices: ["links"] }))[0], undefined);
  assert.equal((await chosen({}, { choices: ["links"] }))[0], undefined, "a button answers at once: nothing is left unsent");
  const groups = [{ id: "parts", label: "Parts", many: true, choices: [{ value: "map", label: "Map", recommended: true }] }, { id: "place", label: "Place", own: true, choices: [{ value: "top", label: "Top" }, { value: "side", label: "Side" }] }];
  const several = { choices: [{ value: "start", label: "Start" }], groups, takes: { inMs: 60_000 } };
  const both = { groups: { parts: { values: [] }, place: { values: ["side"] } } };
  assert.deepEqual((await chosen(several, both))[0], both);
  assert.equal((await chosen(several, { groups: { place: { values: [] } } }))[0], undefined, "one is still open");
  assert.equal((await chosen(several, { groups: { place: { values: [], text: "At the bot" } } }))[0], undefined, "never half a text");
  // two people: the same counts, different things don't
  const twice = async (a: string[], b: string[]) => {
    const { id } = (await s.ask(many)).json.comment;
    await s.owner.post(`${s.people}/${id}/begin`, { picked: { choices: a } });
    s.h.app.db.prepare("UPDATE task_comments SET takes = json_set(takes, '$.picked.u_other', json(?)) WHERE id = ?").run(JSON.stringify({ choices: b }), id);
    later();
    const q = await s.read(id);
    await s.service("POST", `${s.at}/${id}/close`, {});
    return q.takes.chosen;
  };
  assert.deepEqual([await twice(["links"], ["links"]), await twice(["links"], ["notice"])], [{ choices: ["links"] }, undefined]);
}));

test("the agent takes several questions' answers at once, in choices alone", withApp(async (s) => {
  const groups = [{ id: "place", label: "Place", own: true, choices: [{ value: "top", label: "Top" }, { value: "side", label: "Side" }] }];
  const ask = async () => (await s.ask({ choices: [{ value: "start", label: "Start" }], groups, takes: { inMs: 60_000 } })).json.comment.id;
  const id = await ask();
  s.due(id);
  const take = (more: object) => s.service("POST", `${s.at}/${id}/close`, { took: { text: TEXT, ...more } });
  assert.equal((await take({ groups: { place: { values: [], text: "Below" } } })).status, 400);
  assert.equal((await take({ groups: { place: { values: [] } } })).status, 400);
  const r = await take({ groups: { place: { values: ["side"] } } });
  assert.deepEqual([r.status, r.json.comment.closed.groups], [200, { place: { values: ["side"] } }]);
}));

test("Change asks again on the same question, while the agent works on", withApp(async (s) => {
  const { id } = (await s.ask()).json.comment;
  s.due(id);
  await s.take(id);
  assert.equal((await s.owner.post(`${s.people}/${id}/answer`, { choice: "links" })).status, 409, "not before Change");
  const c = await s.owner.post(`${s.people}/${id}/change`, {});
  assert.equal(c.status, 200, JSON.stringify(c.json));
  assert.deepEqual([c.json.comment.closed, c.json.comment.takes.reopened], [undefined, true]);
  assert.deepEqual([s.now().status, s.now().openQuestions, s.now().openQuestion], ["working", 0, null]);
  assert.equal((await s.take(id)).status, 409, "and nothing is taken a second time");
  assert.equal((await s.owner.post(`${s.people}/${id}/answer`, { choice: "links" })).status, 201);
  assert.equal((await s.read(id)).answer.choice, "links");
  assert.equal(s.now().status, "working");
}));

test("what can't be changed any more isn't opened again", withApp(async (s) => {
  const { id } = (await s.ask()).json.comment;
  s.due(id);
  await s.take(id, { final: true });
  assert.equal((await s.owner.post(`${s.people}/${id}/change`, {})).status, 409);
  // closed without a word of what was taken, as before
  const plain = (await s.ask({ takes: undefined })).json.comment.id;
  await s.service("POST", `${s.at}/${plain}/close`, { choice: "notice" });
  assert.equal((await s.owner.post(`${s.people}/${plain}/change`, {})).status, 409);
}));

test("a limit that can't be is refused", withApp(async (s) => {
  const pick = { choices: CHOICES.slice(0, 2), pick: { many: true } };
  for (const [more, ok] of [
    [{ takes: { choice: "words", inMs: 60_000 } }, false],
    [{ takes: { choice: "nothing", inMs: 60_000 } }, false],
    [{ takes: { choice: "notice", inMs: 10 } }, false],
    [{ takes: { choice: "notice" } }, false],
    [{ takes: { choices: ["notice", "links"], inMs: 60_000 } }, false],
    [{ choices: [{ value: "approve", label: "Approve" }, { value: "no", label: "Not yet" }], takes: { choice: "no", inMs: 60_000 } }, false],
    [{ ...pick, takes: { choices: ["notice", "notice"], inMs: 60_000 } }, false],
    [{ ...pick, takes: { choices: ["notice", "links"], inMs: 60_000 } }, true],
    [{ takes: { inMs: 60_000 } }, true],
  ] as [object, boolean][]) assert.equal((await s.ask(more)).status, ok ? 201 : 400, JSON.stringify(more));
}));

// an agent may give its approval other words; the value "approve" is what makes it one
for (const label of ["Accept layout", "Accept design"])
  test(`an approval that reads "${label}" waits for a person: no time, no taking, no message, no closing`, withApp(async (s) => {
    const card = { title: "Is it right?", body: "Is it right?", choices: [{ value: "approve", label }, { value: "change", label: "Ask for a change" }], takes: undefined };
    const text = "I'm taking it.";
    for (const choice of ["approve", "change"]) {
      for (const [more, why] of [
        [{ takes: { choice, inMs: 60_000 } }, /takes no time limit/],
        [{ takes: { choice, inMs: 0 } }, /takes no time limit/],
        [{ takes: { inMs: 60_000 } }, /takes no time limit/],
        [{ took: { choice, text } }, /can't be taken/],
        [{ took: { choice, text, final: true } }, /can't be taken/],
        [{ optional: true, asMessage: true }, /can't be a message/],
      ] as [object, RegExp][]) {
        const r = await s.ask({ ...card, ...more });
        assert.deepEqual([r.status, why.test(r.json.error)], [400, true], JSON.stringify([more, r.json]));
      }
    }
    assert.equal(((await s.service("GET", s.at)).json.comments as any[]).length, 0, "none of them was asked");

    const made = await s.ask({ ...card, pick: {} });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    const { id } = made.json.comment;
    const refused = async (when: string) => {
      for (const body of [{}, { choice: "change" }, { choice: "approve" }, { choice: "change", leftOpen: true }, { took: { choice: "change", text } }, { took: { choice: "approve", text } }]) {
        const r = await s.service("POST", `${s.at}/${id}/close`, body);
        assert.deepEqual([r.status, /can't be closed/.test(r.json.error)], [403, true], `${when}: ${JSON.stringify([body, r.json])}`);
      }
      const q = await s.read(id);
      assert.deepEqual([q.closed, q.answer, s.now().openQuestion.id, s.now().status], [undefined, null, id, "needs_you"], when);
    };
    await refused("nobody has touched it");
    // a person picks and goes away: no countdown begins, and the pick is nobody's answer
    assert.equal((await s.owner.post(`${s.people}/${id}/begin`, { picked: { choices: ["approve"] } })).status, 200);
    assert.equal(countAgain(s.h.app, Date.now() + 2 * AGAIN_AFTER_MS), 0);
    assert.equal((await s.read(id)).takes, undefined);
    await refused("half picked");
    // even one stored with a time, as no route allows: it counts again with the pick, its time comes, and it stays shut
    s.h.app.db.prepare("UPDATE task_comments SET takes = ? WHERE id = ?").run(JSON.stringify({ choice: "approve", inMs: 60_000, at: 1 }), id);
    assert.equal((await s.owner.post(`${s.people}/${id}/begin`, { picked: { choices: ["approve"] } })).status, 200);
    assert.equal(countAgain(s.h.app, Date.now() + AGAIN_AFTER_MS), 1);
    s.due(id);
    await refused("its time is up");
    assert.equal((await s.owner.post(`${s.people}/${id}/answer`, { choices: ["approve"] })).status, 201, "a person still says yes");
  }));

test("the line names what will be taken, and when", () => {
  const q: any = { author: { name: "Designer" }, choices: CHOICES, takes: { choice: "notice", at: 200_000 }, answer: null };
  assert.equal(takingLine(q, 95_000), 'Designer takes "Copyright notice" in 1m 45s');
  assert.equal(takingLine(q, 199_500), 'Designer takes "Copyright notice" in 1s');
  assert.equal(takingLine(q, 200_000), 'Designer takes "Copyright notice" now');
  assert.equal(takingLine({ ...q, takes: { choices: ["notice", "links"], at: 60_000 } }, 0), 'Designer takes "Copyright notice" and "Links to the main pages" in 1m 0s');
  assert.equal(takingLine({ ...q, takes: { at: 50_000 } }, 0), "Designer takes the recommended answers in 50s");
  const again = { ...q, takes: { choice: "notice", at: 60_000, again: true } };
  assert.deepEqual([againLine(q), againLine(again)], ["", "Nobody has gone on here for 5 minutes, so the time runs again."]);
  const picked = (chosen: object) => takingLine({ ...again, takes: { ...again.takes, chosen } }, 5_000);
  assert.equal(picked({ choice: "links" }), 'Designer takes what was picked here, "Links to the main pages", in 55s');
  assert.equal(picked({ groups: {} }), "Designer takes what was picked here in 55s");
  assert.deepEqual([watched(q), watched({ ...q, takes: { begun: { at: 1 } } }), watched({ ...q, takes: { begun: { at: 1 }, reopened: true } })], [true, true, false]);
  for (const no of [{ takes: { begun: { at: 1 } } }, { closed: { at: 1 } }, { answer: {} }, { takes: undefined }]) assert.equal(counts({ ...q, ...no }), false);
});

test("what was taken reads as the agent said it, never as nobody's answer", () => {
  const q: any = { title: "What goes in the footer?", body: "", choices: CHOICES, answer: null, closed: { at: 1, choice: "notice", text: TEXT } };
  assert.deepEqual([tookText(q), closedLine(q), closedLead(q)], [TEXT, TEXT, "What goes in the footer? I'm taking the copyright notice in the footer"]);
  assert.deepEqual([canChange(q), canChange({ ...q, closed: { ...q.closed, final: true } }), canChange({ ...q, closed: { at: 1, choice: "notice" } })], [true, false, false]);
});
