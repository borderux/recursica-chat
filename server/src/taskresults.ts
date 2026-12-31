// SPDX-License-Identifier: AGPL-3.0-only
// What a task made, as links with plain names: at the top of the task's window (web/src/ui/taskresults.tsx), and
// behind its step in its agent's work bubble.
//
// - PUT /api/service/tasks/:id/results { results: [{ name, url? | file?, newest? | newestFile?, picture? }] }, for a task of an agent
//   the service drives: the whole list each time, in the order to show, 0 to MAX_RESULTS. It may be sent while the
//   task is worked on and after it's done. 200 { task }. The same list again changes nothing and sends no event.
// - `name`: one line of 1 to MAX_NAME characters. One of `url`, an https address of the exact version, and `file`, a
//   file on this task (an address only from this server's list, resultaddresses.ts); neither when it's only a `picture`. `newest`: an https address of a newer version, shown as "Newest version".
//   `newestFile`: the same for a file on this task, such as a later drawing; one of the two. Once it's gone, only that link is.
//   `picture`: a PNG or JPEG on this task, which opens large.
// - The task carries `results` in every route and event, and no such field without any. A picture that is gone is left
//   out, and a result whose file is gone too.
// - Storage: a table of its own, not upstream's tasks. GET /api/service/features: taskResults, pictureResults and resultNewestFile, always true.
import type { Hono } from "hono";
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { now } from "./db.ts";
import { addressRefusal } from "./resultaddresses.ts";
import { drivenAgents } from "./serviceaccounts.ts";

export const MAX_RESULTS = 40;
export const MAX_NAME = 60;
export const MAX_URL = 2000;

export interface TaskResult {
  name: string;
  url?: string;
  file?: string;
  newest?: string;
  newestFile?: string;
  picture?: string;
}

class Refusal extends Error {}
const refuse = (why: string): never => {
  throw new Refusal(why);
};

const ready = new WeakSet<object>();
function table(db: DB): void {
  if (ready.has(db)) return;
  db.exec("CREATE TABLE IF NOT EXISTS task_results (task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE, results TEXT NOT NULL);");
  ready.add(db);
}

/** The name of a file on this task, or undefined. */
const fileOn = (db: DB, taskId: string, file: string) => (db.prepare("SELECT name FROM files WHERE id = ? AND task_id = ?").get(file, taskId) as { name: string } | undefined)?.name;
const isPicture = (name: string | undefined) => /\.(png|jpe?g)$/i.test(name ?? "");

function httpsUrl(v: unknown, what: string): string {
  if (typeof v !== "string" || v.length > MAX_URL) refuse(`${what} must be an https address of at most ${MAX_URL} characters`);
  let u: URL | undefined;
  try {
    u = new URL(v as string);
  } catch {
    refuse(`${what} isn't an address`);
  }
  if (u!.protocol !== "https:") refuse(`${what} must start with https://`);
  if (u!.username || u!.password) refuse(`${what} can't hold a name or a password`);
  const why = addressRefusal(u!.href);
  if (why) refuse(`${what}: ${why}`);
  return u!.href;
}

