// SPDX-License-Identifier: AGPL-3.0-only
// Agent voice: a service that drives an agent (drivenagents.ts) speaks in the chat as the agent, in the
// first person, instead of gray service notes. On or off for the whole server: CIRCLECHAT_AGENT_VOICE.
//
// - Unset or "on": the routes below answer, and the web app shows a service's note that names an agent
//   as that agent, the server's "hasn't picked this one up yet" note in the agent's own words, and a
//   status message in place of the plan card it names. GET /api/state carries agentVoice: true.
// - "off": every route below except GET /api/service/features answers 404 { error: "agent voice is off" },
//   and the web app shows notes, plan cards and the waiting note as before. Any other value stops the
//   server at start, so a typo fails closed.
//
// Routes for a service (serviceaccounts.ts's checks, and drivenagents.ts's scope: the chat is one the
// service's agents are in, else 404; the agent one it drives, else 403, and in that chat, else 409):
//
// - GET /api/service/features → { agentVoice, quietLines, chatQuestions, questionCards, stoppedCards, missingAgents, fileAnswers, trainingChoice, typing, removeFiles, questionSeries, questionPictures, questionPick, questionMenus, questionClosing }. Answers whether
//   the switch is on or off; quietLines (the quiet note and the hand-off route below) and chatQuestions
//   (an agent message's question, below) are on exactly when agent voice is, and so is statusAnswers
//   (a status message that ends as the agent's answer, below). questionCards is always
//   true: a question may carry a title, its choices' descriptions and a recommendation, and take an
//   answer in the person's own words (taskcomments.ts). stoppedCards is always true: a task its agent
//   stopped on a failure shows as stopped, with a "Try again" (taskstopped.ts).
//   fileAnswers is always true: a question's choice may take files the person uploads (taskcomments.ts).
//   trainingChoice is CIRCLECHAT_TRAINING_CHOICE: a question may ask whether its answer trains the agent (trainingchoice.ts).
//   typing is always true: the service may show its agent's "…" in a chat (servicetyping.ts).
//   removeFiles is always true: the service may remove a person's upload, with a note (serviceremovefile.ts).
//   questionSeries and questionPictures are always true: a question may be one of a series asked one at a
//   time, and may carry a picture with a spot marked (questionseries.ts).
//   questionMenus is always true: a question's choices may sit in small menus, and its picture may leave
//   the spot out (questionmenus.ts).
//   questionClosing is always true: the service may close its own question nobody answered (questionclosed.ts).
//   choiceRoles is always true: a button of a question may be for some work roles only (choiceroles.ts).
//   messageButtons is on exactly when agent voice is: an agent's message may carry one or two buttons
//   (`buttons` and `workRoles` on the two routes below that post the agent's text; messagebuttons.ts).
//   workClock is always true: tasks and status messages have a clock, and the service gives signs of life (workclock.ts).
//   bringAgents: the keys of the agents its agents may bring into a chat (bringagent.ts).
// - POST /api/service/chats/:id/agent-messages { agent, text, question? } → 201 { messageId }. An ordinary
//   text message by the agent (markdown), 1 to 20000 characters after trimming. It is stored and shown
//   only: it wakes no one, starts no turn and delivers nothing, like the plan route (serviceplans.ts).
//   question { taskId, commentId? }: the question it asked on a task in that chat, which people answer
//   in the chat as on the card (chatquestions.ts); anything else there is 400.
// - POST /api/service/chats/:id/status { agent, line, helpers?, planId?, waiting? } → 201 { messageId }. A message
//   by the agent, kind `status`, body = its line, meta { line, helpers, planId?, done: false }: one line
//   per piece of work that changes in place, with the helpers working on it listed under it.
//     line: 1 to 200 characters. helpers: 0 to 60 of { id, name, line, state, taskId?, url?, number?, paused? }: id 1 to 64
//     of [A-Za-z0-9_.-], unique in the message; name 1 to 60 characters; line 0 to 120; state running,
//     waiting, done, failed or stopped; taskId a task in that chat; url an https address (of this server's list, else left out: resultaddresses.ts) of at most 2000
//     characters, what the helper produced (the web app links the row to it). planId: a plan with tasks
//     in that chat. Whitespace runs become one space and ends are trimmed; anything else is 400, nothing
//     is cut. Other fields on a helper are dropped. waiting: true while the agent waits for a person, which
//     stops the message's clock (workclock.ts).
// - PATCH /api/service/status/:messageId { line?, helpers?, done?, waiting? } → 200 with the status body. Only the
//   service that posted it, in a chat it still sees (404 otherwise); any other message, a person's, an
//   agent's text or another service's status, is 404 too. A status message that is done takes no more
//   change (409), unless again: true opens it: its agent works on it once more, and the message goes on, last in the chat. helpers replaces the list
//   wholesale; each helper's request (below) is kept by its id across replacements. Sends
//   `message_updated` when something changed.
//   With text (markdown, 1 to 20000 characters after trimming) and agent, the agent that posted it, the
//   status message ends as the agent's answer: it becomes an ordinary text message by the agent, body =
//   text, so the work's result is one message, not a status line and then the result. Another agent,
//   even one the same service drives, is 403. text needs done true or no done. Its helpers' rows
//   (stored, or in the patch) and its plan stay with it: the web app shows the rows under the text, and
//   the plan's card stays hidden. Each helper must be done, failed or stopped first (409). question
//   { taskId, commentId? } rides it as on an agent message. One that ended as an answer takes no more
//   patches (409). It wakes no one, as an agent message.
// - GET /api/service/status/:messageId → 200 the status body:
//   { messageId, line, done, helpers: [{ id, name, line, state, taskId?, url?, request? }] }.
// - POST /api/service/chats/:id/handoffs { agent, text } → 201 { messageId, to }. A hand-off from the
//   agent to other agents in the chat, quiet: stored and routed exactly as the agent's own post
//   (services.ts's post, meta { quiet: true, service }, a new goal), so each agent it @mentions gets it
//   as a hand-off, through its own service when one drives it. to lists their handles. text is 1 to
//   2000 characters after trimming. It must reach an agent: no @mention is 400, and mentions of no
//   other agent in the chat are 409. Nothing is stored on a refusal.
//
// Quiet lines are for other services, not for people: a hand-off above, and a service's note posted
// with quiet: true (drivenagents.ts's POST /api/service/chats/:id/messages, a note alone, with no
// agent; 404 VOICE_OFF while agent voice is off). Both are kept like any message, with meta.quiet, so
// services read them with the chat's messages. The web app hides them and sends no notification for
// them, and the chat list leaves them out of a chat's last message, unread count and order (NOT_QUIET).
//
// A person's route (a session; a service's token is refused with 403, and agents have no session):
//
// - POST /api/status/:messageId/helpers/:helperId { action: "stop" | "background" } → 200 the status
//   body. For a member of the message's chat (404 for a chat they can't see, 403 for one they see but
//   aren't in). Records the helper's request: stop wins over background, and a done, failed or stopped
//   helper takes none (409). Stop on a helper with a taskId first cancels that task by sending the
//   person's own PATCH /api/tasks/:id { status: "cancelled" } through the API, so the task rules and
//   taskstatusby.ts's statusBy apply as if the person had cancelled it. Sends `message_updated`.
//
// - POST /api/status/:messageId/stop → 200 the status body: one stop for the whole work. A message posted with
//   wholeStop: true gets `stop` { by, byId, at }, by the person's handle and id, in its status body, and the
//   service hears { type: "status_stop", messageId, chatId, by, byId, at } on its socket; no task or row
//   changes. Any other message: its agent has no stop for the whole work, so the person's own message tells it
//   (STOP_WORDS): "stop" alone, which every agent takes at once and which ends its work; it goes to that agent, which reads its @handle before it. It says "Stopping…" until
//   the work stands or has ended, then "Stopped" (meta.stopped), or that no sign of life comes from its service (workclock.ts). Body { end: true }: ended for good, from the menu of work that waits; it goes along in `stop`.
//   409 when it's done. A second press changes nothing.
//
// The server reads requests and nothing more: what a stop or a background means for the helper is the
// service's to do. Storage: two tables of its own, agent_status (who posted each status message) and
// agent_status_requests (the people's requests, by message and helper id).
import { addressRefusal, resultAddresses } from "./resultaddresses.ts";
import { parseSteps, type RowStep, sentSteps, withStepClocks } from "./rowsteps.ts";
import type { Hono } from "hono";
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { now } from "./db.ts";
import type { ServiceAccount } from "./serviceaccounts.ts";
import { serviceForToken } from "./serviceaccounts.ts";
import type { ServiceScope } from "./serviceplans.ts";
import { id } from "./crypto.ts";
import { handlesIn, mentions } from "./services.ts";
import { keepMentions } from "./agentkeys.ts";
import { personHandle } from "./profile.ts";
import { chatQuestion } from "./chatquestions.ts";
import { messagePicture } from "./messagepicture.ts";
import { parseButtons } from "./messagebuttons.ts";
import { mayBring } from "./bringagent.ts";
import { trainingChoice } from "./trainingchoice.ts";
import { groupVersions } from "./groupversions.ts";
import { groupOfPlan } from "./plangroups.ts";
import { noStop } from "./agentstop.ts";
import { registerTypingPeople } from "./servicetyping.ts";
import { clocked, hold, openStatuses, settle, silenced, type Sync, type WorkClock } from "./workclock.ts";

