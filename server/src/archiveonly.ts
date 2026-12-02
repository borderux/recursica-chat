// SPDX-License-Identifier: AGPL-3.0-only
// CIRCLECHAT_ARCHIVE_ONLY=1: the server deletes nothing that people or agents wrote or uploaded.
// Off by default. With it on, each way to delete such a thing refuses with 403 and says what to do
// instead:
//
//   DELETE /api/files/:id                  a person's upload (uploads.ts)
//   DELETE /api/service/files/:id          a file an agent attached to a task (drivenagents.ts)
//   DELETE /api/tasks/:id/comments/:cid    a task comment: its text would be cleared (taskcomments.ts)
//   POST   /api/workspace/delete           the whole workspace (hosting.ts eraseWorkspace)
//   cli.ts delete-person                   a person's account (deleteperson.ts): deactivate them instead
//
// What still works: archiving a chat or a task (archive.ts), removing an agent (DELETE
// /api/agents/:id already archives it), deactivating a person (deactivate.ts), ending sessions, the
// export, and removing a setting: a connection, an MCP server, a trigger, a provider or a bridge.
//
// The setting is "1" (on), or "0" or unset (off). Any other value stops the server at start, so a
// mistyped value never leaves deleting on.
import type { Hono } from "hono";

export function archiveOnly(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.CIRCLECHAT_ARCHIVE_ONLY ?? "").trim();
  if (raw === "" || raw === "0") return false;
  if (raw === "1") return true;
  throw new Error(`CIRCLECHAT_ARCHIVE_ONLY: "${raw}" isn't 1 or 0`);
}

const ARCHIVE = "Nothing is deleted on this server (CIRCLECHAT_ARCHIVE_ONLY).";

/** Each refused route: its method, its path, and what to do instead. */
export const REFUSED_ROUTES: { method: string; path: RegExp; instead: string }[] = [
  { method: "DELETE", path: /^\/api\/files\/[^/]+$/, instead: "Archive the chat to put its files away." },
  { method: "DELETE", path: /^\/api\/service\/files\/[^/]+$/, instead: "Archive the task to put its files away." },
  { method: "DELETE", path: /^\/api\/tasks\/[^/]+\/comments\/[^/]+$/, instead: "Add a comment that corrects it, or archive the task." },
  { method: "POST", path: /^\/api\/workspace\/delete$/, instead: "Export the workspace, and archive its chats and tasks." },
];

/** The refusal for a request, or null when the request may go on. */
export function archiveOnlyRefusal(method: string, path: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!archiveOnly(env)) return null;
  const hit = REFUSED_ROUTES.find((r) => r.method === method.toUpperCase() && r.path.test(path.replace(/\/+$/, "")));
  return hit ? `${ARCHIVE} ${hit.instead}` : null;
}

/** The refusal for deleting a person's account, or null. */
export function deletePersonRefusal(env: NodeJS.ProcessEnv = process.env): string | null {
  return archiveOnly(env) ? `${ARCHIVE} Deactivate the person instead: their messages stay, attributed to them.` : null;
}

/**
 * Refuses the deleting routes. Registered before every route, the service routes included, so it
 * answers before any route's own checks. Reads the setting once, at start.
 */
export function registerArchiveOnly(api: Hono<any>, env: NodeJS.ProcessEnv = process.env): void {
  if (!archiveOnly(env)) return;
  api.use("/api/*", async (c, next) => {
    const refused = archiveOnlyRefusal(c.req.method, c.req.path, env);
    if (refused) return c.json({ error: refused }, 403);
    await next();
  });
}
