// SPDX-License-Identifier: AGPL-3.0-only
// The training choice (server/src/trainingchoice.ts, web/src/trainingchoice.ts): with
// CIRCLECHAT_TRAINING_CHOICE=on, a service's question may carry `training: { label }`, the web app shows
// a checkbox with that label, checked by default, and the person's answer stores `trains`. Off, or with
// no `training` on the question, nothing shows and nothing is stored. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent, Client, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { MAX_TRAINING_LABEL, trainingChoice } from "../server/src/trainingchoice.ts";
import { trainingView, withTrains } from "../web/src/trainingchoice.ts";

const LABEL = "This feedback trains the reviewer.";
const CHOICES = [
  { value: "approve", label: "Approve" },
  { value: "change", label: "Ask for a change" },
];

const svcCall = (h: Harness, t: string) => async (method: string, path: string, body?: unknown) => {
  const r = await fetch(h.url + path, {
    method,
    headers: { authorization: `Bearer ${t}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json()) as any };
};

async function withSetting<T>(value: string | undefined, f: () => Promise<T>): Promise<T> {
  const before = process.env.CIRCLECHAT_TRAINING_CHOICE;
  if (value === undefined) delete process.env.CIRCLECHAT_TRAINING_CHOICE;
  else process.env.CIRCLECHAT_TRAINING_CHOICE = value;
  try {
    return await f();
  } finally {
    if (before === undefined) delete process.env.CIRCLECHAT_TRAINING_CHOICE;
    else process.env.CIRCLECHAT_TRAINING_CHOICE = before;
  }
}

async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const ownerId = (await owner.get("/api/me")).json.user.id;
  assert.equal((await owner.post("/api/users", { email: "person-a@example.com", name: "Person A", password: "example-password-1", role: "member" })).status, 200);
  const a = new Client(h.url);
  assert.equal((await a.post("/api/login", { email: "person-a@example.com", password: "example-password-1" })).status, 200);
  const reviewer = await mockAgent(owner, "reviewer");
  const db = h.app.db;
  serviceCommand(db, "service-create", ["example-service"]);
  serviceCommand(db, "service-drive", ["example-service", "reviewer"]);
  const service = svcCall(h, serviceCommand(db, "service-token", ["example-service"]).stdout ?? "");
  const chat = (await owner.post("/api/chats", { name: "acme review", users: [(await a.get("/api/me")).json.user.id], agents: [reviewer.id] })).json.chat;
  const task = h.app.svc.createTask({ chatId: chat.id, title: "Review example-app's page", assigneeType: "agent", assigneeId: reviewer.id, createdBy: ownerId });
  h.app.svc.updateTask(task.id, { status: "needs_you" });
  const ask = (body: Record<string, unknown>) => service("POST", `/api/service/tasks/${task.id}/comments`, { body: "Is the page ready?", choices: CHOICES, ...body });
  const answer = (qid: string, body: unknown) => a.post(`/api/tasks/${task.id}/comments/${qid}/answer`, body);
  const read = async (qid: string) => (await service("GET", `/api/service/tasks/${task.id}/comments`)).json.comments.find((x: any) => x.id === qid);
  const stored = (cid: string) => db.prepare("SELECT training, trains FROM task_comments WHERE id = ?").get(cid) as any;
  return { a, service, task, ask, answer, read, stored };
}

test("the setting: off unless it says on; a typo stops the server", () => {
  assert.equal(trainingChoice({}), false);
  assert.equal(trainingChoice({ CIRCLECHAT_TRAINING_CHOICE: "" }), false);
  assert.equal(trainingChoice({ CIRCLECHAT_TRAINING_CHOICE: "off" }), false);
  assert.equal(trainingChoice({ CIRCLECHAT_TRAINING_CHOICE: " ON " }), true);
  for (const v of ["yes", "true", "1", "of"]) assert.throws(() => trainingChoice({ CIRCLECHAT_TRAINING_CHOICE: v }), /isn't supported/, v);
});

test("off: the feature says so, a question's training is ignored, and an answer's trains is refused", () =>
  withSetting(undefined, async () => {
    const h = await startApp();
    try {
      const s = await seed(h);
      assert.equal((await s.service("GET", "/api/service/features")).json.trainingChoice, false);
      const r = await s.ask({ training: { label: LABEL } });
      assert.equal(r.status, 201, JSON.stringify(r.json));
      assert.equal(r.json.comment.training, undefined, "nothing shown");
      assert.equal(s.stored(r.json.comment.id).training, null, "nothing stored");
      // even a bad label is ignored, as a server without the choice would
      assert.equal((await s.ask({ training: "yes" })).status, 201);
      const refused = await s.answer(r.json.comment.id, { choice: "approve", trains: true });
      assert.equal(refused.status, 400);
      assert.match(refused.json.error, /doesn't ask whether the answer trains/);
      const ok = await s.answer(r.json.comment.id, { choice: "approve" });
      assert.equal(ok.status, 201);
      assert.equal("trains" in (await s.read(r.json.comment.id)).answer, false, "no trains on the answer");
    } finally {
      await h.close();
    }
  }));

test("on: the question carries its label, the answer stores the box, and the service reads it back", () =>
  withSetting("on", async () => {
    const h = await startApp();
    try {
      const s = await seed(h);
      assert.equal((await s.service("GET", "/api/service/features")).json.trainingChoice, true);

      // the label: kept trimmed, shown to people and services
      const q = (await s.ask({ training: { label: `  ${LABEL} ` } })).json.comment;
      assert.deepEqual(q.training, { label: LABEL });
      assert.equal(s.stored(q.id).training, LABEL);
      const people = (await s.a.get(`/api/tasks/${s.task.id}/comments`)).json.comments.find((x: any) => x.id === q.id);
      assert.deepEqual(people.training, { label: LABEL });

      // unchecked: stored as false, beside the choice
      assert.equal((await s.answer(q.id, { choice: "change", trains: "no" })).status, 400, "only true or false");
      const a = await s.answer(q.id, { choice: "change", trains: false });
      assert.equal(a.status, 201, JSON.stringify(a.json));
      assert.equal(s.stored(a.json.comment.id).trains, "0");
      const back = await s.read(q.id);
      assert.equal(back.answer.choice, "change");
      assert.equal(back.answer.trains, false);

      // checked: true
      const q2 = (await s.ask({ training: { label: LABEL } })).json.comment;
      assert.equal((await s.answer(q2.id, { choice: "approve", trains: true })).status, 201);
      assert.equal((await s.read(q2.id)).answer.trains, true);

      // left out: nothing stored, no trains on the answer
      const q3 = (await s.ask({ training: { label: LABEL } })).json.comment;
      assert.equal((await s.answer(q3.id, { choice: "approve" })).status, 201);
      assert.equal("trains" in (await s.read(q3.id)).answer, false);

      // a question without training: nothing shown, and trains refused
      const q4 = (await s.ask({})).json.comment;
      assert.equal(q4.training, undefined);
      assert.equal((await s.answer(q4.id, { choice: "approve", trains: true })).status, 400);
      assert.equal((await s.answer(q4.id, { choice: "approve" })).status, 201);
    } finally {
      await h.close();
    }
  }));

test("on: a training label's checks", () =>
  withSetting("on", async () => {
    const h = await startApp();
    try {
      const s = await seed(h);
      const bad: [string, Record<string, unknown>, RegExp][] = [
        ["text, not an object", { training: LABEL }, /must be \{ label \}/],
        ["a list", { training: [LABEL] }, /must be \{ label \}/],
        ["another field", { training: { label: LABEL, checked: false } }, /label only/],
        ["no label", { training: {} }, /must be text/],
        ["empty", { training: { label: "  " } }, /one line, not empty/],
        ["two lines", { training: { label: "This feedback\ntrains the reviewer." } }, /one line/],
        ["too long", { training: { label: "x".repeat(MAX_TRAINING_LABEL + 1) } }, /over 120/],
      ];
      for (const [why, body, error] of bad) {
        const r = await s.ask(body);
        assert.equal(r.status, 400, why);
        assert.match(r.json.error, error, why);
      }
      assert.equal((await s.ask({ training: { label: "x".repeat(MAX_TRAINING_LABEL) } })).status, 201, "at the limit");
      // not on an ordinary comment
      const plain = await s.service("POST", `/api/service/tasks/${s.task.id}/comments`, { body: "A note.", training: { label: LABEL } });
      assert.equal(plain.status, 400);
      assert.match(plain.json.error, /for a question, with choices/);
    } finally {
      await h.close();
    }
  }));

test("the web app: the checkbox shows while the person may answer, checked by default, and goes with the answer", () => {
  const asked = { training: { label: LABEL }, answer: null };
  assert.deepEqual(trainingView(asked, true, true), { label: LABEL, checked: true, answered: false });
  assert.deepEqual(trainingView(asked, true, false), { label: LABEL, checked: false, answered: false });
  assert.equal(trainingView(asked, false, true), null, "a person who may not answer sees no box");
  assert.equal(trainingView({ answer: null }, true, true), null, "no training: no box");
  const by = { type: "user" as const, id: "u_a", name: "Person A" };
  assert.deepEqual(trainingView({ ...asked, answer: { by, choice: "approve", at: 1, trains: false } }, false, true), { label: LABEL, checked: false, answered: true });
  assert.equal(trainingView({ ...asked, answer: { by, choice: "approve", at: 1 } }, false, true), null, "answered with no choice stored");

  assert.deepEqual(withTrains({ choice: "approve" }, asked, true), { choice: "approve", trains: true });
  assert.deepEqual(withTrains({ text: "Looks right." }, asked, false), { text: "Looks right.", trains: false });
  assert.deepEqual(withTrains({ choice: "approve" }, {}, true), { choice: "approve" }, "no training: the body as it was");
});
