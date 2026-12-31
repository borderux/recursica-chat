// SPDX-License-Identifier: AGPL-3.0-only
// Agent voice (server/src/agentvoice.ts): the agents a service drives speak in the chat as themselves.
// This file holds the setting as the app booted with it and what each message becomes; the drawing is
// in ui/agentvoice.tsx.
//
// With it on:
// - a `status` message is the agent's own: its line, then a row per helper, with Stop while the
//   helper runs or waits; a helper's name opens its card on the board when it names one (taskId), else
//   links to its url; with both, the url is a small link after the name; any http(s) address in its line
//   is a link;
// - the plan card a status message names (meta.planId) is hidden in the chat: the board keeps its tasks;
// - a service's note that names an agent (meta.agent) is shown as that agent, small, also once the
//   agent has another handle (the message's `mentioned`);
// - the server's "hasn't picked this one up yet" note is the agent's, in the first person;
// - a quiet line (meta.quiet), a service's note or an agent's hand-off for other services, is hidden,
//   and sends no notification (store.tsx).
// With it off, or on an older server that doesn't say, every one of them shows as before.

import { boardUrl, NO_FILTERS } from "./board.ts";
import type { RowStep } from "./rowsteps.ts";
import { withoutMinutes, type WorkClock } from "./workclock.ts";

export type HelperState = "running" | "waiting" | "done" | "failed" | "stopped";
export interface StatusHelper {
  id: string;
  name: string;
  line: string;
  state: HelperState;
  taskId?: string;
  /** The task whose results belong here, for a row without a taskId. */
  resultsOf?: string;
  url?: string;
  /** The row it's a line under. */
  under?: string;
  /** A page's number, as in the list of pages. */
  number?: string;
  /** Stopped, and it can go on. */
  paused?: true;
  /** What its agent does for it, one after the other (rowsteps.ts). */
  steps?: RowStep[];
  request?: "stop" | "background";
  /** How long it has worked (server/src/workclock.ts). */
  clock?: WorkClock;
}

let voice = true;
/** Set once at boot, from GET /api/state's agentVoice (absent on an older server: off). */
export const setAgentVoice = (on: boolean | undefined) => {
  voice = on === true;
};
/** Whether agent voice is on on this server. */
export const agentVoiceOn = () => voice;

/** The first-person line for the server's note about a request nobody has picked up. */
export const WAITING_LINE = "I haven't picked this up yet. My service isn't answering.";

/** Whether a message is a quiet line, for services only: a service's note or an agent's hand-off with meta.quiet. */
export const quietLine = (m: { kind: string; meta: Record<string, any> }, on = voice) =>
  on && (m.kind === "service" || m.kind === "text") && m.meta?.quiet === true;

/** What a status message shows: its line and a row per helper. */
export function statusView(meta: Record<string, any> | undefined): { line: string; done: boolean; rows: StatusHelper[] } {
  const helpers: StatusHelper[] = Array.isArray(meta?.helpers) ? meta!.helpers : [];
  return {
    line: meta?.answered === true ? GOES_ON : withoutMinutes(String(meta?.line ?? "")),
    done: meta?.done === true,
    rows: helpers.map((h) => (h.line ? { ...h, line: withoutMinutes(h.line) } : h)),
  };
}

/**
 * The step that comes next, once one has ended and the agent hasn't begun another: "" while one runs, while the
 * work waits for a person, and when nothing is left. `asks`: a card of the agent waits for an answer.
 */
export function nextStep(meta: Record<string, any>, asks: boolean): string {
  if (!meta.clock || meta.clock.since || meta.clock.silent || meta.done === true || meta.waiting === true || meta.held || meta.answered || meta.parked || asks) return "";
  const { rows } = statusView(meta);
  if (rows.some((r) => r.state === "running") || !rows.some((r) => r.state === "done")) return "";
  return rows.find((r) => r.state === "waiting")?.name ?? "";
}

