// The database code as it was before CircleChat 2.3 was joined, unchanged. Only going-back.test.ts uses it.
// SPDX-License-Identifier: AGPL-3.0-only
// An agent's permanent key, its past handles, and which agent each mention in a message reached.
// An agent's name can change (agentnames.ts), and its handle, the @mention, changes with it. What must
// not change with it is kept here.
//
// - Key (agent_keys): what programs outside the server call the agent, such as "designer". 2 to 37 of
//   a-z, 0-9 and -, starting with a letter. An agent may have none. Root sets it once (cli.ts agent-key,
//   agentnames.ts setAgentKey), and no one changes it: triggers in the database refuse that, whatever
//   code writes it. They also keep mentions and keys apart: no agent's handle and no person's username
//   (profile.ts) may be another agent's key. So a key works wherever the server takes a handle
//   (services.ts agent()), and never names two agents. A deleted agent's key is free again, like its
//   handle. @key in a chat is no mention: people mention an agent by its handle.
// - Past handles (agent_past_handles): a handle an agent had, from when to when. A trigger adds a row on
//   each change of a handle, in the change's own transaction.
// - Mentions (message_mentions): the agent each @mention in a message named when it was sent. A message
//   in the API carries them as `mentioned`, { <handle as typed, lowercase>: <agent id> }, so a message
//   keeps its meaning when the name goes to someone else. A mention with no row, such as any from before
//   this, is worked out from who had the handle when the message was sent. One that named no agent is
//   left out. A task's comment keeps its own the same way, in a column of its row (taskcomments.ts).
//   An agent that reads an old mention is told that agent's mention now (mentionsNow).
//
// - Told names (agent_told_names): the name each of an agent's sessions was last told (agentnames.ts).
//
// The tables are made when the database opens (db.ts). Nothing of the agents table changes, so the
// version from before this still runs on the database.
import type { DB } from "./db.ts";

export const KEY = /^[a-z][a-z0-9-]{1,36}$/;

const ready = new WeakSet<object>();
/** Creates the tables and triggers once per database. The agents and messages tables come first. */
export function agentKeyTables(db: Pick<DB, "exec">): void {
  if (ready.has(db)) return;
  db.exec(`
CREATE TABLE IF NOT EXISTS agent_keys (agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE, key TEXT NOT NULL, set_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS agent_keys_key ON agent_keys(key);
CREATE TABLE IF NOT EXISTS agent_past_handles (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, handle TEXT NOT NULL, from_at INTEGER NOT NULL, until_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_past_handles_handle ON agent_past_handles(handle);
CREATE INDEX IF NOT EXISTS agent_past_handles_agent ON agent_past_handles(agent_id);
CREATE TABLE IF NOT EXISTS message_mentions (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE, handle TEXT NOT NULL, agent_id TEXT NOT NULL, PRIMARY KEY (message_id, handle)
);
CREATE TABLE IF NOT EXISTS agent_told_names (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, scope TEXT NOT NULL, name TEXT NOT NULL, handle TEXT NOT NULL, told_at INTEGER NOT NULL,
  PRIMARY KEY (agent_id, scope)
);
CREATE TRIGGER IF NOT EXISTS agent_key_set_once BEFORE INSERT ON agent_keys
  WHEN EXISTS (SELECT 1 FROM agent_keys WHERE agent_id = NEW.agent_id)
  BEGIN SELECT RAISE(ABORT, 'that agent has its key already, and a key never changes'); END;
CREATE TRIGGER IF NOT EXISTS agent_key_unique BEFORE INSERT ON agent_keys
  WHEN EXISTS (SELECT 1 FROM agent_keys k JOIN agents a ON a.id = k.agent_id WHERE k.key = NEW.key AND a.archived = 0)
  BEGIN SELECT RAISE(ABORT, 'that key is another agent''s'); END;
CREATE TRIGGER IF NOT EXISTS agent_key_not_a_handle BEFORE INSERT ON agent_keys
  WHEN EXISTS (SELECT 1 FROM agents WHERE handle = NEW.key AND id != NEW.agent_id)
  BEGIN SELECT RAISE(ABORT, 'that key is another agent''s handle'); END;
CREATE TRIGGER IF NOT EXISTS agent_key_never_changes BEFORE UPDATE ON agent_keys
  BEGIN SELECT RAISE(ABORT, 'an agent''s key never changes'); END;
CREATE TRIGGER IF NOT EXISTS agent_key_stays BEFORE DELETE ON agent_keys WHEN EXISTS (SELECT 1 FROM users)
  BEGIN SELECT RAISE(ABORT, 'an agent''s key never changes'); END;
CREATE TRIGGER IF NOT EXISTS agents_handle_not_a_key BEFORE INSERT ON agents
  WHEN EXISTS (SELECT 1 FROM agent_keys k JOIN agents a ON a.id = k.agent_id WHERE k.key = NEW.handle AND k.agent_id != NEW.id AND a.archived = 0)
  BEGIN SELECT RAISE(ABORT, 'that handle is another agent''s key'); END;
CREATE TRIGGER IF NOT EXISTS agents_handle_change_not_a_key BEFORE UPDATE OF handle ON agents
  WHEN EXISTS (SELECT 1 FROM agent_keys k JOIN agents a ON a.id = k.agent_id WHERE k.key = NEW.handle AND k.agent_id != NEW.id AND a.archived = 0)
  BEGIN SELECT RAISE(ABORT, 'that handle is another agent''s key'); END;
CREATE TRIGGER IF NOT EXISTS agents_past_handle AFTER UPDATE OF handle ON agents WHEN NEW.handle != OLD.handle
  BEGIN INSERT INTO agent_past_handles(agent_id, handle, from_at, until_at)
    VALUES(OLD.id, OLD.handle, COALESCE((SELECT MAX(until_at) FROM agent_past_handles WHERE agent_id = OLD.id), OLD.created_at), CAST(ROUND(unixepoch('subsec') * 1000) AS INTEGER)); END;
`);
  ready.add(db);
}

