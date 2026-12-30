// SPDX-License-Identifier: AGPL-3.0-only
// A question's button for some work roles only (server/src/choiceroles.ts): people without one never get
// it, by the route or the socket, and their press is refused; the service gets the button with its roles;
// fails closed when the roles are gone. Generic names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { startApp, setupOwner, mockAgent, Client, waitFor, type Harness } from "./helpers.ts";
import { serviceCommand } from "../server/src/serviceaccounts.ts";
import { NO_ROLE_TEXT, parseWorkRoles, setRolesOfPerson, useWorkRoles } from "../server/src/workroles.ts";
import { chatQuestionView } from "../web/src/chatquestion.ts";
import { openQuestion } from "../web/src/needsyou.ts";
import { answerField, buttonChoices } from "../web/src/answerfield.ts";
import { mayAnswer } from "../web/src/workroles.ts";
import type { TaskComment } from "../web/src/api.ts";

const PASSWORD = "example-password-1";
const ROLES = parseWorkRoles({ roles: ["Reviewer", "Approver", "Everything"], unlisted: ["Everything"] });
const FINAL = ["Approver", "Everything"];
const APPROVE = { value: "approve", label: "Approve", workRoles: FINAL };
const CHANGE = { value: "change", label: "Ask for a change", note: true };