/**
 * A status line as it shows: while the work goes on, it ends in an ellipsis in place of its full stop
 * ("I'm waiting for a person to approve the map…", never "map.…"); a line that ends in ?, ! or … keeps
 * its own mark and gets none. Done, it shows as written.
 */
export function shownLine(line: string, done: boolean): { text: string; ellipsis: boolean } {
  if (done) return { text: line, ellipsis: false };
  const text = line.replace(/\.\s*$/, "");
  return { text, ellipsis: text !== "" && !/[?!…:]\s*$/.test(text) };
}

/** Whether a helper's row offers Stop: while it runs or waits, the message isn't done and no stop is asked. */
export const helperControls = (h: Pick<StatusHelper, "state" | "request">, done: boolean) => !done && (h.state === "running" || h.state === "waiting") && h.request !== "stop";

/** A helper's card on the board, to open from its name: the address of the task its row stands for, else none. */
export const helperCard = (h: Pick<StatusHelper, "taskId">): string | undefined =>
  typeof h.taskId === "string" && h.taskId.trim() ? boardUrl({ ...NO_FILTERS, allDone: false }, h.taskId.trim()) : undefined;

/** A helper's url: an https address, else none. Its name links to it when the row has no card. */
export const helperHref = (h: Pick<StatusHelper, "url">): string | undefined => (webAddress(h.url, ["https:"]) ? h.url : undefined);

const webAddress = (s: unknown, protocols = ["https:", "http:"]) => {
  if (typeof s !== "string") return false;
  try {
    return protocols.includes(new URL(s).protocol);
  } catch {
    return false;
  }
};

