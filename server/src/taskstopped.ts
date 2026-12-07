// SPDX-License-Identifier: AGPL-3.0-only
// A task an agent stopped on a failure: its card says "Stopped", one plain sentence says what went wrong,
// "Why it stopped" gives the full reason under it, and a "Try again" button asks the agent to pick up,
// so nobody types a command. It never waits in Needs you with an empty answer box.
//
// - Storage: one table of its own, never upstream's: task_stopped, one row per task, the latest stop.
//   Each new stop replaces the row.
// - PUT /api/service/tasks/:id/stopped, for a task of an agent the service drives (chatIds, as for the
//   service's comments): { summary, reason?, retry? }.
//   - summary: one plain sentence for people, 1 to MAX_SUMMARY characters, one line.
//   - reason: the full reason, under the sentence, at most MAX_REASON characters.
//   - retry: what the agent is asked when a person clicks "Try again", as the message the person would
//     write without the @mention, such as "map week-plan-20261206", at most MAX_RETRY characters, one
//     line. Without it, the card has no button.
//   The task moves to To do (it isn't running, and isn't waiting on anyone), its progress line is
//   cleared, and the row records that status. A done, cancelled or archived task is 409. Answers
//   { task }, and sends the task event.
// - The task JSON gains `stopped` (services.ts task()): null, or { summary, reason, retry, at, retried },
//   `retry` true when the card has a button, `retried` always null (kept for older readers). It is set
//   only while the stop stands: the task still at the status the stop set, and no one has clicked Try
//   again. Once someone has, or its agent moves it on, it's null, so the card drops "Stopped", its
//   sentence and "Why it stopped" at once.
// - And `retrying` (services.ts task()): null, or { by: { type: "user", id, name }, at, waiting } once a
//   person clicked Try again, until the task is done or cancelled or stops again. `waiting` is true
//   while the task is still at the status the stop set (To do): the card says "Waiting for <agent>".
//   Once the agent moves it on (In progress), `waiting` is false and the card only keeps the line
//   saying who asked. If the agent can't start, it stops the task again (PUT …/stopped), which clears
//   the click: the card is Stopped again, with the agent's new reason.
// - POST /api/tasks/:id/retry, for a person who sees the task's chat: posts the stop's `retry` in the
//   chat as that person, with the agent's @mention, the way a reopen does (taskrules.ts), and records
//   who and when. The first click counts: a second is 409, so the agent is asked once. Refused, with a
//   plain reason, when the task isn't stopped, has no retry, or its agent or chat can't take a message.
import type { Hono } from "hono";
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { now } from "./db.ts";
import { writeProgress } from "./taskprogress.ts";
import { DM_CLOSED, personMayWrite } from "./agentdms.ts";

export const MAX_SUMMARY = 200;
export const MAX_REASON = 2000;
export const MAX_RETRY = 200;
const STOPPED_AT = "todo";

export interface Stopped {
  summary: string;
  reason: string;
  retry: boolean;
  at: number;
  /** Always null: a stop someone asked to try again isn't a stop any more (Retrying). */
  retried: null;
}

/** A person clicked Try again: who, when, and whether the task still waits for its agent to start. */
export interface Retrying {
  by: { type: "user"; id: string; name: string };
  at: number;
  waiting: boolean;
}

