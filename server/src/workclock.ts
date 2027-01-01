// SPDX-License-Identifier: AGPL-3.0-only
// How long an agent has worked: a clock on each task and on each status message (agentvoice.ts) of an
// agent a service drives (drivenagents.ts). The server keeps it by its own time and the web app counts
// the seconds (web/src/workclock.ts), so nothing is sent every second and a reload shows the same time.
//
// - A clock is { worked, since, silent? }, in milliseconds. `worked`: the time counted so far. `since`:
//   when the running stretch began, null while it doesn't run. `silent`: it stopped by itself then,
//   because nothing was heard from the agent any more.
// - A task's clock runs while its status is "working". Any other status stops it, and "working" again goes
//   on from the time it had. "working" sent twice changes nothing. A task that was done or cancelled and is
//   worked on again starts from zero. A trigger on tasks.status keeps it (table work_clock), so every
//   way to change a status counts. The task's JSON has it as `work`.
// - A row of a status message with a taskId takes its task's clock, with the time of every task it named since it
//   is there: a step that several cards work on shows all their time, also what a card had counted before it started
//   from zero again. A row without a taskId runs while its state is "running". The message's own clock runs while the
//   message isn't done, doesn't say `waiting`, and a row of it runs, or it has no rows. These live in the message's meta: `clock`, and `clock` on each row.
// - A message posted before this file has none, and gets one with its next change.
//
// Signs of life. A clock must never count on after the agent's program ended.
// - POST /api/service/alive { tasks: [taskId], statuses: [messageId] } → { ok: true }: the work of the
//   service's agents that runs right now. The service sends it every 20 seconds, with empty lists when
//   nothing runs. An id that isn't its agents' is skipped.
// - From its first call on, until its socket opens anew, a clock whose task or message isn't in the lists for
//   SILENT_MS stops at its last sign. A row's or a message's sign is the message's, or that of a task it runs.
// - A task its service doesn't name, while the service itself signs, is only not at work right now: its clock
//   stands still with `turn`, and nothing says that its agent is gone. It's silent once the service is.
// - A service that never calls it, from before this file, is heard while its socket is open.
// - An agent that left the chat isn't heard.
// - The next sign, or a new change, lets the clock go on without the gap.
// - GET /api/service/features says workClock: true.
//
// Where a status message stands. While it isn't done it shows last in the chat (web/src/worklast.ts). When it
// ends, settle() moves it to that moment: `ts` is then the end, and meta.startedAt when it was posted. So
// it stays there for everybody, also after a reload. One that was silent for PARK_MS counts as stopped and
// settles the same way (meta.parked). If its agent comes back after that, a copy stays there, and the
// message itself goes on, last in the chat again.
import type { Hono } from "hono";
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { now } from "./db.ts";
import type { ServiceAccount } from "./serviceaccounts.ts";
import { driverOf } from "./serviceaccounts.ts";

/** This long without a sign, and a clock stops at the last one. */
export const SILENT_MS = 60_000;
/** This long silent, and the work counts as stopped. */
export const PARK_MS = 10 * 60_000;
export const LOOK_MS = 10_000;
/** This long without a word from an agent told in the longer words (STOP_WORDS.pauseOne), and Stop is a button again. */
export const STOP_WAITS_MS = 3 * 60_000;
const MAX_SIGNS = 200;

export interface WorkClock {
  worked: number;
  since: number | null;
  silent?: number;
  /** A task at "working" that its service, which is there, doesn't work on right now. */
  turn?: true;
}

const at = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";
const RUNS = `CREATE TRIGGER IF NOT EXISTS work_clock_runs AFTER UPDATE OF status ON tasks WHEN NEW.status = 'working' AND NEW.assignee_type = 'agent' BEGIN
      INSERT OR IGNORE INTO work_clock(task_id) VALUES (NEW.id);
      UPDATE work_clock SET earlier = earlier + worked, worked = 0 WHERE task_id = NEW.id AND OLD.status IN ('done', 'cancelled');
      UPDATE work_clock SET since = ${at}, silent = NULL WHERE task_id = NEW.id AND since IS NULL AND held IS NULL;
    END;`;

