// SPDX-License-Identifier: AGPL-3.0-only
// The "…" for an agent a service drives. The chat shows an agent's typing bubble on the bus's
// `typing` events, and the agent runtime sends them only around a turn it runs itself
// (agents/runtime.ts). A service (drivenagents.ts) often does the agent's work outside any turn,
// such as reading a person's message with a model of its own, so people saw nothing until the answer
// came. This route lets the service say its agent is working, with the same event.
//
// - POST /api/service/chats/:id/typing { agent, on } → 200 { on }. The chat is one the service's
//   agents are in (404 otherwise), the agent one it drives (403) and in that chat (409); on is true or
//   false (400). True sends `typing` on, unless it is on already; false sends it off, if it was on.
// - On lasts TYPING_MS from the last true: a service that stopped, or forgot, never leaves the bubble
//   up for good. While it works, the service sends true again, at most every TYPING_MS.
// - The web app already takes the bubble down when the agent's message comes, and any agent message,
//   such as the service's own agent message or status message, does that.
//
// - `stop: true` on the event: the agent takes a stop (agentstop.ts), so the bubble has the button too.
// - It goes when the agent's work ends (a status message that is done).
//
// It works with agent voice on or off: it shows only that the agent is working, never any text.
// GET /api/service/features says typing: true where this route is.
import type { Hono } from "hono";
import type { App } from "./app.ts";
import type { ServiceAccount } from "./serviceaccounts.ts";
import type { ServiceScope } from "./serviceplans.ts";
import { noStop } from "./agentstop.ts";

export const TYPING_MS = 45_000;

/** Each server's bubbles that are on, by chat and agent. */
const shown = new WeakMap<App, Map<string, unknown>>();

/** Whether an agent's bubble is on in any chat. */
export const typesNow = (app: App, agentId: string): boolean => [...(shown.get(app)?.keys() ?? [])].some((k) => k.endsWith(`\n${agentId}`));

/** A person stopped the agent's last work here, and nobody has written since: what its service still winds down shows nowhere. */
function stoppedLast(app: App, chatId: string, agentId: string): boolean {
  const m = app.db.prepare("SELECT ts, meta FROM messages WHERE chat_id = ? AND author_id = ? AND kind = 'status' ORDER BY ts DESC LIMIT 1").get(chatId, agentId) as any;
  if (!m || JSON.parse(m.meta || "{}").stopped !== true) return false;
  return !app.db.prepare("SELECT 1 FROM messages WHERE chat_id = ? AND author_type = 'user' AND ts > ? LIMIT 1").get(chatId, m.ts);
}

/** GET /api/chats/:id/typing → { typing: [{ agentId, stop? }] }: the bubbles that are on, for a page opened later. */
export function registerTypingPeople(api: Hono<any>, app: App, can: { seesChat: (u: any, chatId: string) => boolean }): void {
  api.get("/api/chats/:id/typing", (c) => {
    const id = c.req.param("id");
    if (!can.seesChat(c.get("user"), id)) return c.json({ error: "no such chat" }, 404);
    const agents = [...(shown.get(app)?.keys() ?? [])].map((k) => k.split("\n")).filter(([chat]) => chat === id).map(([, a]) => a);
    return c.json({ typing: agents.map((agentId) => ({ agentId, ...(noStop(app.db, agentId) ? {} : { stop: true }) })) });
  });
}

/** The route, and a timer for each bubble that is on, which turns it off (unref'd: it never holds the server open). */
export function registerServiceTyping(api: Hono<any>, app: App, scope: ServiceScope, ms = TYPING_MS): void {
  const { svc, bus } = app;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  shown.set(app, timers);
  const off = (chatId: string, agentId: string) => {
    const key = `${chatId}\n${agentId}`;
    const t = timers.get(key);
    if (!t) return;
    clearTimeout(t);
    timers.delete(key);
    bus.emitEvent({ type: "typing", chatId, agentId, on: false });
  };
  const on = (chatId: string, agentId: string) => {
    const key = `${chatId}\n${agentId}`;
    const t = timers.get(key);
    if (t) clearTimeout(t);
    else if (stoppedLast(app, chatId, agentId)) return;
    else bus.emitEvent({ type: "typing", chatId, agentId, on: true, ...(noStop(app.db, agentId) ? {} : { stop: true }) });
    const next = setTimeout(() => off(chatId, agentId), ms);
    next.unref?.();
    timers.set(key, next);
  };

  // its work ended: so does the bubble, also when the service forgot it
  bus.onEvent((e: any) => {
    if (e.type === "message_updated" && e.message?.kind === "status" && e.message.meta?.done === true) off(e.chatId, e.message.authorId);
  });

  api.post(
    "/api/service/chats/:id/typing",
    scope.handled(async (c: any) => {
      let b: any;
      try {
        b = await c.req.json();
      } catch {
        return c.json({ error: "the body must be JSON" }, 400);
      }
      const s = c.get("service") as ServiceAccount;
      const chat = scope.chatFor(s, c.req.param("id"));
      const agent = scope.agentFor(s, b?.agent);
      if (!svc.isMember(chat.id, "agent", agent.id)) return c.json({ error: `@${agent.handle} isn't in that chat` }, 409);
      if (typeof b?.on !== "boolean") return c.json({ error: "on is true or false" }, 400);
      if (b.on) on(chat.id, agent.id);
      else off(chat.id, agent.id);
      return c.json({ on: b.on });
    }),
  );
}
