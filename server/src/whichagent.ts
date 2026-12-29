// SPDX-License-Identifier: AGPL-3.0-only
// Which agent a message is for, when a person writes in a group and names no one. Upstream gives such a
// message to the agent that spoke last (services.ts post), or to the group's only agent. With
// CIRCLECHAT_ASK_WHICH_AGENT=on, one service (drivenagents.ts) reads it first and says whose it is. The server
// holds the rules and never reads a message itself: which service reads, whose answer counts, and that it's
// answered once. Unset or "off": everything here is off. Any other value stops the server at start.
//
// What is never read this way:
// - a message that names someone (@handle, or @all): the agents it names get it. One that names only people
//   goes to no agent, also in a group with one agent. "@noon" in "lunch at @noon" names no one. With one person
//   alone in the chat, a person's name in it is only talked about, and an agent still answers.
// - a message in a direct chat, or in a group of one person and one agent: that agent gets it.
// - a message that says nothing but "stop": the agent that spoke last gets it at once. Where that one has no
//   work open and others have, each of those gets it instead.
// - a group with no agent a service drives, or where one that no service drives spoke last: as upstream does.
//
// A stop never waits for a model. While an agent in the chat has work open (a task at Working, Checking or
// Needs you, where its agent may go on, or a request its service took and hasn't closed), a message goes at
// once to the agent that spoke last, as upstream does, marked `unnamed: "first"`; where that one has left the
// chat, or none spoke yet, to the agent with the work. Only once its service says the message is neither a stop
// nor about that agent's own work ("not-mine", before it closes the request) is it read for the others. If
// nobody picks it up in PICK_UP_MS, it is too. One side wins: a service that takes that first request while the
// others read has the message again, and their answer is 409; once another agent is named, the first request
// is closed, and taking it is 409.
//
// The reading:
// - The server asks the service of one agent in the chat, in a fixed order: the agents a service drives, by
//   when they were made. The next service is asked only when this one hasn't taken the question within
//   PICK_UP_MS, never because its answer takes long. After the last comes the first again.
// - GET /api/service/unnamed → { questions, open }: the ones this service is asked now, after a restart too. A new one
//   comes on /ws/service as { type: "service_unnamed", question }.
//   question: { messageId, chatId, from, text, files, people, agents: [{ handle, name, agentId, agentKey }], alone, last, state, createdAt }.
//   people: [{ handle, name }], the people in the chat. agents: who may be named in an answer. alone: one person with agents, so someone always answers.
//   last: the handle of the agent that spoke last, or "".
// - PATCH /api/service/unnamed/:messageId { state: "taken" } → { question }. Only the service asked, 409 otherwise.
// - PATCH /api/service/unnamed/:messageId { answer } → { ok: true, agent }, once: the row changes in one step, so a
//   late or second answer is 409 and does nothing. answer is one of
//     { kind: "one", agent }: new work for that agent, which asks the person before it starts;
//     { kind: "two", agents: [a, b] }: it fits both, and the first asks which;
//     { kind: "goes-on", agent }: it goes on with what that agent has open, or asks about it;
//     { kind: "nobody" }: people talk to each other. 409 where a person is alone with agents;
//     { kind: "not-mine" }: only from the service of the agent that got it first, above.
// - The agent named gets the server's own stored message: same words, writer, work roles and files. Its
//   request (drivenagents.ts) carries `unnamed`: "chosen", "which" (with `unnamedAgents`), "goes-on" or "first".
//   An agent that got the message first isn't given it again by "goes-on", unless it had said "not-mine".
//
// Afterward, from the service of the agent that got the message as new work ("chosen" or "which"), as a person
// pressed on that agent's question:
// - PATCH /api/service/unnamed/:messageId { sendTo } → { ok: true, agent }: the stored message goes to that agent in
//   the chat, which asks again by its own rules ("chosen"). Each step once: the agent that sent it on has it no more.
// - PATCH /api/service/unnamed/:messageId { neither: true } → { ok: true, agent: "" }: it was for no agent, for good.
//   A question's `neither` lists the last such messages of its chat, so more talk about one isn't asked about.
//
// A message is let go once its service gave no sign of life for UNREAD_MS: a late answer does nothing, and the chat
// gets one line that says so. A service whose model is busy says { state: "taken" } again while it waits, and the time
// starts anew. One that took a message and then gave none for GONE_MS is taken for gone, and the next is asked.
// One line for each chat and outage: no second one until a message was read again, in any chat. Two
// kinds of message are never let go without a word, since each may be a stop:
// - one that the first agent's service hasn't picked up yet stays with it, is asked about on and on, and gets the
//   line of its own that says so (drivenagents.ts noteWaiting);
// - one that came in while work was open always gets the line.
//
// Who may read: a service that said it can, by asking for its open messages (GET /api/service/unnamed). A service from
// before this never does. It says so again within SAY_MS of each new connection, or it's one from before this by now,
// such as after an undo; and one that hasn't been connected for AWAY_MS is gone. Where no service of a chat may read,
// each message goes as without the setting, also one that waits already, and also after UNREAD_MS while none that may
// is connected. Only where no agent spoke yet is it let go, with the line. Where only some may:
// - only those are asked;
// - an agent whose service can't say "not-mine" and that had a message first is taken to have let it go when it
//   closed the request and, PICK_UP_MS later, has done nothing in the chat since (quiet, below): it's read for the others;
// - of two agents that fit, the first is one whose service can ask which. With none, the one named first gets the message.
//
// The services of the agents with open work hear of a message at once, so that work can wait while it's read:
// /ws/service carries { type: "service_unnamed_open", messageId, chatId, agents } (their handles, and none of its
// text), and every service in the chat { type: "service_unnamed_settled", messageId, chatId } once it's answered
// or let go. After a restart, GET /api/service/unnamed lists the messages not settled yet as `open`.
//
// Kept: one row for each such message (unnamed_messages), with who was asked, when it was handed over, and the
// kind of the answer. Never why: the server neither asks for a reason nor keeps one.
//
// Switched off with messages still being read: at the next start each goes to the agent that spoke last.
import type { Hono } from "hono";
import type { App } from "./app.ts";
import { now, type DB } from "./db.ts";
import { agentRef } from "./agentkeys.ts";
import { deactivatedIds } from "./deactivate.ts";
import { ensureHandles } from "./profile.ts";
import { MENTION_ALL, mentions, type Agent, type Message } from "./services.ts";
import { driverOf, type ServiceAccount } from "./serviceaccounts.ts";
import type { ServiceScope } from "./serviceplans.ts";