/** An agent's key, or null. */
export function keyOf(db: DB, agentId: string): string | null {
  return (db.prepare("SELECT key FROM agent_keys WHERE agent_id = ?").get(agentId) as { key: string } | undefined)?.key ?? null;
}

/** Whether a word is the key of an agent on the server, other than the one given. */
export function keyTaken(db: Pick<DB, "prepare">, word: string, exceptAgentId = ""): boolean {
  return !!db.prepare("SELECT 1 FROM agent_keys k JOIN agents a ON a.id = k.agent_id WHERE k.key = ? AND k.agent_id != ? AND a.archived = 0").get(word, exceptAgentId);
}

/** The agent's row by its handle or its key, with or without @, never by its id. Undefined for none, or a deleted one. */
export function agentNamed(db: DB, word: string): any {
  const w = String(word ?? "").replace(/^@/, "").toLowerCase();
  return db.prepare("SELECT * FROM agents WHERE archived = 0 AND (handle = ?1 OR id IN (SELECT agent_id FROM agent_keys WHERE key = ?1))").get(w);
}

/** The id and key a service gets with an agent's handle (drivenagents.ts). */
export const agentRef = (db: DB, agentId: string) => ({ agentId, agentKey: keyOf(db, agentId) });

// ---------------------------------------------------------------- mentions in messages

/** Each handle's agent at a time, by who had it then. A handle no agent had is left out. */
function agentsAt(db: DB, handles: string[], ts: number): Record<string, string> {
  const out: Record<string, string> = {};
  const past = db.prepare("SELECT agent_id AS id FROM agent_past_handles WHERE handle = ? AND from_at <= ? AND until_at > ?");
  const now = db.prepare("SELECT id FROM agents a WHERE handle = ? AND COALESCE((SELECT MAX(until_at) FROM agent_past_handles WHERE agent_id = a.id), created_at) <= ?");
  for (const h of handles) {
    const r = (past.get(h, ts, ts) ?? now.get(h, ts)) as { id: string } | undefined;
    if (r) out[h] = r.id;
  }
  return out;
}

/** Keeps the agent each of these handles names now, in place of what the message had. Returns them. */
export function keepMentions(db: DB, messageId: string, handles: string[]): Record<string, string> {
  const out = agentsNow(db, handles);
  db.prepare("DELETE FROM message_mentions WHERE message_id = ?").run(messageId);
  for (const [h, agentId] of Object.entries(out)) db.prepare("INSERT INTO message_mentions(message_id, handle, agent_id) VALUES(?,?,?)").run(messageId, h, agentId);
  return out;
}

/** The agent each of these handles names now. A handle no agent has is left out. */
export function agentsNow(db: DB, handles: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const h of handles) {
    const a = db.prepare("SELECT id FROM agents WHERE handle = ?").get(h) as { id: string } | undefined;
    if (a) out[h] = a.id;
  }
  return out;
}

/** What a task's comment keeps of its mentions, as JSON for its row: null when it names no agent. */
export function commentMentions(db: DB, handles: string[]): string | null {
  const now = agentsNow(db, handles);
  return Object.keys(now).length ? JSON.stringify(now) : null;
}

/** The agent each handle in a task's comment named when it was posted: as kept, or by who had it then. */
export function mentionedInComment(db: DB, kept: string | null, handles: string[], ts: number): Record<string, string> {
  return { ...agentsAt(db, handles, ts), ...(kept ? (JSON.parse(kept) as Record<string, string>) : {}) };
}

/** For an agent that reads old text: " [@designer is now @kit]" for each mention whose agent has another handle now, or "". */
export function mentionsNow(db: DB, mentioned: Record<string, string> | undefined): string {
  const moved = Object.entries(mentioned ?? {}).flatMap(([h, agentId]) => {
    const a = db.prepare("SELECT handle FROM agents WHERE id = ? AND archived = 0").get(agentId) as { handle: string } | undefined;
    return a && a.handle !== h ? [`@${h} is now @${a.handle}`] : [];
  });
  return moved.length ? ` [${moved.join(", ")}]` : "";
}

/** The agent each of these handles named when the message was sent: as kept, or by who had it then. */
export function mentionedIn(db: DB, messageId: string, handles: string[], ts: number): Record<string, string> {
  const kept = db.prepare("SELECT handle, agent_id FROM message_mentions WHERE message_id = ?").all(messageId) as { handle: string; agent_id: string }[];
  return { ...agentsAt(db, handles, ts), ...Object.fromEntries(kept.map((r) => [r.handle, r.agent_id])) };
}
