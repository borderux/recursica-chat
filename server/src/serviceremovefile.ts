// SPDX-License-Identifier: AGPL-3.0-only
// A person's upload, removed by the service that drives the agent it was sent to. A team may keep a
// file only where its own work keeps it, such as a repo, and not on the chat server too: the service
// removes the upload once it has kept it there, or after a set time, and the chat says so.
//
// - POST /api/service/files/:id/remove { agent, note } → 200 { removed: { id, name, size } }.
//   The file is in a chat the service's agents are in (404 otherwise); the agent is one it drives (403)
//   and in that chat (409); the file is a person's upload on a message (409 for an agent's file or a
//   file on a task alone); the file was sent to that agent: its message @mentions the agent (as the
//   mention resolved when it was sent), or the chat is a direct message with it (403 otherwise, so in
//   a chat with two agents one agent's service can't remove a file sent to the other); note is one
//   line of 1 to 200 characters for people (400).
// - It removes the file as its uploader's own delete does (uploads.ts: the row, the bytes, the text
//   and the PDF's pages), then keeps a marker on the message, under `removedFiles`: the file's id, the
//   note, who removed it and when. Not its name: a name can hold a person's name, and the marker
//   stays. The web app shows "A file was removed" and the note where the file was.
// - Backups already made are untouched: they age out on their own.
//
// GET /api/service/features says removeFiles: true where this route is.
import type { Hono } from "hono";
import type { App } from "./app.ts";
import type { ServiceAccount } from "./serviceaccounts.ts";
import type { ServiceScope } from "./serviceplans.ts";

export const NOTE_MAX = 200;

/** A file removed from a message, as the message's meta keeps it: no name, since a name can hold a person's. */
export interface RemovedFile {
  id: string;
  note: string;
  agentId: string;
  at: number;
}

export function registerServiceRemoveFile(api: Hono<any>, app: App, scope: ServiceScope): void {
  const { db, svc } = app;
  api.post(
    "/api/service/files/:id/remove",
    scope.handled(async (c: any) => {
      let b: any;
      try {
        b = await c.req.json();
      } catch {
        return c.json({ error: "the body must be JSON" }, 400);
      }
      const s = c.get("service") as ServiceAccount;
      const r = db.prepare("SELECT * FROM files WHERE id = ?").get(c.req.param("id")) as any;
      if (!r) return c.json({ error: "no such file" }, 404);
      const chat = scope.chatFor(s, r.chat_id);
      const agent = scope.agentFor(s, b?.agent);
      if (!svc.isMember(chat.id, "agent", agent.id)) return c.json({ error: `@${agent.handle} isn't in that chat` }, 409);
      if (!r.user_id || !r.message_id) return c.json({ error: "only a person's upload on a message can be removed here" }, 409);
      // the file was sent to this agent: a direct message with it, or a message that @mentions it
      const m = svc.message(r.message_id);
      const kind = (db.prepare("SELECT kind FROM chats WHERE id = ?").get(chat.id) as { kind: string } | undefined)?.kind;
      const named = !!m && Object.values(m.mentioned ?? {}).includes(agent.id);
      if (!(kind === "dm" || named)) return c.json({ error: `that file wasn't sent to @${agent.handle}: its message doesn't mention @${agent.handle}, and the chat isn't a direct message with it` }, 403);
      const note = typeof b?.note === "string" ? b.note.trim() : "";
      if (!note || note.length > NOTE_MAX || /[\r\n]/.test(note)) return c.json({ error: `note is one line of 1 to ${NOTE_MAX} characters` }, 400);
      const removed = app.uploads.remove(r.id);
      if (m) {
        const marker: RemovedFile = { id: r.id, note, agentId: agent.id, at: Date.now() };
        svc.updateMessageMeta(m.id, { removedFiles: [...(Array.isArray(m.meta?.removedFiles) ? m.meta.removedFiles : []), marker] });
      }
      return c.json({ removed });
    }),
  );
}