/** Whether one agent asks for a message that names no one. Throws on a value it doesn't know. */
export function asksWhichAgent(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.CIRCLECHAT_ASK_WHICH_AGENT ?? "").trim().toLowerCase();
  if (!raw || raw === "off") return false;
  if (raw === "on") return true;
  throw new Error(`CIRCLECHAT_ASK_WHICH_AGENT: "${raw}" isn't supported (use on or off, or leave it unset)`);
}

/** How long a service has to take a message before the next one is asked. */
export const PICK_UP_MS = 30_000;
const LOOK_MS = 5000;
/** How long a service that connects again has to say that it still reads. */
export const SAY_MS = 30_000;
/** How long a service may be away before it no longer counts as one that reads. */
export const AWAY_MS = 10 * 60_000;
/** Switched off: a message older than this isn't given to an agent any more. */
const OLD_MS = 24 * 60 * 60_000;
/** A task with one of these has an agent that works on it, or goes on once it's answered. */
const OPEN_WORK = "'working','checking','needs_you'";
const STOP = /^\s*stop[\s.!]*$/i;

/** How long a service that took a message may give no sign of life before the next one is asked. */
export const GONE_MS = 5 * 60_000;
/** How long a message waits with no sign of life from a service that reads it, before the chat is told it couldn't be. */
export const UNREAD_MS = 10 * 60_000;
export const UNREAD_LINE = "A message here couldn't be read. If it was for an agent, please write it again and name the agent with an @.";
/** How many messages that were for nobody a question lists. */
const NEITHER = 10;

/** How an agent came by a message that named no one. */
export type Unnamed = "first" | "chosen" | "which" | "goes-on";
interface Row {
  message_id: string;
  chat_id: string;
  text: string;
  /** first: with the agent that spoke last. asked, taken: with a service that reads it. done: answered. */
  state: "first" | "asked" | "taken" | "done";
  service_id: string;
  first_agent: string;
  asked_at: number;
  answer: string;
  agents: string;
  created_at: number;
  handed_at: number | null;
  /** 1 once the agent that got it first said it isn't its own. */
  passed: number;
  /** When it was first asked about, or its service last said it still reads it; and when it was done. */
  read_from: number | null;
  ended_at: number | null;
}

export function unnamedTable(db: DB): void {
  db.exec(`CREATE TABLE IF NOT EXISTS unnamed_messages (
      message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE, chat_id TEXT NOT NULL, text TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('first','asked','taken','done')), service_id TEXT NOT NULL DEFAULT '', first_agent TEXT NOT NULL DEFAULT '',
      asked_at INTEGER NOT NULL, answer TEXT NOT NULL DEFAULT '', agents TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, handed_at INTEGER, passed INTEGER NOT NULL DEFAULT 0, read_from INTEGER, ended_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS unnamed_messages_state ON unnamed_messages(state);`);
}

/** Whether a mention names someone on the server: a person, an agent, or everyone here. */
function namesSomeone(db: DB, handle: string): boolean {
  if (MENTION_ALL.has(handle) || db.prepare("SELECT 1 FROM agents WHERE handle = ?").get(handle)) return true;
  ensureHandles(db);
  return !!db.prepare("SELECT 1 FROM user_handles WHERE handle = ?").get(handle);
}

