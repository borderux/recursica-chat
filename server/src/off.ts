// SPDX-License-Identifier: AGPL-3.0-only
// What came with CircleChat 2.3 and is off here. It is off in the code: no setting, no admin and no
// environment variable turns any of it on. A route in OFF_ROUTES answers 404 before anything reads the
// request, a built-in tool that isn't in AGENT_TOOLS is in no agent's list and can't be called, and the
// services behind them never start (app.ts).
//
// - The agent's own browser, web search and page watches, mailboxes, Telegram, Slack and Teams apps,
//   Composio's catalog and its events, website logins, skills, pages, setup cards, schedules in a chat,
//   check-ins and push notifications: each lets an agent do more, or sends something out of this server.
// - New ways to sign in: OAuth sign-in, invitations by mail, password links and personal API keys.
//   People sign in as before (google.ts, passwordkeys.ts).
// - "Work on its own": a yes that nobody gave (approvals.ts).
// - New fields of old requests, and what the server began to do by itself (the switches below).
// - The small new things for people, such as pins, reactions and agents' pictures. They harm nothing,
//   and come later, one by one.
//
// Turning one on means changing this file, in a pull request that someone reads. test/off.test.ts reads
// every route and every tool, so a new one from upstream fails there until it is listed here or allowed.

/** Routes that aren't there: a path and everything under it, or one method of a path. ":x" is any one part. */
export const OFF_ROUTES: readonly string[] = [
  // signing in
  "/api/oauth",
  "/api/auth/options",
  "/api/auth/reset",
  "/api/auth/forgot",
  "/api/invites",
  "/api/keys",
  "/api/users/:x/keys",
  "/api/users/:x/reset-link",
  "DELETE /api/users/:x",
  "/api/me/sign-out-others",
  // agents that do more
  "/api/browser",
  "/ws/browser",
  "/api/agents/:x/browser",
  "/api/agents/:x/mailbox",
  "/api/agents/:x/checkin",
  "/api/agents/:x/export",
  "/api/agents/:x/avatar",
  "/api/agents/:x/instructions/history",
  "/api/agents/import-file",
  "/api/agent-templates",
  "/api/logins",
  "/api/mail",
  "/api/skills",
  "/api/setup-cards",
  "/api/web-search",
  "/api/chats/:x/schedules",
  "/api/triggers/:x/check",
  // out of this server
  "/api/app-events",
  "/api/bridges/slack/channels",
  "/api/catalog",
  "/api/chat-apps",
  "/api/connections/oauth",
  "/api/connections/:x/refresh-tools",
  "/api/connections/:x/tools",
  "/api/events",
  "/api/hosted",
  "/api/push",
  "/api/telegram",
  // pages, also the ones anyone could read without signing in
  "/api/pages",
  "/api/public",
  "/p",
  // small things for people
  "GET /api/chats/:x/files", // the library of a chat's files; sending a file is POST, and stays
  "/api/chats/:x/pin",
  "/api/chats/:x/starters/hide",
  "/api/chats/:x/unread",
  "/api/files/:x/view",
  "/api/messages/:x/reactions",
  "GET /api/tasks/:x",
  "DELETE /api/tasks/:x",
];

/** The gateway's own tools an agent gets. A tool this server adds itself (Gateway.addCoreTool) needs no line here. */
export const AGENT_TOOLS: readonly string[] = ["chat_history", "chat_post", "list_agents", "remember", "recall", "propose_plan", "task_update", "task_create"];

/**
 * Whether this server itself lets an agent's message, hand-off or @mention make another agent work. An
 * agent may start or stop another one, for work a person asked for. This server can't see a person's
 * request behind such a message, and has no "Undo" for it, so it wakes nobody. That is the only reason: it
 * isn't that agents may never do it. A service that drives an agent hears of the message, a "stop" too, and
 * applies the rule itself (drivenagents.ts).
 */
export const AGENTS_START_AGENTS: boolean = false;

/**
 * Page watches (this server fetches a web address again and again) and app events. They are triggers, so
 * they'd come in through POST and PATCH /api/triggers: triggers.ts refuses to make, change to, turn on or
 * check one, also one that is in the database already.
 */
export const WATCHES: boolean = false;
export const WATCHES_OFF = "Page watches and app events are off on this server.";

/**
 * An agent going on with other work while its approval card waits, and the action running on a yes that
 * comes hours later. Off: the agent waits for the answer, as before 2.3. When its turn is stopped, fails or
 * runs out of time, the card closes with it, so an old yes never runs anything.
 */
export const LATE_YES: boolean = false;