/** Whether agent voice is on. Throws on a value it doesn't know. */
export function agentVoice(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.CIRCLECHAT_AGENT_VOICE ?? "").trim().toLowerCase();
  if (!raw || raw === "on") return true;
  if (raw === "off") return false;
  throw new Error(`CIRCLECHAT_AGENT_VOICE: "${raw}" isn't supported (use on or off, or leave it unset)`);
}

export const VOICE_OFF = "agent voice is off";
export const MAX_AGENT_TEXT = 20_000;
export const MAX_HANDOFF = 2000;
export const MAX_LINE = 200;
export const MAX_HELPERS = 60;
export const MAX_HELPER_NAME = 60;
export const MAX_HELPER_LINE = 120;
export const MAX_HELPER_URL = 2000;
export const HELPER_STATES = ["running", "waiting", "done", "failed", "stopped"] as const;
export const HELPER_ID = /^[A-Za-z0-9_.-]{1,64}$/;
export type HelperState = (typeof HELPER_STATES)[number];
/** What a person's press says in the chat to an agent without a stop for its whole work (POST /api/status/:messageId/stop). */
export const STOP_WORDS = { all: "stop", pauseOne: (goal: string) => `Please stop "${goal}" for now.` } as const;
export type HelperRequest = "stop" | "background";
export interface Helper {
  id: string;
  name: string;
  line: string;
  state: HelperState;
  taskId?: string;
  /** The task whose results belong here, for a row without a task of its own: its clock and its name's link stay the row's. */
  resultsOf?: string;
  url?: string;
  /** The helper it's a line under, one of the same message. */
  under?: string;
  /** The number of a page under a step, as in the list of pages: "1.3". */
  number?: string;
  /** Stopped, and it can go on: somebody paused it. */
  paused?: true;
  /** What its agent does for it, one after the other (rowsteps.ts). */
  steps?: RowStep[];
  request?: HelperRequest;
}
/** A helper that has finished takes no request. */
export const helperFinished = (state: string) => state === "done" || state === "failed" || state === "stopped";