class Refusal extends Error {
  status: 400 | 404 | 409;
  constructor(status: 400 | 404 | 409, msg: string) {
    super(msg);
    this.status = status;
  }
}

export class WhichAgent {
  private app: App;
  private tell: (serviceId: string, event: { type: string }) => void;
  private timer: ReturnType<typeof setInterval> | null = null;
  readonly on: boolean;
  /** After a start no service has said yet that it reads: what waits already waits SAY_MS for that. */
  private readonly born = now();
  /** Each service's connections, when the last one ended, and what it said: that it reads, and until when it must say so again. */
  private readonly services = new Map<string, { open: Set<object>; left: number; reads: boolean; sayBy?: number }>();

  /** `tell` sends an event to a service's socket. */
  constructor(app: App, tell: (serviceId: string, event: { type: string }) => void) {
    this.app = app;
    this.tell = tell;
    this.on = asksWhichAgent();
    unnamedTable(app.db);
    if (this.on) app.svc.unnamed = (m, text) => this.takes(m, text);
  }
  start(): void {
    if (!this.on) return this.switchedOff();
    this.timer = setInterval(() => {
      try {
        this.look();
      } catch (e) {
        console.error(`messages that name no one: ${(e as Error).message}`);
      }
    }, LOOK_MS);
    this.timer.unref?.();
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private service(sid: string): { open: Set<object>; left: number; reads: boolean; sayBy?: number } {
    let s = this.services.get(sid);
    if (!s) this.services.set(sid, (s = { open: new Set(), left: now(), reads: false }));
    return s;
  }
  /** A service's socket opened. Gives what to call when it closes: another one that's open by then still counts. */
  connected(sid: string): () => void {
    const s = this.service(sid);
    const me = {};
    s.open.add(me);
    if (s.reads) s.sayBy = now() + SAY_MS;
    return () => {
      s.open.delete(me);
      s.left = now();
    };
  }
  /** A service asked for its messages, or answered about one: it reads. */
  private says(sid: string): void {
    const s = this.service(sid);
    s.reads = true;
    s.sayBy = undefined;
    s.left = now();
  }
  private mayRead(sid: string, at = now()): boolean {
    const s = this.services.get(sid);
    return !!s?.reads && !(s.sayBy !== undefined && at > s.sayBy) && (s.open.size > 0 || at - s.left < AWAY_MS);
  }

  /** All of it or nothing: a crash between two steps never loses a message. */
  private whole<T>(f: () => T): T {
    const { db } = this.app;
    db.exec("SAVEPOINT which_agent");
    try {
      const out = f();
      db.exec("RELEASE which_agent");
      return out;
    } catch (e) {
      db.exec("ROLLBACK TO which_agent; RELEASE which_agent");
      throw e;
    }
  }
  /** What was being read when the setting was switched off goes where it would have gone without it. */
  private switchedOff(): void {
    const { db, svc } = this.app;
    for (const r of db.prepare("SELECT * FROM unnamed_messages WHERE state != 'done' ORDER BY created_at").all() as unknown as Row[])
      this.whole(() => {
        const last = r.state === "first" ? undefined : this.lastSpoke(r.chat_id, r.message_id, svc.chatAgents(r.chat_id));
        // an agent that got it before may still answer it
        const has = db.prepare("SELECT 1 FROM service_requests WHERE message_id = ? AND (state IN ('pending','taken') OR agent_id = ?)").get(r.message_id, last?.id ?? "");
        if (last && !has && now() - r.created_at < OLD_MS) this.hand(r.message_id, last.id);
        db.prepare("UPDATE unnamed_messages SET state = 'done', answer = 'off', text = '', ended_at = ? WHERE message_id = ?").run(now(), r.message_id);
      });
  }

  // ---------------------------------------------------------------- a new message
  /** Takes a person's new message in a group, when it's one for here. False: the server's usual rules route it. */
  takes(m: Message, text: string): boolean {
    const { db, svc } = this.app;
    const chat = svc.chat(m.chatId);
    if (!chat || chat.kind !== "group" || m.authorType !== "user") return false;
    const here = svc.chatAgents(chat.id);
    // no service here can read: everything goes as without the setting
    if (this.drivers(here).length && !this.readers(here).length) return false;
    const alone = this.alone(chat);
    const agent = (h: string) => MENTION_ALL.has(h) || !!db.prepare("SELECT 1 FROM agents WHERE handle = ?").get(h);
    // a person's name says who it's for only where another person is there to read it
    const named = mentions(m.body).filter((h) => (alone ? agent(h) : namesSomeone(db, h)));
    // only people named, or an agent that isn't here (notinchat.ts): no agent hears it
    if (named.length) return !named.some((h) => MENTION_ALL.has(h) || here.some((a) => a.handle === h));
    if (!this.drivers(here).length || (here.length === 1 && alone)) return false;
    const last = this.lastSpoke(chat.id, m.id, here);
    const works = this.works(chat.id, here);
    const driven = !!last && !!driverOf(db, last.id);
    // nothing more to read in a bare "stop": it goes to the agent that spoke last, or, with no work open there, to each that has some
    if (STOP.test(m.body) && (last || works.length)) {
      const busy = last && works.some((a) => a.id === last.id);
      return this.give(m, text, busy ? [last] : last && !driven ? [last, ...works] : works.length ? works : [last!]);
    }
    // an agent that no service drives keeps its conversation: no answer could name it
    if (last && !driven) return this.give(m, text, [last]);
    const first = works.length ? (last ?? works[0]) : undefined;
    const t = now();
    this.whole(() => {
      db.prepare("INSERT INTO unnamed_messages(message_id, chat_id, text, state, first_agent, asked_at, created_at) VALUES(?,?,?,'first',?,?,?)").run(m.id, chat.id, text, first?.id ?? "", t, t);
      if (first) this.hand(m.id, first.id);
      else this.ask(m.id);
    });
    for (const s of this.drivers(works)) this.tell(s, { type: "service_unnamed_open", messageId: m.id, chatId: chat.id, agents: works.filter((a) => driverOf(db, a.id) === s).map((a) => a.handle) } as { type: string });
    return true;
  }
  /** The message to these agents at once, as the usual rules would, with nothing to read. */
  private give(m: Message, text: string, to: Agent[]): true {
    this.whole(() => {
      for (const a of to) this.app.svc.deliver({ agentId: a.id, chatId: m.chatId, fromType: "user", fromId: m.authorId, text, hop: 0, goalId: m.id, sourceMessageId: m.id });
    });
    return true;
  }
  private people(chat: { members?: { type: string; id: string }[] }): string[] {
    const off = deactivatedIds(this.app.db);
    return (chat.members ?? []).filter((x) => x.type === "user" && !off.has(x.id)).map((x) => x.id);
  }
  private alone(chat: { members?: { type: string; id: string }[] }): boolean {
    return this.people(chat).length === 1;
  }
  private lastSpoke(chatId: string, but: string, here: Agent[]): Agent | undefined {
    const r = this.app.db
      .prepare("SELECT author_id FROM messages WHERE chat_id = ? AND author_type = 'agent' AND kind = 'text' AND id != ? ORDER BY ts DESC LIMIT 1")
      .get(chatId, but) as { author_id: string } | undefined;
    return r && here.find((a) => a.id === r.author_id);
  }
  /** The agents here with work open, as far as the server can see, the one whose work changed last first. */
  private works(chatId: string, here: Agent[]): Agent[] {
    const driven = here.filter((a) => driverOf(this.app.db, a.id));
    const ids = driven.map((a) => a.id);
    const marks = ids.map(() => "?").join(",");
    const rows = this.app.db
      .prepare(
        `SELECT agent, MAX(at) AS at FROM (
          SELECT assignee_id AS agent, updated_at AS at FROM tasks WHERE chat_id = ? AND status IN (${OPEN_WORK}) AND archived_at IS NULL AND assignee_type = 'agent' AND assignee_id IN (${marks})
          UNION ALL SELECT agent_id, updated_at FROM service_requests WHERE chat_id = ? AND state = 'taken' AND agent_id IN (${marks})
        ) GROUP BY agent ORDER BY at DESC`,
      )
      .all(chatId, ...ids, chatId, ...ids) as { agent: string }[];
    return rows.map((r) => driven.find((a) => a.id === r.agent)!);
  }
  /** The services that may read, each once, in the order they're asked. */
  private readers(here: Agent[], at = now()): string[] {
    return this.drivers(here).filter((s) => this.mayRead(s, at));
  }
  /** The services of a chat's agents, in the same order. */
  private drivers(here: Agent[]): string[] {
    const at = new Map((this.app.db.prepare("SELECT id, created_at FROM agents").all() as { id: string; created_at: number }[]).map((r) => [r.id, r.created_at]));
    const order = [...here].sort((a, b) => at.get(a.id)! - at.get(b.id)! || (a.id < b.id ? -1 : 1));
    return [...new Set(order.map((a) => driverOf(this.app.db, a.id)).filter((x): x is string => !!x))];
  }

  // ---------------------------------------------------------------- the reading
  private row(mid: string): Row | undefined {
    return this.app.db.prepare("SELECT * FROM unnamed_messages WHERE message_id = ?").get(mid) as unknown as Row | undefined;
  }
  /** Asks the next service: the first, or the one after the service asked before. */
  private ask(mid: string, at = now()): void {
    const r = this.row(mid);
    if (!r) return;
    const here = this.app.svc.chatAgents(r.chat_id);
    const all = this.readers(here, at);
    if (!all.length && this.drivers(here).length) {
      if (at >= this.born + SAY_MS && !this.usual(mid)) this.letGo(r);
      return;
    }
    // every agent a service drives has left the chat since: nobody is left to read it
    if (!all.length) return void this.app.db.prepare("UPDATE unnamed_messages SET state = 'done', answer = 'first', text = '', ended_at = ? WHERE message_id = ? AND state != 'done'").run(now(), mid);
    const next = all[(all.indexOf(r.service_id) + 1) % all.length];
    const done = this.app.db
      .prepare("UPDATE unnamed_messages SET state = 'asked', service_id = ?, asked_at = ?, read_from = COALESCE(read_from, ?) WHERE message_id = ? AND state IN ('first','asked') AND service_id = ?")
      .run(next, now(), now(), mid, r.service_id);
    if (Number(done.changes)) this.tell(next, { type: "service_unnamed", question: this.question(mid) } as { type: string });
  }
  /**
   * No service of the chat can read a message that waits: it goes where it would have gone without the setting, to the
   * agent that spoke last. One that had let it go gets it again, since nobody else will answer. False, with nothing changed: there is no such agent.
   */
  private usual(mid: string): boolean {
    const { db, svc } = this.app;
    const r = this.row(mid)!;
    const here = svc.chatAgents(r.chat_id);
    // the agent that got it first may still answer it: it's that agent's again
    if (r.first_agent && !r.passed && db.prepare("SELECT 1 FROM service_requests WHERE message_id = ? AND agent_id = ? AND state IN ('pending','taken')").get(mid, r.first_agent)) {
      db.prepare("UPDATE unnamed_messages SET state = 'first', asked_at = ?, read_from = NULL WHERE message_id = ? AND state != 'done'").run(now(), mid);
      return true;
    }
    const last = this.lastSpoke(r.chat_id, mid, here) ?? here.find((a) => a.id === r.first_agent) ?? (here.length === 1 ? here[0] : undefined);
    if (!last) return false;
    this.whole(() => {
      const done = db.prepare("UPDATE unnamed_messages SET state = 'done', answer = 'goes-on', agents = ?, ended_at = ? WHERE message_id = ? AND state != 'done'").run(JSON.stringify([last.id]), now(), mid);
      if (Number(done.changes)) this.hand(mid, last.id);
      db.prepare("UPDATE unnamed_messages SET text = '' WHERE message_id = ? AND state = 'done'").run(mid);
    });
    this.settled(mid);
    return true;
  }
  /** Whether an agent has done nothing in a chat since a message was handed to it: no message or note, no card set or changed, no comment, no turn of its own asked for. */
  private quiet(r: Row): boolean {
    const { db } = this.app;
    const since = r.handed_at ?? r.created_at;
    const any = (sql: string, ...x: (string | number)[]) => !!db.prepare(sql).get(...x);
    const a = r.first_agent;
    return !(
      any("SELECT 1 FROM messages WHERE chat_id = ? AND author_type = 'agent' AND author_id = ? AND ts >= ?", r.chat_id, a, since) ||
      any("SELECT 1 FROM messages WHERE chat_id = ? AND kind = 'service' AND json_extract(meta, '$.agent') = ? AND ts >= ? AND COALESCE(json_extract(meta, '$.quiet'), 0) = 0", r.chat_id, this.app.svc.agent(a)?.handle ?? "", since) ||
      any("SELECT 1 FROM tasks WHERE chat_id = ? AND assignee_type = 'agent' AND assignee_id = ? AND updated_at >= ?", r.chat_id, a, since) ||
      any("SELECT 1 FROM task_comments c JOIN tasks t ON t.id = c.task_id WHERE t.chat_id = ? AND c.author_type = 'agent' AND c.author_id = ? AND c.created_at >= ?", r.chat_id, a, since) ||
      any("SELECT 1 FROM deliveries WHERE chat_id = ? AND agent_id = ? AND from_type = 'service' AND created_at >= ?", r.chat_id, a, since)
    );
  }
  /** Moves on each message that waited PICK_UP_MS for someone to take it. Returns how many. */
  look(at = now()): number {
    this.unread(at);
    // a service that stopped halfway: the message is free for the next one, at once
    this.app.db.prepare("UPDATE unnamed_messages SET state = 'asked', asked_at = 0 WHERE state = 'taken' AND read_from <= ?").run(at - GONE_MS);
    // the service that has it can't read any more: it's free for another one, at once
    if (at >= this.born + SAY_MS)
      for (const r of this.app.db.prepare("SELECT message_id, service_id FROM unnamed_messages WHERE state IN ('asked','taken')").all() as { message_id: string; service_id: string }[])
        if (!this.mayRead(r.service_id, at)) this.app.db.prepare("UPDATE unnamed_messages SET state = 'asked', asked_at = 0 WHERE message_id = ? AND state IN ('asked','taken')").run(r.message_id);
    const rows = this.app.db.prepare("SELECT * FROM unnamed_messages WHERE state IN ('first','asked') AND asked_at <= ?").all(at - PICK_UP_MS) as unknown as Row[];
    let n = 0;
    for (const r of rows) {
      if (r.state === "first") {
        const got = this.app.db.prepare("SELECT state FROM service_requests WHERE message_id = ? AND agent_id = ?").get(r.message_id, r.first_agent) as { state: string } | undefined;
        // its service still reading it: however long that takes
        if (got?.state === "taken") continue;
        if (got?.state !== "pending") {
          // closed without "not-mine": the agent took it as its own, unless its service can't say so and it did nothing
          if (this.mayRead(driverOf(this.app.db, r.first_agent) ?? "", at) || !this.readers(this.app.svc.chatAgents(r.chat_id), at).length || !this.quiet(r)) {
            this.kept(r.message_id);
            continue;
          }
          this.app.db.prepare("UPDATE unnamed_messages SET passed = 1 WHERE message_id = ?").run(r.message_id);
        }
      }
      this.ask(r.message_id, at);
      n++;
    }
    return n;
  }
  /** Lets go of each message nobody could read in time, and tells its chat (at the top). */
  private unread(at: number): void {
    const { db, svc } = this.app;
    if (at < this.born + SAY_MS) return;
    const rows = db.prepare("SELECT * FROM unnamed_messages WHERE state IN ('asked','taken') AND read_from <= ? ORDER BY created_at").all(at - UNREAD_MS) as unknown as Row[];
    for (const r of rows) {
      // the first agent's service still has it to pick up, and it may be a stop: the message waits, and the next service is asked
      if (db.prepare("SELECT 1 FROM service_requests WHERE message_id = ? AND agent_id = ? AND state = 'pending'").get(r.message_id, r.first_agent)) {
        db.prepare("UPDATE unnamed_messages SET state = 'asked', read_from = ? WHERE message_id = ? AND state IN ('asked','taken')").run(at, r.message_id);
        continue;
      }
      // nobody is there who could read it: it goes as without the setting
      const there = this.readers(svc.chatAgents(r.chat_id), at).some((s) => this.services.get(s)!.open.size > 0);
      if (!there && this.usual(r.message_id)) continue;
      this.letGo(r);
    }
  }
  private letGo(r: Row): void {
    const { db, svc } = this.app;
    // told in this outage already: no message of any chat was read since the last line's
    const told = (db.prepare("SELECT MAX(ended_at) AS at FROM unnamed_messages WHERE chat_id = ? AND answer = 'unread'").get(r.chat_id) as { at: number | null }).at;
    const quiet = told !== null && !db.prepare("SELECT 1 FROM unnamed_messages WHERE state = 'done' AND answer NOT IN ('first','off','unread') AND ended_at >= ?").get(told);
    const done = db.prepare("UPDATE unnamed_messages SET state = 'done', answer = 'unread', text = '', ended_at = ? WHERE message_id = ? AND state IN ('asked','taken')").run(now(), r.message_id);
    if (!Number(done.changes)) return;
    this.settled(r.message_id);
    if (!quiet || r.first_agent) svc.insertMessage({ chatId: r.chat_id, authorType: "system", authorId: "", kind: "system", body: UNREAD_LINE, meta: { reason: "message_unread" } });
  }
  /** The agent that got it first has it for good. */
  private kept(mid: string): void {
    const done = this.app.db.prepare("UPDATE unnamed_messages SET state = 'done', answer = 'first', text = '', ended_at = ? WHERE message_id = ? AND state = 'first'").run(now(), mid);
    if (Number(done.changes)) this.settled(mid);
  }
  /** Tells every service in the chat that a message is answered, or let go. */
  private settled(mid: string): void {
    const chatId = this.row(mid)!.chat_id;
    for (const s of this.drivers(this.app.svc.chatAgents(chatId))) this.tell(s, { type: "service_unnamed_settled", messageId: mid, chatId } as { type: string });
  }
  question(mid: string): any {
    const { db, svc } = this.app;
    const r = this.row(mid);
    const m = r && svc.message(mid);
    if (!r || !m) return undefined;
    const chat = svc.chat(r.chat_id);
    const here = svc.chatAgents(r.chat_id);
    return {
      messageId: mid,
      chatId: r.chat_id,
      ...this.app.driven.messageParts(m.authorType, m.authorId, mid),
      text: r.text,
      people: this.people(chat ?? {}).map((x) => ({ handle: this.app.driven.handleOf("user", x), name: (db.prepare("SELECT name FROM users WHERE id = ?").get(x) as { name: string } | undefined)?.name ?? "" })),
      agents: here.filter((a) => driverOf(db, a.id)).map((a) => ({ handle: a.handle, name: a.name, ...agentRef(db, a.id) })),
      alone: this.alone(chat ?? {}),
      last: this.lastSpoke(r.chat_id, mid, here)?.handle ?? "",
      neither: (db.prepare("SELECT message_id FROM unnamed_messages WHERE chat_id = ? AND answer = 'neither' ORDER BY created_at DESC, rowid DESC LIMIT ?").all(r.chat_id, NEITHER) as { message_id: string }[]).map((x) => x.message_id),
      state: r.state,
      createdAt: r.created_at,
    };
  }
  /** The server's own stored message, given to an agent as if just sent. */
  private hand(mid: string, agentId: string): void {
    const m = this.app.svc.message(mid)!;
    const text = this.row(mid)!.text;
    this.app.db.prepare("UPDATE unnamed_messages SET handed_at = ? WHERE message_id = ?").run(now(), mid);
    this.app.svc.deliver({ agentId, chatId: m.chatId, fromType: "user", fromId: m.authorId, text, hop: 0, goalId: m.id, sourceMessageId: m.id });
  }
  /** What an agent's request says of a message that named no one; nothing for any other. */
  mark(mid: string, agentId: string): { unnamed?: Unnamed; unnamedAgents?: string[] } {
    const r = mid ? this.row(mid) : undefined;
    if (!r) return {};
    const agents = JSON.parse(r.agents) as string[];
    if (agents[0] === agentId && r.answer === "one") return { unnamed: "chosen" };
    if (agents[0] === agentId && r.answer === "two") return { unnamed: "which", unnamedAgents: agents.map((x) => this.app.svc.agent(x)?.handle ?? "").filter(Boolean) };
    if (agents[0] === agentId && r.answer === "goes-on" && (r.passed || r.first_agent !== agentId)) return { unnamed: "goes-on" };
    return r.first_agent === agentId ? { unnamed: "first" } : {};
  }

  /**
   * A service takes a request, or closes it at once: when it's the first agent's and the others are reading
   * by now, the message is that agent's again, and it may still say "not-mine" until it closes the request.
   */
  took(mid: string, agentId: string, state: string): void {
    const r = mid ? this.row(mid) : undefined;
    if (!r || r.first_agent !== agentId || r.passed || r.state === "done") return;
    if (state !== "declined") this.app.db.prepare("UPDATE unnamed_messages SET state = 'first', asked_at = ?, read_from = NULL WHERE message_id = ? AND state IN ('asked','taken')").run(now(), mid);
    if (state === "taken") return;
    // a service that can't say "not-mine": whether the agent took it as its own shows in what it does (look)
    if (!this.mayRead(driverOf(this.app.db, agentId) ?? "") && this.readers(this.app.svc.chatAgents(r.chat_id)).length) return void this.app.db.prepare("UPDATE unnamed_messages SET asked_at = ? WHERE message_id = ? AND state = 'first'").run(now(), mid);
    this.kept(mid);
  }

  // ---------------------------------------------------------------- the answer
  private take(s: ServiceAccount, mid: string): void {
    // the same service again is fine: after a restart, or as a sign of life while its model is busy
    const done = this.app.db.prepare("UPDATE unnamed_messages SET state = 'taken', read_from = ? WHERE message_id = ? AND service_id = ? AND state IN ('asked','taken')").run(now(), mid, s.id);
    if (!Number(done.changes)) throw new Refusal(409, "this message isn't yours to read");
  }
  private answer(s: ServiceAccount, mid: string, a: any): string {
    const { db, svc } = this.app;
    const r = this.row(mid)!;
    let kind = String(a?.kind ?? "");
    if (kind === "not-mine") {
      if (r.state !== "first" || driverOf(db, r.first_agent) !== s.id) throw new Refusal(409, "this message isn't with an agent of yours");
      this.whole(() => {
        db.prepare("UPDATE unnamed_messages SET passed = 1 WHERE message_id = ?").run(mid);
        this.ask(mid);
      });
      return "";
    }
    if (r.service_id !== s.id || !["asked", "taken"].includes(r.state)) throw new Refusal(409, "this message isn't yours to read");
    const named = kind === "two" ? a.agents : kind === "one" || kind === "goes-on" ? [a.agent] : [];
    if (!["one", "two", "goes-on", "nobody"].includes(kind) || !Array.isArray(named) || (kind === "two" && named.length !== 2)) throw new Refusal(400, "answer.kind is one, two (with two agents), goes-on, nobody or not-mine");
    if (kind === "nobody" && this.alone(svc.chat(r.chat_id) ?? {})) throw new Refusal(409, "one person alone with agents always gets an answer: name an agent");
    const ids = named.map((x) => this.named(r.chat_id, x).id);
    if (new Set(ids).size !== ids.length) throw new Refusal(400, "name two different agents");
    if (kind === "two") {
      const asks = ids.findIndex((x) => this.mayRead(driverOf(db, x) ?? ""));
      if (asks === 1) ids.reverse();
      if (asks < 0) {
        kind = "one";
        ids.pop();
      }
    }
    this.whole(() => {
      // one step: only the first answer finds the row open
      const done = db
        .prepare("UPDATE unnamed_messages SET state = 'done', answer = ?, agents = ?, ended_at = ? WHERE message_id = ? AND service_id = ? AND state IN ('asked','taken')")
        .run(kind, JSON.stringify(ids), now(), mid, s.id);
      if (!Number(done.changes)) throw new Refusal(409, "this message has its answer");
      // the agent that got it first has it already, unless it let it go or is now the one to ask about new work
      if (!(kind === "goes-on" && ids[0] === r.first_agent && !r.passed)) {
        this.close(mid, r.first_agent);
        if (ids.length) this.hand(mid, ids[0]);
      }
      // new work may still be sent on to another agent
      if (kind !== "one" && kind !== "two") db.prepare("UPDATE unnamed_messages SET text = '' WHERE message_id = ?").run(mid);
    });
    this.settled(mid);
    return ids.length ? (svc.agent(ids[0])?.handle ?? "") : "";
  }
  /** What a person pressed on the question of the agent that has the message: send it to another one, or it was for neither. */
  private after(s: ServiceAccount, mid: string, to: string | undefined): string {
    const { db, svc } = this.app;
    const r = this.row(mid)!;
    const has = (JSON.parse(r.agents) as string[])[0];
    if (r.state !== "done" || !["one", "two"].includes(r.answer) || driverOf(db, has) !== s.id) throw new Refusal(409, "this message isn't with an agent of yours");
    const next = to === undefined ? undefined : this.named(r.chat_id, to);
    if (next && next.id === has) throw new Refusal(409, `@${next.handle} has this message already`);
    this.whole(() => {
      // one step: a second press finds another agent there, or none
      const done = db
        .prepare("UPDATE unnamed_messages SET answer = ?, agents = ?, text = CASE WHEN ? THEN text ELSE '' END WHERE message_id = ? AND answer = ? AND agents = ?")
        .run(next ? "one" : "neither", JSON.stringify(next ? [next.id] : []), next ? 1 : 0, mid, r.answer, r.agents);
      if (!Number(done.changes)) throw new Refusal(409, "this message has its answer");
      if (next) this.hand(mid, next.id);
    });
    return next ? (svc.agent(next.id)?.handle ?? "") : "";
  }
  /** The agent a service drives in this chat that a handle or key names. */
  private named(chatId: string, x: unknown): Agent {
    const h = String(x ?? "").replace(/^@/, "").toLowerCase();
    const db = this.app.db;
    const got = this.app.svc.chatAgents(chatId).find((y) => driverOf(db, y.id) && (y.handle === h || agentRef(db, y.id).agentKey === h));
    if (!got) throw new Refusal(409, `@${h} isn't an agent a service drives in that chat`);
    return got;
  }

  /** The first agent's request, if its service never took it: another agent has the message now, or none. */
  private close(mid: string, agentId: string): void {
    this.app.db.prepare("UPDATE service_requests SET state = 'declined', updated_at = ? WHERE message_id = ? AND agent_id = ? AND state = 'pending'").run(now(), mid, agentId);
  }

  routes(api: Hono<any>, scope: ServiceScope): void {
    const me = (c: any) => c.get("service") as ServiceAccount;
    if (!this.on) return;
    api.get("/api/service/unnamed", (c) => {
      this.says(me(c).id);
      const rows = this.app.db.prepare("SELECT message_id FROM unnamed_messages WHERE service_id = ? AND state IN ('asked','taken') ORDER BY created_at LIMIT 500").all(me(c).id) as { message_id: string }[];
      const open = (this.app.db.prepare("SELECT message_id, chat_id FROM unnamed_messages WHERE state != 'done' ORDER BY created_at").all() as { message_id: string; chat_id: string }[]).filter((r) => this.drivers(this.app.svc.chatAgents(r.chat_id)).includes(me(c).id));
      return c.json({ questions: rows.map((r) => this.question(r.message_id)).filter(Boolean), open: open.map((r) => ({ messageId: r.message_id, chatId: r.chat_id })) });
    });
    api.patch(
      "/api/service/unnamed/:id",
      scope.handled(async (c: any) => {
        const s = me(c);
        const mid = c.req.param("id");
        const b = await c.req.json().catch(() => undefined);
        try {
          const r = this.row(mid);
          if (!r) throw new Refusal(404, "no such message");
          scope.chatFor(s, r.chat_id);
          this.says(s.id);
          if (b?.answer) return c.json({ ok: true, agent: this.answer(s, mid, b.answer) });
          if (typeof b?.sendTo === "string") return c.json({ ok: true, agent: this.after(s, mid, b.sendTo) });
          if (b?.neither === true) return c.json({ ok: true, agent: this.after(s, mid, undefined) });
          if (b?.state !== "taken") throw new Refusal(400, 'state is "taken", or give an answer, sendTo or neither');
          this.take(s, mid);
          return c.json({ question: this.question(mid) });
        } catch (e) {
          if (e instanceof Refusal) return c.json({ error: e.message }, e.status);
          throw e;
        }
      }),
    );
  }
}