/**
 * Taking an agent's remarks about its steps out of its answer. The web app here doesn't show what is taken
 * out, so nobody would see that text. Off: the answer is everything the agent said, as it said it.
 */
export const SORT_ANSWERS: boolean = false;

/**
 * Keeping a message when its agent could not start, and answering it by itself once the agent runs again,
 * maybe hours or a restart later. Off: the message has failed, the chat says so, and the person asks again.
 */
export const ANSWER_LATER: boolean = false;

/** Deleting, every hour, uploads that no message names after a day. Off: this server deletes no file by itself. */
export const DELETE_OLD_UPLOADS: boolean = false;

/** On Linux, opening the agents' own port on Docker's bridge without being asked. Off: only where CIRCLECHAT_AGENT_LISTEN names it. */
export const AGENT_PORT_BY_ITSELF: boolean = false;

/** Letting an agent keep silent on a message in a group that names nobody. Off: it answers, as before. */
export const MAY_STAY_OUT: boolean = false;

/** The agents' own browser. Off: no setting starts one, and the server builds and loads none of its images. */
export const AGENTS_BROWSER: boolean = false;

/** One stand-in token for the model that stays the same for an agent at every run (Hermes needs that to go on with an old conversation). Off: a new one for each run, as before. */
export const SAME_MODEL_TOKEN: boolean = false;

/** An end date, a one-off time, a zone of its own, a run without a line in the chat, and "the last day of the month". Off: a schedule is five fields, as before. */
export const SCHEDULE_EXTRAS: boolean = false;
export const SCHEDULE_EXTRAS_OFF = "End dates, one-off times, time zones, quiet runs and the last day of the month are off on this server.";

/** Switching a schedule or a webhook off by itself after five failed runs. Off: it stays on until a person turns it off. */
export const PAUSE_AFTER_FAILURES: boolean = false;

/** Handing an agent everything a webhook was sent when its words name no {{field}}. Off: only the fields a person chose reach the agent. */
export const WEBHOOK_BRINGS_ALL: boolean = false;

/** Starting an agent a few minutes before its schedule runs. Off: it starts when there is a message for it. */
export const START_BEFORE_SCHEDULE: boolean = false;

/**
 * New fields of routes that are on. A request that names one is refused and changes nothing, so nobody
 * believes that it did something.
 */
export const OFF_FIELDS: Readonly<Record<string, readonly string[]>> = {
  "PATCH /api/me": ["tz", "revokeKeys"],
  "POST /api/tasks": ["priority", "description"],
  "PATCH /api/tasks/:x": ["priority", "description"],
  "POST /api/triggers": ["tz", "untilTs", "runAt", "quiet", "watch"],
  "PATCH /api/triggers/:x": ["tz", "untilTs", "runAt", "quiet", "watch"],
  "PUT /api/settings": ["publicPagesEnabled", "startersEnabled", "autoApprovalsEnabled", "alwaysAskRules", "resetAlwaysAskRules", "browserEnabled", "browserIdleMin", "browserMax"],
};

const partsOf = (path: string) => path.split("/").filter(Boolean);
const OFF = OFF_ROUTES.map((r) => {
  const [method, path] = r.startsWith("/") ? ["", r] : (r.split(" ") as [string, string]);
  return { method, parts: partsOf(path) };
});

/** Whether an address belongs to a part that is off. */
export function routeOff(url: string, method = "GET"): boolean {
  let parts: string[];
  try {
    parts = partsOf(decodeURIComponent(url.split(/[?#]/)[0]).toLowerCase());
  } catch {
    return true; // an address that can't be read is no address
  }
  const m = method.toUpperCase() === "HEAD" ? "GET" : method.toUpperCase();
  // one method of a path is that path alone, not what is under it: GET /api/tasks/:x leaves /api/tasks/:x/comments
  return OFF.some((o) => (o.method ? o.method === m && o.parts.length === parts.length : o.parts.length <= parts.length) && o.parts.every((x, i) => x === ":x" || x === parts[i]));
}

const FIELDS = Object.entries(OFF_FIELDS).map(([r, fields]) => {
  const [method, path] = r.split(" ") as [string, string];
  return { method, parts: partsOf(path), fields };
});

/** The fields of this route that are off, or none. */
export function fieldsOff(url: string, method: string): readonly string[] {
  const parts = partsOf(url.split(/[?#]/)[0]);
  return FIELDS.find((f) => f.method === method.toUpperCase() && f.parts.length === parts.length && f.parts.every((x, i) => x === ":x" || x === parts[i]))?.fields ?? [];
}

/** Whether one of the gateway's own tools is off. */
export function toolOff(name: string): boolean {
  return !AGENT_TOOLS.includes(name);
}
