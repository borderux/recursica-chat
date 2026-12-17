// SPDX-License-Identifier: AGPL-3.0-only
// A chat's story: its agents' status messages (agentvoice.ts), oldest first, for the web app's Story
// panel (web/src/ui/storypanel.tsx). The chat itself loads only its latest messages, so the panel asks
// for every status message here.
//
// - GET /api/chats/:id/status-messages → 200 { messages, more }. A person's route, checked exactly as
//   GET /api/chats/:id/messages is (api.ts's canSee: 404 for no such chat, 403 for a chat they aren't
//   in, unless it's an agents-only chat). messages are the chat's `status` messages as stored, in the
//   order they were posted, each with its current line and helpers (a status message changes in place;
//   the web app keeps up through `message_updated`). Never a quiet line (agentvoice.ts's NOT_QUIET),
//   which is for services, not people. At most MAX_STORY, the latest ones; more says some older ones
//   were left out. 404 { error: "agent voice is off" } while CIRCLECHAT_AGENT_VOICE=off: the chat shows
//   no status messages as the agent's then, and the web app shows no Story button.
import type { Hono } from "hono";
import type { App } from "./app.ts";
import { rowToMessage } from "./services.ts";
import { agentVoice, NOT_QUIET, VOICE_OFF } from "./agentvoice.ts";

export const MAX_STORY = 500;

/** A chat's status messages, oldest first, with those that ended as the agent's answer (agentvoice.ts): the latest `limit`, and whether older ones were left out. */
export function storyOf(app: App, chatId: string, limit = MAX_STORY) {
  const rows = app.db
    .prepare(`SELECT * FROM messages WHERE chat_id = ? AND (kind = 'status' OR (kind = 'text' AND json_extract(meta, '$.answer') = 1)) AND ${NOT_QUIET} ORDER BY ts DESC, rowid DESC LIMIT ?`)
    .all(chatId, limit + 1) as any[];
  const more = rows.length > limit;
  return { messages: rows.slice(0, limit).reverse().map(rowToMessage), more };
}

/** The person's route. Called from api.ts after the session check, with its canSee for a chat's messages. */
export function registerChatStory(api: Hono<any>, app: App, canSee: (u: any, chatId: string) => { id: string }): void {
  api.get("/api/chats/:id/status-messages", (c) => {
    if (!agentVoice()) return c.json({ error: VOICE_OFF }, 404);
    const chat = canSee(c.get("user"), c.req.param("id"));
    return c.json(storyOf(app, chat.id));
  });
}