const ready = new WeakSet<object>();
export function workClockTable(db: DB): void {
  if (ready.has(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS work_clock (
      task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
      worked INTEGER NOT NULL DEFAULT 0, since INTEGER, silent INTEGER, held INTEGER, earlier INTEGER NOT NULL DEFAULT 0
    );
    CREATE TRIGGER IF NOT EXISTS work_clock_new AFTER INSERT ON tasks WHEN NEW.status = 'working' AND NEW.assignee_type = 'agent' BEGIN
      INSERT OR IGNORE INTO work_clock(task_id, since) VALUES (NEW.id, ${at});
    END;
    ${RUNS}
    CREATE TRIGGER IF NOT EXISTS work_clock_stops AFTER UPDATE OF status ON tasks WHEN NEW.status != 'working' BEGIN
      UPDATE work_clock SET worked = worked + CASE WHEN since IS NULL THEN 0 ELSE MAX(0, ${at} - since) END, since = NULL, silent = NULL, held = NULL WHERE task_id = NEW.id;
    END;`);
  upgradeClocks(db);
  ready.add(db);
}

/** A database from before `earlier`, what a task had counted each time it started from zero: gets it, and the trigger that keeps it. */
export function upgradeClocks(db: DB): void {
  if ((db.prepare("PRAGMA table_info(work_clock)").all() as any[]).some((c) => c.name === "earlier")) return;
  db.exec(`ALTER TABLE work_clock ADD COLUMN earlier INTEGER NOT NULL DEFAULT 0; DROP TRIGGER IF EXISTS work_clock_runs; ${RUNS}`);
}

const out = (r: any): WorkClock => ({ worked: r.worked, since: r.since ?? null, ...(r.silent ? { silent: r.silent } : {}) });

/** A task's clock, or undefined when it never ran, or no service drives its agent. */
export function workClockOf(db: DB, t: { id: string; assignee_id?: string; status?: string }): WorkClock | undefined {
  workClockTable(db);
  const r = db.prepare("SELECT * FROM work_clock WHERE task_id = ?").get(t.id) as any;
  return r && t.assignee_id && driverOf(db, t.assignee_id) ? { ...out(r), ...(t.status === "working" && r.since === null && !r.silent && !r.held ? { turn: true as const } : {}) } : undefined;
}

/** What a task has counted in all, each time it was worked on, in ms; without the stretch that runs. */
export function workedInAll(db: DB, id: string): number {
  workClockTable(db);
  return (db.prepare("SELECT earlier + worked AS n FROM work_clock WHERE task_id = ?").get(id) as any)?.n ?? 0;
}

/** Whether an agent works on something now, in any chat: a card's clock or a status message's runs. */
export function worksNow(db: DB, agentId: string): boolean {
  if (db.prepare("SELECT 1 FROM work_clock w JOIN tasks t ON t.id = w.task_id WHERE t.assignee_id = ? AND t.status = 'working' AND w.since IS NOT NULL LIMIT 1").get(agentId)) return true;
  return !!db
    .prepare("SELECT 1 FROM messages WHERE kind = 'status' AND author_id = ? AND CASE WHEN json_valid(meta) THEN json_extract(meta, '$.done') IS NOT 1 AND json_extract(meta, '$.clock.since') IS NOT NULL END LIMIT 1")
    .get(agentId);
}

/** Holds the clocks of these tasks, or lets them go on, whatever their agent sets meanwhile. */
export function hold(app: App, ids: string[], on: boolean, at = now()): void {
  for (const id of ids) {
    const t = app.svc.task(id);
    if (!t) continue;
    if (on) app.db.prepare("UPDATE work_clock SET worked = worked + CASE WHEN since IS NULL THEN 0 ELSE MAX(0, ? - since) END, since = NULL, silent = NULL, held = 1 WHERE task_id = ?").run(at, id);
    else app.db.prepare("UPDATE work_clock SET since = CASE WHEN ? THEN ? END, held = NULL WHERE task_id = ? AND held IS NOT NULL").run(t.status === "working" ? 1 : 0, at, id);
    app.bus.emitEvent({ type: "task", chatId: t.chatId, task: app.svc.task(id) });
  }
}

/** The clock after it runs or not, from `at` on. The same again changes nothing. */
export function turned(c: WorkClock | undefined, runs: boolean, at: number): WorkClock {
  const had = c ?? { worked: 0, since: null };
  if (runs) return had.since !== null ? had : { worked: had.worked, since: at };
  return had.since === null ? { worked: had.worked, since: null } : { worked: had.worked + Math.max(0, at - had.since), since: null };
}
/** The clock stopped at its last sign, because nothing came after it. */
export const silenced = (c: WorkClock, at: number): WorkClock => (c.since === null ? c : { ...turned(c, false, Math.max(at, c.since)), silent: Math.max(at, c.since) });

type Row = { id: string; state: string; taskId?: string; clock?: WorkClock; /** Every task it named, with what each had counted before this row named it; without, only `taskId`, from zero. */ tasks?: Record<string, number> };

/**
 * A status message's meta with its clocks as they are at `at`. `before`: the meta it had, whose rows' clocks
 * go on by their ids. `task`: a task's status and clock. `inAll`: what a task counted in all (workedInAll). A silent
 * clock stays silent until `heard`.
 */
export function clocked(meta: Record<string, any>, before: Record<string, any>, task: (id: string) => { status: string; work?: WorkClock } | undefined, at: number, heard = true, inAll: (id: string) => number = (id) => task(id)?.work?.worked ?? 0): Record<string, any> {
  const rowsBefore = new Map(((before.helpers ?? []) as Row[]).map((h) => [h.id, h]));
  const done = meta.done === true;
  let runs = false;
  let quiet = 0;
  const rows = (meta.helpers ?? []) as Row[];
  const helpers = rows.map(({ clock: _c, tasks: _t, ...h }) => {
    const t = h.taskId ? task(h.taskId) : undefined;
    let clock: WorkClock | undefined;
    const was = rowsBefore.get(h.id);
    const over = (x?: { state: string }) => !!x && ["done", "failed", "stopped"].includes(x.state);
    const had = was?.tasks ?? (was?.taskId ? { [was.taskId]: 0 } : {});
    const tasks = h.taskId && !(h.taskId in had) ? { ...had, [h.taskId]: inAll(h.taskId) - (t?.work?.worked ?? 0) } : had;
    // its task's clock, with the time all its tasks had counted before this stretch
    const whole = (c: WorkClock): WorkClock => ({ ...c, worked: c.worked - (t!.work?.worked ?? 0) + Object.entries(tasks).reduce((n, [id, before]) => n + inAll(id) - before, 0) });
    // a row that ended stands, and all of them once the message is done, whatever becomes of their cards
    if (t && (done || over(h))) clock = over(was) && was!.clock?.since === null ? was!.clock : t.work && whole(turned(t.work, false, at));
    else if (t) clock = t.work && whole(t.work);
    else {
      const c = was?.clock;
      // a card that was deleted isn't worked on
      const on = !done && h.state === "running" && !h.taskId && !meta.held;
      clock = on && c?.silent && !heard ? c : on || c ? turned(c, on, at) : undefined;
    }
    if (clock?.since) runs = true;
    if (clock?.silent && h.state === "running") quiet = Math.max(quiet, clock.silent);
    return { ...h, ...(clock ? { clock } : {}), ...(Object.entries(tasks).some(([id, before]) => id !== h.taskId || before) ? { tasks } : {}) };
  });
  const own: WorkClock | undefined = before.clock;
  const on = !done && meta.waiting !== true && !meta.held && (runs || !rows.length);
  let clock: WorkClock;
  // every row that would run is silent: so is the whole
  if (!done && !runs && quiet) clock = own?.silent ? own : own?.since ? silenced(own, quiet) : { worked: own?.worked ?? 0, since: null, silent: quiet };
  else if (on && !runs && own?.silent && !heard) clock = own;
  else clock = turned(own, on, at);
  return { ...meta, helpers, clock };
}

/** Moves a status message to `at`, the end of its chat: it stays there. Its start is kept. */
export function settle(db: DB, m: { id: string; chatId: string; ts: number; meta: Record<string, any> }, at = now()): { ts: number; startedAt: number } {
  const last = (db.prepare("SELECT MAX(ts) AS t FROM messages WHERE chat_id = ?").get(m.chatId) as any)?.t ?? 0;
  const ts = last > m.ts ? Math.max(at, last + 1) : Math.max(at, m.ts);
  db.prepare("UPDATE messages SET ts = ? WHERE id = ?").run(ts, m.id);
  return { ts, startedAt: Number(m.meta.startedAt) || m.ts };
}

/** The status messages in a chat, or in all, that aren't done and have a clock. */
export function openStatuses(db: DB, chatId?: string): string[] {
  const rows = db
    .prepare(
      `SELECT m.id FROM messages m WHERE m.kind = 'status' ${chatId ? "AND m.chat_id = ?" : ""}
         AND CASE WHEN json_valid(m.meta) THEN json_extract(m.meta, '$.done') IS NOT 1 AND json_extract(m.meta, '$.clock') IS NOT NULL END ORDER BY m.ts`,
    )
    .all(...(chatId ? [chatId] : [])) as any[];
  return rows.map((r) => r.id);
}

/** Why a status message's clocks are worked out anew: `silentAt`, nothing was heard after it; `heard`, its agent gave a sign; `park`, silent for PARK_MS. */
export interface Sync {
  at: number;
  silentAt?: number;
  heard?: boolean;
  park?: boolean;
  /** Its service is there and doesn't name it any more. */
  free?: boolean;
}

/** Watches the clocks: a task's change goes on to the messages that show it, and a silent agent's clocks stop. */
export class WorkClocks {
  #app: App;
  /** Writes a status message's meta with its clocks anew (agentvoice.ts), and says so when it changed. */
  #sync: (mid: string, o: Sync) => void;
  /** Lets work go on that was held for a card (agentvoice.ts), and takes back a "Stop sent" nobody answered. */
  #free: (mid: string, what: "held" | "stopSent") => void;
  #timer: ReturnType<typeof setInterval> | null = null;
  #off: (() => void) | null = null;
  #start = now();
  /** The time a look goes by, while it runs: a test gives its own. */
  #at: number | undefined;
  /** The last sign of each task and message, and since when each service gives signs. */
  #signs = new Map<string, number>();
  #signing = new Map<string, number>();
  /** When each service last gave signs, whatever it named. */
  #named = new Map<string, number>();
  /** Each service's open sockets, and when its last one closed. */
  #sockets = new Map<string, { open: number; closed: number }>();

  constructor(app: App, sync: (mid: string, o: Sync) => void, free: (mid: string, what: "held" | "stopSent") => void) {
    this.#app = app;
    this.#free = free;
    this.#sync = sync;
    workClockTable(app.db);
    this.#off = app.bus.onEvent((e: any) => {
      const over = e.type === "task_deleted" ? e.taskId : e.type === "task" && !e.task?.openQuestions ? e.task?.id : "";
      if (over && app.db.isOpen) for (const mid of openStatuses(app.db, e.chatId)) if (app.svc.message(mid)?.meta.held?.taskId === over) this.#free(mid, "held");
      const id = e.type === "task" && e.task?.work ? e.task.id : e.type === "task_deleted" ? e.taskId : "";
      if (!id || !app.db.isOpen) return;
      for (const mid of openStatuses(app.db, e.chatId)) if ((app.svc.message(mid)?.meta.helpers ?? []).some((h: Row) => h.taskId === id)) this.#sync(mid, { at: this.#at ?? now(), heard: false });
    });
  }
  start(): void {
    this.#start = now();
    this.#timer = setInterval(() => {
      if (!this.#app.db.isOpen) return this.stop();
      try {
        this.look();
      } catch (e) {
        console.error(`work clocks: ${(e as Error).message}`);
      }
    }, LOOK_MS);
    this.#timer.unref?.();
  }
  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    this.#off?.();
    this.#off = null;
  }

  /** A service's socket opened: it signs again before a missing sign counts. Returns what to call when it closes. */
  socket(sid: string): () => void {
    const s = this.#sockets.get(sid) ?? { open: 0, closed: 0 };
    s.open++;
    this.#sockets.set(sid, s);
    this.#signing.delete(sid);
    let open = true;
    return () => {
      if (!open) return;
      open = false;
      s.open--;
      s.closed = now();
    };
  }
  /** The work of a service that runs now. */
  alive(sid: string, ids: string[], at = now()): void {
    if (!this.#signing.has(sid)) this.#signing.set(sid, at);
    this.#named.set(sid, at);
    for (const x of ids) this.#signs.set(x, at);
    this.look(at);
  }

  /** When work of a service was last heard of, or null when nobody can hear it. */
  #heard(sid: string, ids: string[], since: number, at: number): number {
    const signing = this.#signing.get(sid);
    if (signing !== undefined) return Math.max(since, signing, ...ids.map((x) => this.#signs.get(x) ?? 0));
    const s = this.#sockets.get(sid);
    return s?.open ? at : Math.max(since, this.#start, s?.closed ?? 0);
  }

  /** Whether a service gives signs now, whatever it names. */
  #there(sid: string, at: number): boolean {
    return this.#signing.has(sid) && at - this.#named.get(sid)! <= SILENT_MS;
  }

  /** One look at every clock that runs, is silent or waits for its turn. */
  look(at = now()): void {
    this.#at = at;
    try {
      this.#look(at);
    } finally {
      this.#at = undefined;
    }
  }
  #look(at: number): void {
    const { db, svc, bus } = this.#app;
    const tell = (tid: string) => {
      const task = svc.task(tid);
      bus.emitEvent({ type: "task", chatId: task.chatId, task });
      if (task.planId) svc.refreshPlanCard(task.planId);
    };
    const rows = db
      .prepare(
        `SELECT w.*, t.chat_id, t.assignee_id, s.service_id FROM work_clock w JOIN tasks t ON t.id = w.task_id JOIN service_agents s ON s.agent_id = t.assignee_id
           WHERE t.status = 'working' AND w.held IS NULL`,
      )
      .all() as any[];
    for (const r of rows) {
      const here = svc.isMember(r.chat_id, "agent", r.assignee_id);
      const there = here && this.#there(r.service_id, at);
      const heard = this.#heard(r.service_id, [r.task_id], r.since ?? r.silent ?? 0, at);
      const late = !here || at - heard > SILENT_MS;
      if (r.since === null && !r.silent) {
        // it waits for its turn: named again, or its service is silent too
        const service = Math.max(this.#named.get(r.service_id) ?? 0, this.#signing.has(r.service_id) ? 0 : this.#heard(r.service_id, [], 0, at));
        if (here && at - (this.#signs.get(r.task_id) ?? 0) <= SILENT_MS) db.prepare("UPDATE work_clock SET since = ? WHERE task_id = ?").run(at, r.task_id);
        else if (!here || at - service > SILENT_MS) db.prepare("UPDATE work_clock SET silent = ? WHERE task_id = ?").run(here ? service : at, r.task_id);
        else continue;
        tell(r.task_id);
      } else if (there && late) {
        const c = r.since === null ? out(r) : silenced(out(r), heard);
        db.prepare("UPDATE work_clock SET worked = ?, since = NULL, silent = NULL WHERE task_id = ?").run(c.worked, r.task_id);
        tell(r.task_id);
      } else if (r.since !== null && late) {
        const c = silenced(out(r), here ? heard : at);
        db.prepare("UPDATE work_clock SET worked = ?, since = NULL, silent = ? WHERE task_id = ?").run(c.worked, c.silent!, r.task_id);
        tell(r.task_id);
      } else if (r.since === null && !late && heard > r.silent) {
        db.prepare("UPDATE work_clock SET since = ?, silent = NULL WHERE task_id = ?").run(at, r.task_id);
        tell(r.task_id);
      }
    }
    for (const mid of openStatuses(db)) {
      const sent = svc.message(mid)!.meta.stopSent;
      if (sent?.one && !sent.heard && at - sent.at > STOP_WAITS_MS) this.#free(mid, "stopSent");
      const m = svc.message(mid)!;
      const sid = driverOf(db, m.authorId);
      const c = m.meta.clock as WorkClock;
      if (c.since === null && !c.silent) {
        // asked to stop, and its service, which is there, works on none of it: it has stopped
        const mine = [mid, ...((m.meta.helpers ?? []) as Row[]).map((h) => h.taskId ?? "")];
        if ((m.meta.stop || m.meta.stopSent) && !m.meta.stopped && sid && this.#there(sid, at) && ((m.meta.helpers ?? []) as Row[]).some((h) => h.clock?.turn) && !mine.some((x) => at - (this.#signs.get(x) ?? 0) <= SILENT_MS)) this.#sync(mid, { at, free: true });
        continue;
      }
      const tasks = ((m.meta.helpers ?? []) as Row[]).map((h) => h.taskId).filter(Boolean) as string[];
      const here = !!sid && svc.isMember(m.chatId, "agent", m.authorId);
      const heard = sid ? this.#heard(sid, [mid, ...tasks], c.since ?? c.silent!, at) : 0;
      const late = !here || at - heard > SILENT_MS;
      if (c.since !== null && late) this.#sync(mid, { at, silentAt: here ? heard : at, free: here && !!this.#sockets.get(sid!)?.open });
      else if (c.silent && !late && heard > c.silent) this.#sync(mid, { at, heard: true });
      else if (c.silent && !m.meta.parked && at - c.silent > PARK_MS) this.#sync(mid, { at, park: true });
    }
    for (const [x, t] of this.#signs) if (at - t > 10 * SILENT_MS) this.#signs.delete(x);
  }
}

/** The service's route. Called from drivenagents.ts, before the session check. */
export function registerServiceAlive(api: Hono<any>, app: App, clocks: WorkClocks): void {
  api.post("/api/service/alive", async (c) => {
    const s = c.get("service") as ServiceAccount;
    const b: any = await c.req.json().catch(() => null);
    const list = (v: unknown) => v === undefined || (Array.isArray(v) && v.length <= MAX_SIGNS && v.every((x) => typeof x === "string"));
    if (!b || typeof b !== "object" || !list(b.tasks) || !list(b.statuses)) return c.json({ error: `the body is { tasks, statuses }: lists of at most ${MAX_SIGNS} ids` }, 400);
    const tasks = ((b.tasks ?? []) as string[]).filter((x) => {
      const t = app.svc.task(x);
      return t?.assigneeType === "agent" && driverOf(app.db, t.assigneeId) === s.id;
    });
    const statuses = ((b.statuses ?? []) as string[]).filter((x) => {
      const m = app.svc.message(x);
      return m?.authorType === "agent" && driverOf(app.db, m.authorId) === s.id;
    });
    clocks.alive(s.id, [...tasks, ...statuses]);
    return c.json({ ok: true });
  });
}