class Refusal extends Error {
  status: 400 | 403 | 404 | 409;
  constructor(status: 400 | 403 | 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** A line of text: one line, trimmed, min to max characters; or the reason it's refused. */
export function parseText(v: unknown, what: string, min: number, max: number): string | { error: string } {
  if (typeof v !== "string") return { error: `${what} is missing: text, ${min} to ${max} characters` };
  const t = oneLine(v);
  if (t.length < min) return { error: `${what} is empty` };
  if (t.length > max) return { error: `${what} is longer than ${max} characters` };
  return t;
}

/** Whether v is an https address of at most MAX_HELPER_URL characters. */
function httpsUrl(v: unknown): boolean {
  if (typeof v !== "string" || v.length > MAX_HELPER_URL) return false;
  try {
    return new URL(v).protocol === "https:";
  } catch {
    return false;
  }
}

/** The helpers of a status message, checked; or the reason they're refused. Their task ids aren't checked here. */
export function parseHelpers(v: unknown): Helper[] | { error: string } {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return { error: `helpers is a list of 0 to ${MAX_HELPERS} helpers` };
  if (v.length > MAX_HELPERS) return { error: `a status message lists at most ${MAX_HELPERS} helpers` };
  const out: Helper[] = [];
  const seen = new Set<string>();
  for (const [i, h] of v.entries()) {
    const at = `helper ${i + 1}`;
    if (!h || typeof h !== "object" || Array.isArray(h)) return { error: `${at} is { id, name, line, state, taskId?, url? }` };
    if (typeof h.id !== "string" || !HELPER_ID.test(h.id)) return { error: `${at}'s id is 1 to 64 of letters, digits, _ . and -` };
    if (seen.has(h.id)) return { error: `${at}'s id ${h.id} is used twice` };
    seen.add(h.id);
    const name = parseText(h.name, `${at}'s name`, 1, MAX_HELPER_NAME);
    if (typeof name !== "string") return name;
    const line = parseText(h.line ?? "", `${at}'s line`, 0, MAX_HELPER_LINE);
    if (typeof line !== "string") return line;
    if (!(HELPER_STATES as readonly string[]).includes(h.state)) return { error: `${at}'s state is ${HELPER_STATES.join(", ")}` };
    const helper: Helper = { id: h.id, name, line, state: h.state };
    if (h.taskId !== undefined && h.taskId !== null) {
      if (typeof h.taskId !== "string" || !h.taskId) return { error: `${at}'s taskId is a task's id` };
      helper.taskId = h.taskId;
    }
    if (h.resultsOf !== undefined && h.resultsOf !== null) {
      if (typeof h.resultsOf !== "string" || !h.resultsOf || helper.taskId) return { error: `${at}'s resultsOf is a task's id, for one without taskId` };
      helper.resultsOf = h.resultsOf;
    }
    if (h.url !== undefined && h.url !== null) {
      if (!httpsUrl(h.url)) return { error: `${at}'s url is an https address` };
      // the rest of the message still says how the work goes, so only the address is left out
      const why = addressRefusal(h.url);
      if (why) console.error(`status message: a step's "Open" is left out: ${why}`);
      else helper.url = h.url;
    }
    if (h.under !== undefined && h.under !== null) helper.under = h.under;
    if (h.number !== undefined && h.number !== null) {
      if (typeof h.number !== "string" || h.number.length > 12 || !/^\d+(\.\d+){0,2}$/.test(h.number) || !helper.under) return { error: `${at}'s number is 1 to 3 numbers with dots, such as 1.3, for one with under` };
      helper.number = h.number;
    }
    if (h.paused !== undefined && h.paused !== null && h.paused !== false) {
      if (h.paused !== true || helper.state !== "stopped") return { error: `${at}'s paused is true or false, for one that is stopped` };
      helper.paused = true;
    }
    const steps = parseSteps(h.steps, at);
    if (steps && "error" in steps) return steps;
    if (steps) helper.steps = steps;
    out.push(helper);
  }
  for (const [i, h] of out.entries()) {
    const over = h.under === undefined ? undefined : out.find((x) => x.id === h.under);
    if (h.under !== undefined && (!over || over === h || over.under !== undefined)) return { error: `helper ${i + 1}'s under is the id of another helper in the list, one that is under none` };
  }
  return out;
}

/**
 * A service note's quiet option: true for a quiet note, false for an ordinary one, or the refusal. Quiet
 * needs agent voice on, a note, and no agent or text: it is a line for other services, not an instruction.
 */
export function parseQuiet(b: any): boolean | { status: 400 | 404; error: string } {
  if (b?.quiet === undefined || b.quiet === false) return false;
  if (b.quiet !== true) return { status: 400, error: "quiet is true or false" };
  if (!agentVoice()) return { status: 404, error: VOICE_OFF };
  if (b.agent !== undefined || b.text !== undefined) return { status: 400, error: "a quiet note is for other services: it carries no instruction to an agent" };
  if (!String(b.note ?? "").trim()) return { status: 400, error: "a quiet note needs its note: one line" };
  return true;
}

/**
 * The SQL for "this message isn't quiet", on a messages row's meta. For the chat list (services.ts's
 * chatsForUser): a quiet line never becomes a chat's last message, counts as unread or moves the chat
 * up. Always, with agent voice on or off, since a quiet line is only ever hidden. A meta that isn't JSON
 * counts as not quiet.
 */
export const NOT_QUIET = "json_extract(CASE WHEN json_valid(meta) THEN meta END, '$.quiet') IS NOT 1";

/**
 * The handles a hand-off from `from` reaches, as services.ts's post routes an agent's message: the
 * chat's agents its text @mentions, in order, not the poster. Or the refusal when it reaches none.
 */
export function handoffTargets(
  agentsHere: { id: string; handle: string }[],
  from: { id: string },
  text: string,
): string[] | { status: 400 | 409; error: string } {
  const named = mentions(text);
  if (!named.length) return { status: 400, error: "a hand-off names an agent with @" };
  const to = named.filter((h) => agentsHere.some((a) => a.handle === h && a.id !== from.id));
  if (to.length) return to;
  const other = named.find((h) => !agentsHere.some((a) => a.handle === h && a.id === from.id));
  return {
    status: 409,
    error: other ? `the hand-off reaches no agent: @${other} isn't in that chat` : "the hand-off reaches no agent: an agent doesn't hand off to itself",
  };
}

/** Stop wins over background: the request a helper has after `asked`. */
export const nextRequest = (had: HelperRequest | undefined, asked: HelperRequest): HelperRequest => (had === "stop" ? "stop" : asked);

const ready = new WeakSet<object>();
export function voiceTables(db: DB): void {
  if (ready.has(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS agent_status (
      message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      service_id TEXT NOT NULL, agent_id TEXT NOT NULL, chat_id TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_status_requests (
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE, helper_id TEXT NOT NULL,
      request TEXT NOT NULL CHECK (request IN ('stop','background')), by_id TEXT NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY (message_id, helper_id)
    );`);
  ready.add(db);
}

function requestsOf(db: DB, mid: string): Map<string, HelperRequest> {
  const rows = db.prepare("SELECT helper_id, request FROM agent_status_requests WHERE message_id = ?").all(mid) as any[];
  return new Map(rows.map((r) => [r.helper_id, r.request]));
}

/** The status body routes answer with, from the message as stored. */
function statusBody(app: App, mid: string): { messageId: string; line: string; done: boolean; helpers: Helper[]; stop?: object } {
  const m = app.svc.message(mid)!;
  const helpers: Helper[] = (m.meta.helpers ?? []).map((h: Helper) => {
    const out: Helper = { id: h.id, name: h.name, line: h.line, state: h.state };
    if (h.taskId) out.taskId = h.taskId;
    if (h.resultsOf) out.resultsOf = h.resultsOf;
    if (h.url) out.url = h.url;
    if (h.under) out.under = h.under;
    if (h.steps) out.steps = sentSteps(h.steps);
    if (h.request) out.request = h.request;
    return out;
  });
  return { messageId: m.id, line: String(m.meta.line ?? m.body), done: m.meta.done === true, helpers, ...(m.meta.stop || m.meta.stopUnread ? { stop: m.meta.stop ?? m.meta.stopUnread } : {}) };
}

/** The status body, asked for by its service: a stop in it has reached the agent now, so it may go once the work stands. */
function readStatus(app: App, mid: string): ReturnType<typeof statusBody> {
  const body = statusBody(app, mid);
  const { stopUnread, ...meta } = app.svc.message(mid)!.meta as Record<string, any>;
  const at = (meta.stop ?? stopUnread)?.at;
  if (stopUnread || (at && meta.stopRead !== at)) app.db.prepare("UPDATE messages SET meta = ? WHERE id = ?").run(JSON.stringify({ ...meta, stopRead: at }), mid);
  return body;
}

/** The agents a message's new text names, kept with it (agentkeys.ts). */
const mentionsNow = (app: App, mid: string, m: { body: string; meta: Record<string, any> }) => {
  const handles = handlesIn(m);
  return { mentioned: handles.length ? keepMentions(app.db, mid, handles) : undefined };
};

/** A status message's meta with its clocks as they are now (workclock.ts). */
const withClocks = (app: App, meta: Record<string, any>, before: Record<string, any>, o: Sync): Record<string, any> => {
  const out = clocked(meta, before, (tid) => app.svc.task(tid), o.at, o.heard);
  return { ...out, helpers: withStepClocks(out.helpers, before.helpers ?? [], o.at) };
};

/** Works a status message's clocks out anew (workclock.ts), and sends message_updated if anything changed. */
export const syncStatus = (app: App, mid: string, o: Sync): void => writeStatus(app, mid, {}, o);

/**
 * A person's answer moved an agent's task on: its work in the chat that stood still, waiting for them, says so no
 * more, whatever its line is, until the agent sends its next one (web/src/agentvoice.ts statusView).
 */
export function answeredIn(app: App, chatId: string, agentId: string): void {
  for (const id of openStatuses(app.db, chatId)) {
    const m = app.svc.message(id)!;
    const { clock, parked, waiting, held } = m.meta;
    if (m.authorId === agentId && !parked && !held && !clock.silent && (waiting === true || !clock.since)) writeStatus(app, id, { waiting: false, answered: true });
  }
}

/** How long after a stop an agent's question may still be its card for going on. */
const STOP_HEARD_MS = 15 * 60_000;
/** An agent's works that go on in a chat. */
const worksOf = (app: App, chatId: string, agentId: string) => openStatuses(app.db, chatId).map((x) => app.svc.message(x)!).filter((m) => m.authorId === agentId && !m.meta.parked);
const asksOn = (app: App, tid: string) => (app.svc.task(tid)?.openQuestions ?? 0) > 0;
const tasksOf = (m: { meta: Record<string, any> }): string[] => (m.meta.helpers ?? []).map((h: Helper) => h.taskId).filter(Boolean);

/**
 * An agent told in the chat to stop (POST /api/status/:messageId/stop) said something: the button is back. When
 * it asks a question on a task that isn't one of the work's own, its card for going on, the work is held until
 * that question is answered or closed, whatever its steps say.
 */
function heardAfterStop(app: App, chatId: string, agentId: string, questionTask?: string): void {
  for (const m of worksOf(app, chatId, agentId)) {
    const sent = m.meta.stopSent;
    if (!sent || now() - sent.at > STOP_HEARD_MS) continue;
    const held = questionTask && !sent.end && !tasksOf(m).includes(questionTask) && asksOn(app, questionTask);
    // "stop" is over when the work is, whatever the agent says before; other words it may not have understood
    if (!held && !sent.one) continue;
    writeStatus(app, m.id, held ? { stopSent: null, held: { taskId: questionTask } } : { stopSent: { ...sent, heard: true } });
    if (held) hold(app, tasksOf(m), true);
  }
}
/** A note of a service: each of its agents told to stop has been heard. */
export function heardFrom(app: App, chatId: string, agentIds: string[]): void {
  for (const a of agentIds) heardAfterStop(app, chatId, a);
}
/** Work held for a card goes on, or a stop nobody answered is a button again (workclock.ts). */
export function freeWork(app: App, mid: string, what: "held" | "stopSent"): void {
  const m = app.svc.message(mid);
  if (!m?.meta[what]) return;
  writeStatus(app, mid, what === "held" ? { held: null, waiting: false } : { stopSent: { ...m.meta.stopSent, heard: true } });
  if (what === "held") hold(app, tasksOf(m), false);
}

/** What people read in a status message, without its clocks. */
const readable = (x: Record<string, any>) => JSON.stringify([x.line, x.done, !!x.waiting, !!x.held, (x.helpers ?? []).map((h: Helper) => [h.name, h.line, h.state, h.steps?.map((s) => s.state)])]);

/**
 * Writes a status message's line, helpers (with their kept requests), done and waiting, and sends
 * message_updated if anything changed. Its clocks go with it, and once it's done it stays where the chat ends now.
 */
function writeStatus(app: App, mid: string, patch: { line?: string; helpers?: Helper[]; done?: boolean; waiting?: boolean; again?: boolean; answered?: boolean; stopSent?: object | null; held?: object | null }, o: Sync = { at: now(), heard: true }): void {
  let m = app.svc.message(mid);
  if (!m || (m.kind as string) !== "status") return;
  const requests = requestsOf(app.db, mid);
  const helpers = (patch.helpers ?? m.meta.helpers ?? []).map((h: Helper) => {
    const { request: _drop, ...rest } = h;
    const request = requests.get(h.id);
    return request ? { ...rest, request } : rest;
  });
  let meta: Record<string, any> = { ...m.meta, line: patch.line ?? m.meta.line, helpers, done: patch.done ?? m.meta.done === true };
  if (patch.waiting !== undefined) meta.waiting = patch.waiting;
  for (const k of ["stopSent", "held"] as const) {
    if (patch[k]) meta[k] = patch[k];
    else if (patch[k] === null || meta.done) delete meta[k];
  }
  // nothing to press where nothing would stop (agentstop.ts)
  if (meta.wholeStop !== true && noStop(app.db, m.authorId)) meta.noStop = true;
  else delete meta.noStop;
  // the time under it is its last change's, not the clock's
  if (readable(meta) !== readable(m.meta)) meta.changedAt = o.at;
  if (patch.answered) meta.answered = true;
  else if (patch.line !== undefined || meta.done) delete meta.answered;
  meta = withClocks(app, meta, m.meta, o);
  if (o.silentAt !== undefined) {
    const quiet = (c?: WorkClock) => (c?.since ? silenced(c, o.silentAt!) : c);
    meta.clock = quiet(meta.clock);
    meta.helpers = meta.helpers.map((h: any) => (h.taskId || !h.clock ? h : { ...h, clock: quiet(h.clock) }));
    meta.helpers = withStepClocks(meta.helpers, meta.helpers, o.silentAt);
  }
  // asked to stop, and now it stands or has ended: stopped, until it goes on
  const stands = (x: Record<string, any>) => !x.clock?.since && (!!x.waiting || !!x.held || (x.helpers ?? []).some((h: Helper) => h.state === "stopped"));
  if (meta.done) {
    if ((m.meta.stop || m.meta.stopSent) && !(helpers.length && helpers.every((h: Helper) => h.state === "done"))) meta.stopped = true;
  } else if ((m.meta.stop || m.meta.stopSent) && !m.meta.stopped && (stands(meta) || o.free)) {
    // its service is there and works on it no more: that is no missing sign of life
    if (o.free && meta.clock?.silent) meta.clock = { worked: meta.clock.worked, since: null };
    meta.stopped = true;
    // work that stood already when somebody pressed: its agent may not have heard yet, so its service still gets the stop
    if (meta.stop && meta.stopRead !== meta.stop.at) meta.stopUnread = meta.stop;
    delete meta.stop;
    delete meta.stopSent;
  } else if (meta.stopped && meta.clock.since) delete meta.stopped;
  if (meta.parked && !meta.clock.silent && !meta.done) {
    // its agent is back after the work counted as stopped: what stood there stays, and the message goes on from here
    const { parked: _p, ...stopped } = m.meta;
    const copy = app.svc.insertMessage({ chatId: m.chatId, authorType: m.authorType, authorId: m.authorId, kind: m.kind, body: m.body, meta: { ...stopped, done: true } });
    const { ts } = settle(app.db, m, o.at);
    app.db.prepare("UPDATE messages SET ts = ? WHERE id = ?").run(m.ts, copy.id);
    app.bus.emitEvent({ type: "message_updated", chatId: m.chatId, message: app.svc.message(copy.id)! });
    delete meta.parked;
    m = { ...m, ts };
  }
  const body = meta.line;
  if (body === m.body && JSON.stringify(meta) === JSON.stringify(m.meta) && !o.park && !patch.again) return;
  if (o.park || (meta.done && !m.meta.done && !m.meta.parked)) {
    if (o.park) meta.parked = true;
    const { ts, startedAt } = settle(app.db, m, o.at);
    m = { ...m, ts };
    meta.startedAt = startedAt;
  }
  app.db.prepare("UPDATE messages SET body = ?, meta = ? WHERE id = ?").run(body, JSON.stringify(meta), mid);
  app.bus.emitEvent({ type: "message_updated", chatId: m.chatId, message: { ...m, body, meta, ...mentionsNow(app, mid, { body, meta }) } });
}

/**
 * A status message ends as the agent's answer: an ordinary text message by the agent, body = the text,
 * shown and searched as any agent message, and message_updated sent. Its meta keeps the last line, its
 * helpers' rows (each with its kept request), its plan and done, so GET still answers with the status
 * body, the web app shows the rows under the answer, and the plan's card stays hidden. A question on a
 * task rides it as on an agent message (chatquestions.ts).
 */
function endAsAnswer(app: App, mid: string, line: string, text: string, helpers: Helper[], question?: unknown, buttons?: unknown): void {
  let m = app.svc.message(mid);
  if (!m) return;
  const requests = requestsOf(app.db, mid);
  const rows = helpers.map((h: Helper) => {
    const { request: _drop, ...rest } = h;
    const request = requests.get(h.id);
    return request ? { ...rest, request } : rest;
  });
  const at = now();
  const { ts, startedAt } = settle(app.db, m, at);
  const meta: Record<string, unknown> = { ...withClocks(app, { line, helpers: rows, done: true }, m.meta, { at }), answer: true, startedAt };
  m = { ...m, ts };
  if (m.meta.planId) meta.planId = m.meta.planId;
  if (question) meta.question = question;
  if (buttons) meta.buttons = buttons;
  app.db.prepare("UPDATE messages SET kind = 'text', body = ?, meta = ? WHERE id = ?").run(text, JSON.stringify(meta), mid);
  app.bus.emitEvent({ type: "message_updated", chatId: m.chatId, message: { ...m, kind: "text", body: text, meta, ...mentionsNow(app, mid, { body: text, meta }) } });
}

/**
 * Finished work goes on in its own message, last in the chat again: its steps and its time go on from where they
 * were, and what people asked of the work before, such as a stop, is over.
 */
function reopen(app: App, m: { id: string; chatId: string; ts: number; meta: Record<string, any> }): void {
  const { stop: _s, stopRead: _r, stopUnread: _u, stopSent: _t, stopped: _d, held: _h, parked: _p, waiting: _w, ...meta } = m.meta;
  app.db.prepare("DELETE FROM agent_status_requests WHERE message_id = ?").run(m.id);
  const { startedAt } = settle(app.db, m);
  app.db.prepare("UPDATE messages SET meta = ? WHERE id = ?").run(JSON.stringify({ ...meta, done: false, startedAt }), m.id);
}

/** A status message's `waiting` from a request: true or false, or left out. */
const parseWaiting = (v: unknown): boolean | undefined => {
  if (v !== undefined && typeof v !== "boolean") throw new Refusal(400, "waiting is true or false");
  return v;
};

const json = async (c: any): Promise<any> => {
  try {
    return await c.req.json();
  } catch {
    throw new Refusal(400, "the body must be JSON");
  }
};

/** Answers a refusal with its status and reason; the switch first. */
const voiced = (fn: (c: any) => any) => async (c: any) => {
  if (!agentVoice()) return c.json({ error: VOICE_OFF }, 404);
  try {
    return await fn(c);
  } catch (e) {
    if (e instanceof Refusal) return c.json({ error: e.message }, e.status);
    throw e;
  }
};

/** The service's routes. Called from drivenagents.ts with its scope checks, before the session check. */
export function registerServiceAgentVoice(api: Hono<any>, app: App, scope: ServiceScope & { chatIds(sid: string): Set<string> }): void {
  const { db, svc } = app;
  voiceTables(db);
  const me = (c: any) => c.get("service") as ServiceAccount;

  // the person's route is for people: a service's token is refused here, before the session check
  api.use("/api/status/*", async (c, next) => {
    const t = String(c.req.header("authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (t && serviceForToken(db, t)) return c.json({ error: "this is for people in the chat, not for a service" }, 403);
    await next();
  });

  // chatQuestions: an agent's message may carry its question on a task (chatquestions.ts), with the voice
  api.get("/api/service/features", (c) => c.json({ agentVoice: agentVoice(), quietLines: agentVoice(), chatQuestions: agentVoice(), statusAnswers: agentVoice(), messageButtons: agentVoice(), questionCards: true, stoppedCards: true, missingAgents: true, fileAnswers: true, trainingChoice: trainingChoice(), typing: true, removeFiles: true, questionSeries: true, questionPictures: true, questionPick: true, questionMenus: true, questionLinks: true, questionAlone: true, answerLine: true, choiceInputs: true, saidLater: true, pickButtons: true, questionClosing: true, questionTakes: true, takesAgain: true, takesAgainSame: true, tookAtOnce: true, groupNumbers: true, questionDecided: true, questionAbout: true, rowResults: true, resultNewestFile: true, taskNumbers: true, resultLinks: resultAddresses() !== null, choiceRoles: true, questionOptional: agentVoice(), messagePictures: agentVoice(), questionStays: true, workClock: true, wholeStop: true, workAgain: true, endsAgain: true, workLines: true, rowSteps: true, goalTitles: true, questionGroups: true, groupsWindow: true, groupsPreview: true, questionGallery: true, messageCards: agentVoice(), neededGroups: true, taskResults: true, pageList: true, pageListEdit: true, questionUnchanged: true, pictureResults: true, bringAgents: mayBring(db, me(c).id), ...(groupVersions() ? { groupVersions: true } : {}) }));

  /** The chat, and the agent in it, from a service's request. */
  const speaker = (c: any, b: any) => {
    const s = me(c);
    const chat = scope.chatFor(s, c.req.param("id"));
    const agent = scope.agentFor(s, b?.agent);
    if (!svc.isMember(chat.id, "agent", agent.id)) throw new Refusal(409, `@${agent.handle} isn't in that chat`);
    return { s, chat, agent };
  };
  const checkTasks = (chatId: string, helpers: Helper[]) => {
    for (const h of helpers) {
      if (h.taskId && svc.task(h.taskId)?.chatId !== chatId) throw new Refusal(400, `helper ${h.id}'s taskId isn't a task in this chat`);
      if (h.resultsOf && svc.task(h.resultsOf)?.chatId !== chatId) throw new Refusal(400, `helper ${h.id}'s resultsOf isn't a task in this chat`);
    }
  };
  const ownStatus = (c: any) => {
    const s = me(c);
    const r = db.prepare("SELECT * FROM agent_status WHERE message_id = ?").get(c.req.param("messageId")) as any;
    if (!r || r.service_id !== s.id || !scope.chatIds(s.id).has(r.chat_id) || !svc.message(r.message_id)) throw new Refusal(404, "no such status message");
    return r;
  };

  api.post(
    "/api/service/chats/:id/agent-messages",
    scope.handled(
      voiced(async (c) => {
        const b = await json(c);
        const { chat, agent } = speaker(c, b);
        const picture = messagePicture(app, chat.id, b);
        if (picture && "refused" in picture) throw new Refusal(400, picture.refused);
        const alone = !!picture && b.text === undefined; // a picture and no words: what it shows stands in for them where a picture can't, as in the list of chats
        const words = alone ? picture.alt : b.text;
        if (typeof words !== "string" || !words.trim()) throw new Refusal(400, `text is missing: markdown, 1 to ${MAX_AGENT_TEXT} characters`);
        const text = words.trim();
        if (text.length > MAX_AGENT_TEXT) throw new Refusal(400, `text is longer than ${MAX_AGENT_TEXT} characters`);
        // the question it asked on a task, answered here as on the card (chatquestions.ts)
        const q = b.question === undefined ? undefined : chatQuestion(app, chat.id, agent.id, b.question);
        if (q && "refused" in q) throw new Refusal(400, q.refused);
        const buttons = parseButtons(db, b);
        if (buttons && "refused" in buttons) throw new Refusal(400, buttons.refused);
        // stored and shown only, as the agent: insertMessage routes nothing, so nobody wakes
        // the work it's about, so the chat can name its goal where several are open (web/src/groupabove.ts)
        if (b.about !== undefined && (typeof b.about !== "string" || svc.task(b.about)?.chatId !== chat.id)) throw new Refusal(400, "about is the id of a task in this chat");
        const m = svc.insertMessage({ chatId: chat.id, authorType: "agent", authorId: agent.id, kind: "text", body: text, meta: { ...(q ? { question: q } : buttons ? { buttons } : {}), ...(b.about ? { about: b.about } : {}), ...(picture ? { picture: { ...picture, ...(alone ? { alone } : {}) } } : {}) } });
        heardAfterStop(app, chat.id, agent.id, q ? (q as { taskId: string }).taskId : undefined);
        return c.json({ messageId: m.id }, 201);
      }),
    ),
  );

  api.post(
    "/api/service/chats/:id/handoffs",
    scope.handled(
      voiced(async (c) => {
        const b = await json(c);
        const { s, chat, agent } = speaker(c, b);
        if (typeof b.text !== "string" || !b.text.trim()) throw new Refusal(400, `text is missing: the hand-off, 1 to ${MAX_HANDOFF} characters`);
        const text = b.text.trim();
        if (text.length > MAX_HANDOFF) throw new Refusal(400, `text is longer than ${MAX_HANDOFF} characters`);
        const to = handoffTargets(svc.chatAgents(chat.id), agent, text);
        if (!Array.isArray(to)) throw new Refusal(to.status, to.error);
        // the agent's own post, routed as one: each agent it @mentions gets a hand-off (hop 1), through its service when driven
        const m = svc.post({
          chatId: chat.id,
          authorType: "agent",
          authorId: agent.id,
          kind: "text",
          body: text,
          meta: { quiet: true, service: s.name },
          goalId: id("goal_"),
        });
        return c.json({ messageId: m.id, to }, 201);
      }),
    ),
  );

  api.post(
    "/api/service/chats/:id/status",
    scope.handled(
      voiced(async (c) => {
        const b = await json(c);
        const { s, chat, agent } = speaker(c, b);
        const line = parseText(b.line, "line", 1, MAX_LINE);
        if (typeof line !== "string") throw new Refusal(400, line.error);
        const helpers = parseHelpers(b.helpers);
        if ("error" in helpers) throw new Refusal(400, helpers.error);
        checkTasks(chat.id, helpers);
        const waiting = parseWaiting(b.waiting);
        if (b.wholeStop !== undefined && typeof b.wholeStop !== "boolean") throw new Refusal(400, "wholeStop is true or false");
        let meta: Record<string, any> = { line, helpers, done: false, ...(waiting === undefined ? {} : { waiting }), ...(b.wholeStop ? { wholeStop: true } : noStop(db, agent.id) ? { noStop: true } : {}) };
        if (b.planId !== undefined && b.planId !== null) {
          const known = typeof b.planId === "string" && b.planId && db.prepare("SELECT 1 FROM tasks WHERE plan_id = ? AND chat_id = ? LIMIT 1").get(b.planId, chat.id);
          if (!known) throw new Refusal(400, "planId isn't a plan in this chat");
          meta.planId = b.planId;
        }
        meta = withClocks(app, meta, {}, { at: now() });
        const m = svc.insertMessage({ chatId: chat.id, authorType: "agent", authorId: agent.id, kind: "status" as any, body: line, meta });
        db.prepare("INSERT INTO agent_status(message_id, service_id, agent_id, chat_id, created_at) VALUES(?,?,?,?,?)").run(m.id, s.id, agent.id, chat.id, now());
        return c.json({ messageId: m.id }, 201);
      }),
    ),
  );

  api.get(
    "/api/service/status/:messageId",
    voiced((c) => c.json(readStatus(app, ownStatus(c).message_id))),
  );

  api.patch(
    "/api/service/status/:messageId",
    scope.handled(voiced(async (c) => {
      const r = ownStatus(c);
      const b = await json(c);
      const patch: { line?: string; helpers?: Helper[]; done?: boolean; waiting?: boolean; again?: boolean } = {};
      patch.waiting = parseWaiting(b.waiting);
      if (b.line !== undefined) {
        const line = parseText(b.line, "line", 1, MAX_LINE);
        if (typeof line !== "string") throw new Refusal(400, line.error);
        patch.line = line;
      }
      if (b.helpers !== undefined) {
        const helpers = parseHelpers(b.helpers);
        if ("error" in helpers) throw new Refusal(400, helpers.error);
        checkTasks(r.chat_id, helpers);
        patch.helpers = helpers;
      }
      if (b.done !== undefined) {
        if (typeof b.done !== "boolean") throw new Refusal(400, "done is true or false");
        patch.done = b.done;
      }
      const m = svc.message(r.message_id)!;
      if ((m.kind as string) !== "status") throw new Refusal(409, "this status message ended as the agent's answer");
      if (b.again !== undefined && typeof b.again !== "boolean") throw new Refusal(400, "again is true or false");
      if (b.again === true && b.text !== undefined) throw new Refusal(400, "again opens the message: it takes no text");
      if (b.again === true && m.meta.done === true) {
        reopen(app, m);
        patch.again = true; // said to every page, whatever else changes
      }
      // done is final, but for its agent working on it again: a finished message never changes
      else if (m.meta.done === true) throw new Refusal(409, "this status message is done: it doesn't change");
      if (b.text !== undefined) {
        // the answer is in the agent's name: only the agent that posted the status message gives it
        if (b.agent === undefined) throw new Refusal(400, "text needs agent: the agent that posted the status message");
        const agent = scope.agentFor(me(c), b.agent);
        if (agent.id !== r.agent_id) throw new Refusal(403, `@${agent.handle} didn't post this status message`);
        if (typeof b.text !== "string" || !b.text.trim()) throw new Refusal(400, `text is missing: markdown, 1 to ${MAX_AGENT_TEXT} characters`);
        const text = b.text.trim();
        if (text.length > MAX_AGENT_TEXT) throw new Refusal(400, `text is longer than ${MAX_AGENT_TEXT} characters`);
        if (patch.done === false) throw new Refusal(400, "text ends the status message: done is true or left out");
        // the rows stay, under the answer: each helper has finished first
        const helpers: Helper[] = patch.helpers ?? m.meta.helpers ?? [];
        const open = helpers.find((h) => !helperFinished(h.state));
        if (open) throw new Refusal(409, `${open.name} is still ${open.state}: every helper is done, failed or stopped before the answer`);
        const q = b.question === undefined ? undefined : chatQuestion(app, r.chat_id, agent.id, b.question);
        if (q && "refused" in q) throw new Refusal(400, q.refused);
        const buttons = parseButtons(db, b);
        if (buttons && "refused" in buttons) throw new Refusal(400, buttons.refused);
        endAsAnswer(app, r.message_id, patch.line ?? String(m.meta.line ?? m.body), text, helpers, q, buttons);
        return c.json(statusBody(app, r.message_id));
      }
      if (b.buttons !== undefined || b.workRoles !== undefined) throw new Refusal(400, "buttons go under the answer: send them with text");
      writeStatus(app, r.message_id, patch);
      return c.json(statusBody(app, r.message_id));
    })),
  );
}

/** The person's route. Called from api.ts after the session check. */
export function registerAgentVoicePeople(api: Hono<any>, app: App, can: { seesChat: (u: any, chatId: string) => boolean }): void {
  registerTypingPeople(api, app, can);
  const { db, svc } = app;
  voiceTables(db);
  api.post(
    "/api/status/:messageId/helpers/:helperId",
    voiced(async (c) => {
      const u = c.get("user");
      const r = db.prepare("SELECT * FROM agent_status WHERE message_id = ?").get(c.req.param("messageId")) as any;
      const m = r ? svc.message(r.message_id) : undefined;
      if (!r || !m || !can.seesChat(u, r.chat_id)) throw new Refusal(404, "no such status message");
      if (!svc.isMember(r.chat_id, "user", u.id)) throw new Refusal(403, "only people in this chat can stop or background a helper");
      const action = (await json(c))?.action;
      if (action !== "stop" && action !== "background") throw new Refusal(400, "action is stop or background");
      const helper = (m.meta.helpers ?? []).find((h: Helper) => h.id === c.req.param("helperId")) as Helper | undefined;
      if (!helper) throw new Refusal(404, "no such helper on this message");
      if (helperFinished(helper.state)) throw new Refusal(409, `${helper.name} has ${helper.state === "done" ? "finished" : helper.state}`);
      const had = requestsOf(db, m.id).get(helper.id);
      const request = nextRequest(had, action);
      if (request === "stop" && had !== "stop" && helper.taskId) {
        // the person's own cancel, through the API: the same rules, statusBy and events as the board's
        const t = svc.task(helper.taskId);
        if (t && t.status !== "done" && t.status !== "cancelled") {
          const headers = new Headers({ "content-type": "application/json" });
          for (const n of ["cookie", "authorization"]) {
            const v = c.req.header(n);
            if (v) headers.set(n, v);
          }
          const res = await api.request(`/api/tasks/${encodeURIComponent(t.id)}`, { method: "PATCH", headers, body: JSON.stringify({ status: "cancelled" }) }, c.env);
          if (res.status !== 200) {
            const why = ((await res.json().catch(() => ({}))) as any)?.error ?? "the task couldn't be canceled";
            return c.json({ error: why }, res.status as any);
          }
        }
      }
      if (request !== had) {
        db.prepare(
          "INSERT INTO agent_status_requests(message_id, helper_id, request, by_id, at) VALUES(?,?,?,?,?) " +
            "ON CONFLICT(message_id, helper_id) DO UPDATE SET request = excluded.request, by_id = excluded.by_id, at = excluded.at",
        ).run(m.id, helper.id, request, u.id, now());
        writeStatus(app, m.id, {});
      }
      return c.json(statusBody(app, m.id));
    }),
  );
  api.post(
    "/api/status/:messageId/stop",
    voiced(async (c) => {
      const u = c.get("user");
      const r = db.prepare("SELECT * FROM agent_status WHERE message_id = ?").get(c.req.param("messageId")) as any;
      const m = r ? svc.message(r.message_id) : undefined;
      if (!r || !m || !can.seesChat(u, r.chat_id)) throw new Refusal(404, "no such status message");
      if (!svc.isMember(r.chat_id, "user", u.id)) throw new Refusal(403, "Only people in this chat can stop this work.");
      if (m.meta.done === true) throw new Refusal(409, "This work has ended already.");
      const { end } = (await c.req.json().catch(() => ({}))) as { end?: unknown };
      if (m.meta.wholeStop === true) {
        if (!m.meta.stop || (end === true && !m.meta.stop.end)) {
          const stop = { by: personHandle(db as any, u.id) ?? "", byId: u.id, at: now(), ...(end === true ? { end: true } : {}) };
          svc.updateMessageMeta(m.id, { stop });
          app.driven.statusStopped(r.service_id, { messageId: m.id, chatId: r.chat_id, ...stop });
        }
        return c.json(statusBody(app, m.id));
      }
      if (noStop(db, m.authorId)) throw new Refusal(409, "This agent has no way to stop its work.");
      // its agent has no stop for the whole work: it's told in the chat, in the person's name, as if they had typed it
      const chat = svc.chat(r.chat_id)!;
      const agent = svc.agent(m.authorId);
      if (!agent || !svc.isMember(chat.id, "agent", agent.id)) throw new Refusal(409, "Its agent isn't in this chat any more, so nothing was stopped.");
      // a second press says nothing new until the agent has said something
      if (m.meta.stopSent && !m.meta.stopSent.heard) return c.json(statusBody(app, m.id));
      // "stop" alone ends all of its work here, so with more than one the person's message names what it's for
      const several = worksOf(app, chat.id, agent.id).length > 1;
      if (end === true && several) throw new Refusal(409, `${agent.name} has more than one piece of work in this chat, so this can't end only one. Write which one should end.`);
      // an @ in the goal's name would call somebody
      const name = several ? (m.meta.planId && groupOfPlan(db, m.meta.planId)?.name) || (m.meta.helpers ?? []).find((x: Helper) => x.state === "running")?.name || "" : "";
      const goal = name.replace(/[@"]/g, "").trim();
      const words = goal ? STOP_WORDS.pauseOne(goal) : STOP_WORDS.all;
      writeStatus(app, m.id, { stopSent: { byId: u.id, at: now(), ...(goal ? { one: true } : {}), ...(end === true ? { end: true } : {}) } });
      svc.post({ chatId: chat.id, authorType: "user", authorId: u.id, body: words, agentText: `@${agent.handle} ${words}`, toAgent: agent.id, meta: { stops: m.id } });
      return c.json(statusBody(app, m.id));
    }),
  );
}