/** The results from a request, checked. Throws with the reason. */
export function parseResults(db: DB, taskId: string, raw: unknown): TaskResult[] {
  if (!Array.isArray(raw) || raw.length > MAX_RESULTS) refuse(`results must be a list of 0 to ${MAX_RESULTS}`);
  return (raw as unknown[]).map((x, i) => {
    const at = `result ${i + 1}`;
    if (typeof x !== "object" || x === null || Array.isArray(x)) refuse(`${at} must be { name, url or file, newest or newestFile?, picture? }`);
    const r = Object.fromEntries(Object.entries(x as object).filter(([, v]) => v !== undefined && v !== null)) as Record<string, unknown>;
    const other = Object.keys(r).find((k) => !["name", "url", "file", "newest", "newestFile", "picture"].includes(k));
    if (other) refuse(`${at} has ${other}: it takes name, url or file, newest or newestFile, and picture only`);
    const name = typeof r.name === "string" ? r.name.replace(/\s+/g, " ").trim() : "";
    if (!name || name.length > MAX_NAME) refuse(`${at}: name must be one line of 1 to ${MAX_NAME} characters`);
    if (r.url === undefined && r.file === undefined ? r.picture === undefined : r.url !== undefined && r.file !== undefined) refuse(`${at} takes a url or a file, one of the two, or only a picture`);
    if (r.file !== undefined && (typeof r.file !== "string" || !fileOn(db, taskId, r.file))) refuse(`${at}: file must be a file on this task`);
    if (r.newest !== undefined && r.newestFile !== undefined) refuse(`${at} takes newest or newestFile, not both`);
    if (r.newestFile !== undefined && (typeof r.newestFile !== "string" || !fileOn(db, taskId, r.newestFile))) refuse(`${at}: newestFile must be a file on this task`);
    if (r.picture !== undefined && (typeof r.picture !== "string" || !isPicture(fileOn(db, taskId, r.picture)))) refuse(`${at}: picture must be a PNG or JPEG on this task`);
    return {
      name,
      ...(r.url === undefined ? {} : { url: httpsUrl(r.url, `${at}: url`) }),
      ...(r.file === undefined ? {} : { file: r.file as string }),
      ...(r.newest === undefined ? {} : { newest: httpsUrl(r.newest, `${at}: newest`) }),
      ...(r.newestFile === undefined ? {} : { newestFile: r.newestFile as string }),
      ...(r.picture === undefined ? {} : { picture: r.picture as string }),
    };
  });
}

const stored = (db: DB, taskId: string): string => {
  table(db);
  return (db.prepare("SELECT results FROM task_results WHERE task_id = ?").get(taskId) as { results: string } | undefined)?.results ?? "";
};

/** A task's `results` field, without what is gone; nothing while there are none. */
export function resultsField(db: DB, taskId: string): { results?: TaskResult[] } {
  const raw = stored(db, taskId);
  if (!raw) return {};
  const results = (JSON.parse(raw) as TaskResult[])
    .filter((r) => !r.file || fileOn(db, taskId, r.file))
    .map(({ url, newest, ...r }) => ({ ...r, ...(url && !addressRefusal(url) ? { url } : {}), ...(newest && !addressRefusal(newest) ? { newest } : {}) }) as TaskResult)
    .map(({ newestFile, ...r }) => (newestFile && fileOn(db, taskId, newestFile) ? { ...r, newestFile } : r))
    .map(({ picture, ...r }) => (picture && fileOn(db, taskId, picture) ? { ...r, picture } : r))
    .filter((r) => r.url || r.file || "picture" in r);
  return results.length ? { results } : {};
}

/** Stores a task's results. Returns whether they changed. */
export function writeResults(db: DB, taskId: string, results: TaskResult[]): boolean {
  const next = results.length ? JSON.stringify(results) : "";
  if (stored(db, taskId) === next) return false;
  if (next) db.prepare("INSERT INTO task_results(task_id, results) VALUES(?, ?) ON CONFLICT(task_id) DO UPDATE SET results = excluded.results").run(taskId, next);
  else db.prepare("DELETE FROM task_results WHERE task_id = ?").run(taskId);
  return true;
}

/** PUT /api/service/tasks/:id/results (drivenagents.ts registers it with the service's routes). */
export function registerServiceTaskResults(api: Hono<any>, app: App, chatIds: (serviceId: string) => Set<string>): void {
  const { db, svc } = app;
  api.put("/api/service/tasks/:id/results", async (c) => {
    const b = await c.req.json().catch(() => undefined);
    const s = c.get("service") as { id: string; name: string };
    const t = svc.task(c.req.param("id"));
    if (!t || t.archivedAt || !chatIds(s.id).has(t.chatId)) return c.json({ error: "no such task" }, 404);
    // whose task it is, by the same rule as a service's comment
    if (!drivenAgents(db, s.id).some((a) => a.id === (t.assigneeType === "agent" ? t.assigneeId : "") || a.id === t.createdBy)) return c.json({ error: `${s.name} may give results only to the tasks of the agents it drives` }, 403);
    let changed: boolean;
    try {
      changed = writeResults(db, t.id, parseResults(db, t.id, b?.results));
    } catch (e) {
      if (e instanceof Refusal) return c.json({ error: e.message }, 400);
      throw e;
    }
    if (!changed) return c.json({ task: t });
    db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(now(), t.id);
    const task = svc.task(t.id);
    svc.bus.emitEvent({ type: "task", chatId: task.chatId, task });
    return c.json({ task });
  });
}