class Refusal extends Error {
  status: 400 | 403 | 404 | 409;
  constructor(status: 400 | 403 | 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

const ready = new WeakSet<object>();
function table(db: DB): void {
  if (ready.has(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS task_stopped (
    task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    summary TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    retry TEXT NOT NULL DEFAULT '',
    at INTEGER NOT NULL,
    retried_by TEXT,
    retried_at INTEGER
  );`);
  ready.add(db);
}

const oneLine = (raw: unknown, what: string, max: number, required: boolean): string => {
  if (raw === undefined || raw === null) {
    if (required) throw new Refusal(400, `${what} is required`);
    return "";
  }
  if (typeof raw !== "string") throw new Refusal(400, `${what} must be text`);
  const t = raw.trim();
  if (required && !t) throw new Refusal(400, `${what} is empty`);
  if (/[\r\n]/.test(t)) throw new Refusal(400, `${what} is one line`);
  if (t.length > max) throw new Refusal(400, `${what} is ${t.length} characters, over ${max}`);
  return t;
};

/** Checks a stop from a service's request body. Throws a 400 Refusal. */
export function parseStop(b: any): { summary: string; reason: string; retry: string } {
  if (!b || typeof b !== "object" || Array.isArray(b)) throw new Refusal(400, "send { summary, reason?, retry? }");
  for (const k of Object.keys(b)) if (k !== "summary" && k !== "reason" && k !== "retry") throw new Refusal(400, `unknown field "${k}"`);
  const summary = oneLine(b.summary, "summary", MAX_SUMMARY, true);
  if (b.reason !== undefined && typeof b.reason !== "string") throw new Refusal(400, "reason must be text");
  const reason = typeof b.reason === "string" ? b.reason.trim() : "";
  if (reason.length > MAX_REASON) throw new Refusal(400, `reason is ${reason.length} characters, over ${MAX_REASON}`);
  const retry = oneLine(b.retry, "retry", MAX_RETRY, false);
  return { summary, reason, retry };
}

/** The stop that stands on a task, or null: none, its agent has moved it on since, or a person asked to try again. */
export function stoppedOf(db: DB, row: { id: string; status: string }): Stopped | null {
  table(db);
  const r = db.prepare("SELECT * FROM task_stopped WHERE task_id = ?").get(row.id) as any;
  if (!r || r.status !== row.status || r.retried_at) return null;
  return { summary: r.summary, reason: r.reason, retry: !!r.retry, at: r.at, retried: null };
}

/** A Try again that's under way, or null: none, or the task is done or cancelled since. */
export function retryingOf(db: DB, row: { id: string; status: string }): Retrying | null {
  table(db);
  if (row.status === "done" || row.status === "cancelled") return null;
  const r = db.prepare("SELECT s.*, u.name AS retried_name FROM task_stopped s LEFT JOIN users u ON u.id = s.retried_by WHERE s.task_id = ?").get(row.id) as any;
  if (!r?.retried_by || !r.retried_at) return null;
  return { by: { type: "user", id: r.retried_by, name: r.retried_name ?? "" }, at: r.retried_at, waiting: r.status === row.status };
}

/** Records a stop: the task to To do, its progress line cleared. The caller sends the task event. */
export function stopTask(app: App, taskId: string, stop: { summary: string; reason: string; retry: string }, at = now()): void {
  table(app.db);
  const t = app.svc.task(taskId);
  if (!t) throw new Refusal(404, "no such task");
  if (t.archivedAt) throw new Refusal(409, "This task is archived.");
  if (t.status === "done" || t.status === "cancelled") throw new Refusal(409, "This task is finished, so it can't stop.");
  writeProgress(app.db, taskId, "");
  if (t.status !== STOPPED_AT) app.svc.updateTask(taskId, { status: STOPPED_AT });
  app.db
    .prepare(
      "INSERT INTO task_stopped(task_id, status, summary, reason, retry, at, retried_by, retried_at) VALUES(?,?,?,?,?,?,NULL,NULL) " +
        "ON CONFLICT(task_id) DO UPDATE SET status = excluded.status, summary = excluded.summary, reason = excluded.reason, retry = excluded.retry, at = excluded.at, retried_by = NULL, retried_at = NULL",
    )
    .run(taskId, STOPPED_AT, stop.summary, stop.reason, stop.retry, at);
}

const answer = async (c: any, f: () => unknown | Promise<unknown>) => {
  try {
    return c.json(await f());
  } catch (e) {
    if (e instanceof Refusal) return c.json({ error: e.message }, e.status);
    throw e;
  }
};

const jsonBody = async (c: any): Promise<any> => {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
};

/** Sends a task as it now is, and refreshes its plan card. */
const announce = (app: App, taskId: string) => {
  const task = app.svc.task(taskId);
  app.svc.bus.emitEvent({ type: "task", chatId: task.chatId, task });
  if (task.planId) app.svc.refreshPlanCard(task.planId);
  return task;
};

/** PUT /api/service/tasks/:id/stopped (drivenagents.ts registers it with the service's routes). */
export function registerServiceTaskStopped(api: Hono<any>, app: App, chatIds: (serviceId: string) => Set<string>): void {
  api.put("/api/service/tasks/:id/stopped", async (c) => {
    const b = await jsonBody(c);
    return answer(c, () => {
      const s = c.get("service") as { id: string };
      const t = app.svc.task(c.req.param("id"));
      if (!t || t.archivedAt || !chatIds(s.id).has(t.chatId)) throw new Refusal(404, "no such task");
      if (t.assigneeType !== "agent") throw new Refusal(409, "Only a task an agent runs stops.");
      stopTask(app, t.id, parseStop(b));
      return { task: announce(app, t.id) };
    });
  });
}

/** POST /api/tasks/:id/retry: a person's "Try again" (api.ts registers it with the people's routes). */
export function registerTaskRetry(api: Hono<any>, app: App, can: { seesChat: (u: any, chatId: string) => boolean }): void {
  const { svc, db } = app;
  api.post("/api/tasks/:id/retry", (c) =>
    answer(c, () => {
      table(db);
      const u = c.get("user");
      const t = svc.task(c.req.param("id"));
      if (!t || !can.seesChat(u, t.chatId)) throw new Refusal(404, "no such task");
      const r = db.prepare("SELECT * FROM task_stopped WHERE task_id = ?").get(t.id) as any;
      if (!r || r.status !== t.status || t.archivedAt) throw new Refusal(409, "This task isn't stopped any more.");
      if (!r.retry) throw new Refusal(409, "This task has no way to try again from here. Ask in the chat.");
      if (r.retried_at) throw new Refusal(409, "Someone asked to try again already.");
      const a = t.assigneeType === "agent" ? svc.agent(t.assigneeId) : undefined;
      if (!a) throw new Refusal(409, "The agent that ran this task is gone, so no one can try again.");
      const chat = svc.chat(t.chatId);
      if (!chat || chat.archivedAt) throw new Refusal(409, "This chat is archived. Restore it to write in it.");
      if (!personMayWrite(chat)) throw new Refusal(403, DM_CLOSED);
      if (!svc.chatAgents(chat.id).some((x: { id: string }) => x.id === a.id)) throw new Refusal(409, `${a.name} isn't in this chat any more, so it can't try again.`);
      // the first click counts: the row changes only while no one has asked yet
      const won = db.prepare("UPDATE task_stopped SET retried_by = ?, retried_at = ? WHERE task_id = ? AND retried_at IS NULL").run(u.id, now(), t.id).changes === 1;
      if (!won) throw new Refusal(409, "Someone asked to try again already.");
      if (chat.kind === "agents" && !svc.isMember(chat.id, "user", u.id)) svc.addMember(chat.id, "user", u.id);
      const message = svc.post({ chatId: chat.id, authorType: "user", authorId: u.id, body: `@${a.handle} ${r.retry}` });
      return { task: announce(app, t.id), message };
    }),
  );
}
