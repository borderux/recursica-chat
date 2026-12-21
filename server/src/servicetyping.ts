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
// It works with agent voice on or off: it shows only that the agent is working, never any text.
// GET /api/service/features says typing: true where this route is.
import type { Hono } from "hono";
import type { App } from "./app.ts";
import type { ServiceAccount } from "./serviceaccounts.ts";
import type { ServiceScope } from "./serviceplans.ts";

export const TYPING_MS = 45_000;

/** The route, and a timer for each bubble that is on, which turns it off (unref'd: it never holds the server open). */
export function registerServiceTyping(api: Hono<any>, app: App, scope: ServiceScope, ms = TYPING_MS): void {
  const { svc, bus } = app;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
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
    else bus.emitEvent({ type: "typing", chatId, agentId, on: true });
    const next = setTimeout(() => off(chatId, agentId), ms);
    next.unref?.();
    timers.set(key, next);
  };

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