async function seed(h: Harness) {
  const owner = await setupOwner(h);
  const db = h.app.db;
  useWorkRoles(db, ROLES);
  const person = async (email: string, roles: string[]) => {
    const r = await owner.post("/api/users", { email, name: email.split("@")[0], password: PASSWORD, role: "member" });
    const c = new Client(h.url);
    assert.equal((await c.post("/api/login", { email, password: PASSWORD })).status, 200);
    setRolesOfPerson(db, r.json.user.id, roles);
    return { c, id: r.json.user.id as string };
  };
  const reviewer = await person("person-a@example.com", ["Reviewer"]);
  const approver = await person("person-b@example.com", ["Approver"]);
  const everything = await person("person-c@example.com", ["Everything"]);
  const none = await person("person-d@example.com", []);
  const designer = await mockAgent(owner, "designer");
  serviceCommand(db, "service-create", ["example-service"]);
  serviceCommand(db, "service-drive", ["example-service", "designer"]);
  const token = serviceCommand(db, "service-token", ["example-service"]).stdout ?? "";
  const service = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(h.url + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  const chat = (await reviewer.c.post("/api/chats", { name: "acme launch", users: [approver.id, everything.id, none.id], agents: [designer.id] })).json.chat;
  const task = h.app.svc.createTask({ chatId: chat.id, title: "Draft the landing page", assigneeType: "agent", assigneeId: designer.id, createdBy: reviewer.id });
  const path = `/api/tasks/${task.id}/comments`;
  const ask = (body: Record<string, unknown> = {}) => service("POST", `/api/service${path.slice(4)}`, { body: "Is the page finished?", choices: [APPROVE, CHANGE], ...body });
  const answer = (who: { c: Client }, id: string, body: unknown) => who.c.post(`${path}/${id}/answer`, body);
  const seen = async (who: { c: Client }, id: string): Promise<TaskComment> => (await who.c.get(path)).json.comments.find((c: any) => c.id === id);
  return { reviewer, approver, everything, none, designer, token, service, task, path, ask, answer, seen };
}
const values = (q: { choices?: { value: string }[] | null }) => q.choices?.map((c) => c.value);

test("people get only the buttons for their roles, and the service gets each with its roles", async () => {
  const h = await startApp();
  const sockets: WebSocket[] = [];
  try {
    const s = await seed(h);
    assert.equal((await s.service("GET", "/api/service/features")).json.choiceRoles, true);
    const listen = async (path: string, headers: Record<string, string>) => {
      const ws = new WebSocket(h.url.replace("http", "ws") + path, { headers });
      sockets.push(ws);
      const events: any[] = [];
      ws.on("message", (d) => events.push(JSON.parse(String(d))));
      await new Promise((r, j) => (ws.on("open", r), ws.on("error", j)));
      return events;
    };
    const live = {
      reviewer: await listen("/ws", { origin: h.url, cookie: s.reviewer.c.cookie }),
      approver: await listen("/ws", { origin: h.url, cookie: s.approver.c.cookie }),
      service: await listen("/ws/service", { authorization: `Bearer ${s.token}` }),
    };
    const r = await s.ask();
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const q = r.json.comment;
    assert.deepEqual(q.choices[0].workRoles, FINAL, "the reply says that the roles were kept");
    const read = (await s.service("GET", `/api/service${s.path.slice(4)}`)).json.comments[0];
    assert.deepEqual(read.choices[0].workRoles, FINAL);

    assert.deepEqual(values(await s.seen(s.approver, q.id)), ["approve", "change"]);
    assert.deepEqual(values(await s.seen(s.everything, q.id)), ["approve", "change"]);
    for (const who of [s.reviewer, s.none]) {
      const text = JSON.stringify((await who.c.get(s.path)).json);
      assert.equal(text.includes('"approve"') || text.includes("Approver"), false, "nothing of the button is sent");
    }
    assert.equal(JSON.stringify((await s.approver.c.get(s.path)).json).includes("workRoles"), false, "a person's copy carries no roles of a button");

    const event = (events: any[]) => waitFor(() => events.find((e) => e.type === "task_comment" && e.comment?.id === q.id), "the question's event");
    assert.deepEqual(values((await event(live.reviewer)).comment), ["change"]);
    assert.deepEqual(values((await event(live.approver)).comment), ["approve", "change"]);
    assert.deepEqual((await event(live.service)).comment.choices[0].workRoles, FINAL);
    assert.equal(JSON.stringify(live.reviewer).includes('"approve"'), false, "no event of any kind names it");

    // the change still takes its words on the page of a person without the button
    const mine = await s.seen(s.reviewer, q.id);
    assert.deepEqual(values({ choices: buttonChoices(mine) }), ["change"]);
    assert.equal(answerField(mine, "change")?.value, "change");
    assert.equal(h.app.svc.task(s.task.id).openApprovals, 0, "not everyone is asked for an approval");

    // after the answer everyone sees what was taken, live too
    assert.equal((await s.answer(s.approver, q.id, { choice: "approve" })).status, 201);
    assert.deepEqual(values(await s.seen(s.reviewer, q.id)), ["approve", "change"]);
    h.app.svc.updateTask(s.task.id, { status: "done" });
    assert.equal(h.app.svc.task(s.task.id).finished!.how, "approved");
  } finally {
    for (const w of sockets) w.terminate();
    await h.close();
  }
});

test("a press by a person without the role is refused, by the roles they hold then, and the question stays open", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const q = (await s.ask({ ownAnswer: true })).json.comment;
    for (const body of [{ choice: "approve" }, { choice: "approve", note: "x" }, { choice: "approve", text: "x" }]) {
      const no = await s.answer(s.reviewer, q.id, body);
      assert.equal(no.status, 403);
      assert.equal(no.json.error, '"Approve" is for an Approver. An admin can give you a role on the People page.');
    }
    assert.equal((await s.answer(s.none, q.id, { choice: "approve" })).json.error, NO_ROLE_TEXT);
    const wrong = await s.answer(s.reviewer, q.id, { choice: "nothing" });
    assert.equal(wrong.json.error, "choice must be one of: change", "a refusal names only the buttons they have");
    assert.equal((await s.seen(s.approver, q.id)).answer, null);

    // the role is taken away after the page was loaded, or given
    setRolesOfPerson(h.app.db, s.approver.id, ["Reviewer"]);
    assert.equal((await s.answer(s.approver, q.id, { choice: "approve" })).status, 403);
    assert.deepEqual(values(await s.seen(s.approver, q.id)), ["change"]);
    setRolesOfPerson(h.app.db, s.reviewer.id, ["Reviewer", "Approver"]);
    assert.equal((await s.answer(s.reviewer, q.id, { choice: "approve" })).status, 201);

    // own words are an answer of their own, never the button
    const again = (await s.ask({ ownAnswer: true })).json.comment;
    assert.equal((await s.answer(s.approver, again.id, { text: "Approve" })).status, 201);
    assert.equal((await s.seen(s.approver, again.id)).answer!.choice, "own");
  } finally {
    await h.close();
  }
});

