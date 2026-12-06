// SPDX-License-Identifier: AGPL-3.0-only
// Agent voice (server/src/agentvoice.ts): the agents a service drives speak in the chat as themselves.
// This file holds the setting as the app booted with it and what each message becomes; the drawing is
// in ui/agentvoice.tsx.
//
// With it on:
// - a `status` message is the agent's own: its line, then a row per helper that isn't in the
//   background, with Stop and Background while the helper runs or waits; the backgrounded ones
//   collapse into "N in the background";
// - the plan card a status message names (meta.planId) is hidden in the chat: the board keeps its tasks;
// - a service's note that names an agent (meta.agent) is shown as that agent, small;
// - the server's "hasn't picked this one up yet" note is the agent's, in the first person;
// - a quiet line (meta.quiet), a service's note or an agent's hand-off for other services, is hidden,
//   and sends no notification (store.tsx).
// With it off, or on an older server that doesn't say, every one of them shows as before.

export type HelperState = "running" | "waiting" | "done" | "failed" | "stopped";
export interface StatusHelper {
  id: string;
  name: string;
  line: string;
  state: HelperState;
  taskId?: string;
  request?: "stop" | "background";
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

/** What a status message shows: its line, the helpers in rows, and how many are in the background. */
export function statusView(meta: Record<string, any> | undefined): { line: string; done: boolean; rows: StatusHelper[]; background: number } {
  const helpers: StatusHelper[] = Array.isArray(meta?.helpers) ? meta!.helpers : [];
  return {
    line: String(meta?.line ?? ""),
    done: meta?.done === true,
    rows: helpers.filter((h) => h.request !== "background"),
    background: helpers.filter((h) => h.request === "background").length,
  };
}

/** Whether a helper's row offers Stop and Background: while it runs or waits, the message isn't done and no stop is asked. */
export const helperControls = (h: Pick<StatusHelper, "state" | "request">, done: boolean) => !done && (h.state === "running" || h.state === "waiting") && h.request !== "stop";

/** The word for a helper's state in its row. */
export const helperStateLabel = (h: Pick<StatusHelper, "state" | "request">): string =>
  h.request === "stop" && (h.state === "running" || h.state === "waiting") ? "stopping" : h.state === "running" ? "working" : h.state;

/** "1 in the background", "3 in the background". */
export const backgroundLine = (n: number) => `${n} in the background`;

/** The plans whose cards a status message stands in for. */
export function plansShownAsStatus(msgs: { kind: string; meta: Record<string, any> }[], on = voice): Set<string> {
  const out = new Set<string>();
  if (!on) return out;
  for (const m of msgs) if (m.kind === "status" && typeof m.meta?.planId === "string" && m.meta.planId) out.add(m.meta.planId);
  return out;
}

export type Voiced = { as: "status" } | { as: "note"; agent: string; text: string } | { as: "hidden" } | null;

/** What a message becomes with agent voice: a status message, an agent's note, hidden, or null for as before. */
export function voiceOf(m: { kind: string; body: string; meta: Record<string, any> }, statusPlans: Set<string>, on = voice): Voiced {
  if (!on) return null;
  if (quietLine(m, on)) return { as: "hidden" };
  const kind: string = m.kind;
  if (kind === "status") return { as: "status" };
  if (kind === "plan" && statusPlans.has(String(m.meta?.planId ?? ""))) return { as: "hidden" };
  if (kind === "service" && typeof m.meta?.agent === "string" && m.meta.agent) return { as: "note", agent: m.meta.agent, text: m.body };
  if (kind === "system" && m.meta?.reason === "service_waiting" && typeof m.meta?.agent === "string" && m.meta.agent) return { as: "note", agent: m.meta.agent, text: WAITING_LINE };
  return null;
}