/** A row's line in parts, for links: each http(s) address is { text, url }, the text between is { text }. Trailing punctuation isn't part of an address. */
export function linkParts(text: string): { text: string; url?: string }[] {
  const out: { text: string; url?: string }[] = [];
  let at = 0;
  for (const m of text.matchAll(/https?:\/\/[^\s<>"]+/gi)) {
    const url = m[0].replace(/[.,;:!?'")\]}]+$/, "");
    if (!webAddress(url)) continue;
    if (m.index! > at) out.push({ text: text.slice(at, m.index) });
    out.push({ text: url, url });
    at = m.index! + url.length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

/** The word for a helper's state in its row. */
export const helperStateLabel = (h: Pick<StatusHelper, "state" | "request" | "clock" | "paused">): string =>
  h.request === "stop" && (h.state === "running" || h.state === "waiting") ? "stopping" : h.state === "running" ? (pausedRow(h) ? "paused" : "working") : h.state === "waiting" ? "next" : h.state === "stopped" && h.paused ? "paused" : h.state;
/** What a status message offers about stopping its work: the button, that it was asked for, or nothing. */
export function stopOf(meta: Record<string, any>): "stop" | "stopping" | "" {
  const v = statusView(meta);
  if (v.done || meta.parked) return "";
  const can = v.rows.filter((h) => helperControls(h, false));
  if (meta.stop || (v.rows.some((h) => h.request === "stop") && !can.some((h) => h.state === "running"))) return "stopping";
  // from the first second, also before it names a step
  return meta.wholeStop === true || can.length || !v.rows.length ? "stop" : "";
}

/** Where a work's stop is: a button while it runs, an entry in its menu that ends it while it waits for a person or its agent is silent; that it was asked for, or said to its agent; or none. */
export function stopPlace(meta: Record<string, any>): "button" | "menu" | "asked" | "sent" | null {
  if (meta.noStop === true) return null;
  if (meta.stopSent && !meta.stopSent.heard && meta.done !== true) return "sent";
  const state = stopOf(meta);
  if (state !== "stop") return state ? "asked" : null;
  // a server without clocks says nothing about waiting: the button, as before
  return !meta.clock || meta.clock.since ? "button" : "menu";
}

/** Asked to stop, and it hasn't yet: no clock counts on. Not once nobody hears its agent: that shows then. */
export const stopping = (meta: Record<string, any> | undefined): boolean => !meta?.clock?.silent && ["asked", "sent"].includes(stopPlace(meta ?? {}) ?? "");
export const STOPPING = "Stopping…";
/**
 * What stopped work says: its line, and the word beside it unless the line ends with that word already ("Stopped",
 * "Design stopped"). `winds`: its service still works on it.
 */
export function stoppedWords(line: string, winds: boolean): { line: string; mark: string } {
  const mark = winds ? STOPPING : "Stopped";
  const said = /^(.*?)\s*\bstopped\W*$/i.exec(line.trim());
  if (!said) return { line, mark };
  return said[1] ? { line: winds ? said[1] : line, mark: winds ? STOPPING : "" } : { line: mark, mark: "" };
}

/** A step that began and doesn't run now, such as while its agent waits for an answer. */
export const pausedRow = (h: Pick<StatusHelper, "state" | "clock">): boolean => h.state === "running" && !!h.clock && h.clock.since === null;
/** In place of the line of an agent that waited, from a person's answer until its next line (server/src/agentvoice.ts answeredIn). */
export const GOES_ON = "Going on after the answer.";

/** A status message that ended as the agent's answer: an agent's text message that keeps its status (server/src/agentvoice.ts). */
export const answered = (m: { kind: string; meta?: Record<string, any> }): boolean => m.kind === "text" && m.meta?.answer === true;

/** The rows an answer keeps from its status message, shown under its text; none for any other message. */
export const answerRows = (m: { kind: string; meta?: Record<string, any> }): StatusHelper[] => (answered(m) ? statusView(m.meta).rows : []);

/** Rows with the lines under each of them right after it. */
export function inRows(rows: StatusHelper[]): StatusHelper[] {
  const known = new Set(rows.map((r) => r.id));
  return rows.filter((r) => !r.under || !known.has(r.under)).flatMap((r) => [r, ...rows.filter((x) => x.under === r.id && x !== r)]);
}

/** The plans whose cards a status message stands in for, or an answer that was one: the one it names, and those with a task it has a row for. */
export function plansShownAsStatus(msgs: { kind: string; meta: Record<string, any> }[], on = voice): Set<string> {
  const out = new Set<string>();
  if (!on) return out;
  const rows = new Set(msgs.filter((m) => m.kind === "status" || answered(m)).flatMap((m) => statusView(m.meta).rows.map((h) => h.taskId).filter(Boolean)));
  for (const m of msgs) if (m.kind === "plan" && Array.isArray(m.meta?.steps) && m.meta.steps.some((s: any) => rows.has(s?.id)) && m.meta.planId) out.add(String(m.meta.planId));
  for (const m of msgs) if ((m.kind === "status" || answered(m)) && typeof m.meta?.planId === "string" && m.meta.planId) out.add(m.meta.planId);
  return out;
}

export type Voiced = { as: "status" } | { as: "note"; agent: string; text: string } | { as: "hidden" } | null;

/** What a message becomes with agent voice: a status message, an agent's note, hidden, or null for as before. */
export function voiceOf(m: { kind: string; body: string; meta: Record<string, any>; mentioned?: Record<string, string> }, statusPlans: Set<string>, on = voice): Voiced {
  if (!on) return null;
  if (quietLine(m, on)) return { as: "hidden" };
  const kind: string = m.kind;
  const agent = m.mentioned?.[m.meta?.agent] ?? m.meta?.agent; // its id, or its handle
  if (kind === "status") return { as: "status" };
  if (kind === "plan" && statusPlans.has(String(m.meta?.planId ?? ""))) return { as: "hidden" };
  if (kind === "service" && typeof agent === "string" && agent) return { as: "note", agent, text: m.body };
  if (kind === "system" && m.meta?.reason === "service_waiting" && typeof agent === "string" && agent) return { as: "note", agent, text: WAITING_LINE };
  return null;
}