test("roles gone from the server, or switched off: nobody has the button", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const q = (await s.ask()).json.comment;
    useWorkRoles(h.app.db, parseWorkRoles({ roles: ["Reviewer"] }));
    setRolesOfPerson(h.app.db, s.approver.id, ["Reviewer"]);
    const no = await s.answer(s.approver, q.id, { choice: "approve" });
    assert.equal(no.status, 403);
    assert.equal(no.json.error, '"Approve" is for Approver or Everything, roles no longer on this server, so no one can answer it.');
    assert.deepEqual(values(await s.seen(s.approver, q.id)), ["change"]);
    useWorkRoles(h.app.db, null);
    assert.equal((await s.answer(s.approver, q.id, { choice: "approve" })).status, 403);
    assert.deepEqual(values(await s.seen(s.approver, q.id)), ["change"]);
    assert.equal((await s.ask()).status, 400, "asked while they're off");
  } finally {
    await h.close();
  }
});

test("asking: known roles only, within the question's own, on buttons only; the agent can't take one itself", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const go = { value: "go", label: "Go on" };
    const bad: [string, Record<string, unknown>, RegExp][] = [
      ["unknown", { choices: [{ ...go, workRoles: ["Nobody"] }, CHANGE] }, /"Nobody" isn't a role/],
      ["empty", { choices: [{ ...go, workRoles: [] }, CHANGE] }, /choice 1's workRoles is empty/],
      ["not a list", { choices: [{ ...go, workRoles: "Approver" }, CHANGE] }, /list of role names/],
      ["outside the question's", { workRoles: ["Reviewer"] }, /choice 1 is for Approver or Everything, who may not answer this question/],
      ["in a dropdown", { choices: [{ ...go, workRoles: FINAL }, { value: "b", label: "B" }], pick: { label: "Take", none: "b" } }, /./],
      ["in a menu", { choices: [{ ...go, menu: "Header", workRoles: FINAL }, { value: "b", label: "B", menu: "Header" }] }, /dropdown or a menu/],
    ];
    for (const [why, body, says] of bad) {
      const r = await s.ask(body);
      assert.equal(r.status, 400, `${why}: ${JSON.stringify(r.json)}`);
      assert.match(r.json.error, says, why);
    }
    assert.equal((await s.ask({ workRoles: ["Reviewer", ...FINAL] })).status, 201, "among the question's own");

    const q = (await s.ask({ choices: [{ ...go, workRoles: FINAL }, { value: "b", label: "B" }] })).json.comment;
    const close = (choice?: string) => s.service("POST", `/api/service${s.path.slice(4)}/${q.id}/close`, choice ? { choice } : {});
    assert.equal((await close("go")).status, 400);
    assert.equal((await close("b")).status, 200);
  } finally {
    await h.close();
  }
});

test("a question with no button for a person still shows, and says whom it's for; one without roles is as before", async () => {
  const h = await startApp();
  try {
    const s = await seed(h);
    const q = (await s.ask({ choices: [APPROVE, { value: "later", label: "Not yet", workRoles: ["Approver"] }] })).json.comment;
    const mine = await s.seen(s.reviewer, q.id);
    assert.deepEqual(mine.choices, []);
    assert.deepEqual(mine.workRoles, ["Approver"], "the roles people see, not the unlisted one");
    assert.equal(mayAnswer(mine, ["Reviewer"]), false);
    assert.equal(openQuestion([mine])?.id, q.id);
    assert.equal(chatQuestionView({ taskId: s.task.id, commentId: q.id, title: "x" }, [mine], "needs_you").kind, "question");
    assert.deepEqual(h.app.svc.task(s.task.id).openQuestion!.roles, ["Approver"]);
    assert.equal((await s.answer(s.approver, q.id, { choice: "later" })).status, 201);

    const plain = (await s.ask({ choices: [{ value: "approve", label: "Approve" }, CHANGE] })).json.comment;
    const both = await s.seen(s.reviewer, plain.id);
    assert.deepEqual(both.choices, [{ value: "approve", label: "Approve" }, CHANGE]);
    assert.equal(both.workRoles, undefined);
    assert.equal(h.app.svc.task(s.task.id).openApprovals, 1);
    assert.equal((await s.answer(s.reviewer, plain.id, { choice: "approve" })).status, 201);
  } finally {
    await h.close();
  }
});
