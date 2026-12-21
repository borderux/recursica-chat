// SPDX-License-Identifier: AGPL-3.0-only
// Renaming an agent, and setting its permanent key (agentkeys.ts).
//
// - The mention follows the name: changing an agent's name changes its handle to match (handleFor), in
//   one transaction with the audit row, so a rename never half-happens. An agent whose handle doesn't
//   match its name keeps it until its first rename.
// - Admins and the owner rename an agent on its page (PATCH /api/agents/:id { name }), a managed one
//   too. A builder can't. Root names one that isn't managed yet (cli.ts agent-set): there the handle
//   follows the name even when the name is the one it has, such as one added with another handle.
// - A name is refused, with the reason, when it gives no handle, or one that is reserved (@all and so
//   on), a person's username, another agent's handle or key, or what another agent's name gives.
// - No old name is reserved: an agent or a person may take one at once. Typing an old name reaches
//   whoever has it now, or nobody.
// - An agent with no permanent key yet, that a repository's sync manages or a service drives, can't be
//   renamed on its page (renameNeedsKey): the sync and the service's program find it by its key, else by
//   its mention, so a rename before it has a key leaves them nothing to find it by. Root gives it its key
//   first (cli.ts agent-key), and the page then renames it. An agent nothing finds that way is renamed freely.
// - Every open page hears of a rename on the page: the agent_renamed event (bus.ts). One made by the
//   CLI, another process, shows when a page next loads the agents.
// - A session learns a name once, in its briefing (agents/runtime.ts). After a rename, the agent's next
//   turn in each session starts with a line that says its new name, and the new mentions of the other
//   agents in the chat. The session goes on as it was.
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { now } from "./db.ts";
import { agentNamed, KEY, keyOf, keyTaken } from "./agentkeys.ts";
import { agentSettings, agentWho, cliWho, recordAudit, settingsDetail, type Who } from "./auditlog.ts";
import { HANDLE, profileTables } from "./profile.ts";
import { MENTION_ALL } from "./services.ts";

/** Why a name or a key is refused. */
export class NameRefusal extends Error {}

/** The name on one line, with single spaces. */
export const cleanName = (name: string) => String(name).replace(/\s+/g, " ").trim();

/**
 * The handle a name gives: lower case, each run of anything but a-z and 0-9 one hyphen, none at the
 * end. It may be no valid handle, such as "3d" (nameRefusal). The web app has a copy (agentname.ts).
 */
export const handleFor = (name: string) =>
  cleanName(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-$/, "");

/** Why a second agent can't have this name: another agent's name gives the same mention. Or null. */
export function sameName(db: DB, name: string, exceptId = ""): string | null {
  const h = handleFor(name);
  if (!HANDLE.test(h)) return null; // it gives no mention, so none is shared
  const other = (db.prepare("SELECT id, name FROM agents WHERE archived = 0").all() as { id: string; name: string }[]).find((a) => a.id !== exceptId && handleFor(a.name) === h);
  return other ? `Another agent is named ${other.name}, so both would be @${h}. Pick another name.` : null;
}

/** Why the agent can't have this name, in plain words, or null. */
export function nameRefusal(db: DB, name: string, agentId: string): string | null {
  profileTables(db);
  const h = handleFor(name);
  if (!HANDLE.test(h)) return `People mention an agent by its name, so a name starts with a letter from a to z and gives 2 to 30 letters, digits and hyphens. "${cleanName(name)}" doesn't. Pick another name.`;
  if (MENTION_ALL.has(h)) return `@${h} is kept for mentioning every agent in a chat. Pick another name.`;
  if (db.prepare("SELECT 1 FROM user_handles WHERE handle = ?").get(h)) return `@${h} is a person's username. Pick another name.`;
  if (db.prepare("SELECT 1 FROM agents WHERE handle = ? AND id != ?").get(h, agentId)) return `@${h} is another agent's mention. Pick another name.`;
  if (keyTaken(db, h, agentId)) return `"${h}" is another agent's permanent key. Pick another name.`;
  return sameName(db, name, agentId);
}

function transaction<T>(db: DB, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/**
 * Renames an agent and its mention, with the audit row, all or nothing. Returns whether anything
 * changed. `also`: other columns to set with it (api.ts validAgentFields), in the same row and the same
 * transaction. The name it has already changes nothing, unless `follow`: then a handle that doesn't match
 * the name is made to. Throws a NameRefusal.
 */
export function renameAgent(db: DB, agentId: string, rawName: string, who: Who, { follow = false, also = {} as Record<string, string | number> } = {}): boolean {
  const name = cleanName(rawName);
  return transaction(db, () => {
    const a = db.prepare("SELECT * FROM agents WHERE id = ? AND archived = 0").get(agentId) as any;
    if (!a) throw new NameRefusal("no such agent");
    const handle = handleFor(name);
    if (cleanName(a.name) === name && (!follow || a.handle === handle)) return false;
    const refused = nameRefusal(db, name, agentId);
    if (refused) throw new NameRefusal(refused);
    const target = agentWho(db, agentId)!;
    // its own address follows too, while it's the one made from the handle
    const email = a.email === `${a.handle}@agents.local` ? `${handle}@agents.local` : a.email;
    const before = agentSettings(db, agentId)!;
    const set = { ...also, name, handle, email };
    db.prepare(`UPDATE agents SET ${Object.keys(set).map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).run(...Object.values(set), agentId);
    renameChats(db, agentId, a.name, name);
    recordAudit(db, who, "agent_settings_changed", target, settingsDetail(before, agentSettings(db, agentId)!)!);
    return true;
  });
}

/** The chats the server named after the agent (services.ts dmWith and agentsChat) follow its name. */
function renameChats(db: DB, agentId: string, old: string, name: string): void {
  const chats = db
    .prepare("SELECT c.id, c.kind, c.name FROM chats c JOIN chat_members m ON m.chat_id = c.id AND m.member_type = 'agent' AND m.member_id = ? WHERE c.kind IN ('dm','agents')")
    .all(agentId) as { id: string; kind: string; name: string }[];
  for (const c of chats) {
    let next = c.name;
    if (c.kind === "dm" && c.name === old) next = name;
    else if (c.kind === "agents") {
      const other = db.prepare("SELECT a.name FROM chat_members m JOIN agents a ON a.id = m.member_id WHERE m.chat_id = ? AND m.member_type = 'agent' AND m.member_id != ?").get(c.id, agentId) as { name: string } | undefined;
      if (c.name === `${old} and ${other?.name}`) next = `${name} and ${other!.name}`;
      else if (c.name === `${other?.name} and ${old}`) next = `${other!.name} and ${name}`;
    }
    if (next !== c.name) db.prepare("UPDATE chats SET name = ? WHERE id = ?").run(next, c.id);
  }
}

/**
 * The name a PATCH /api/agents/:id asks for, or null when it changes none. Takes the name and the
 * handle out of `f`, the columns the route sets. A handle alone can't be changed: it follows the name.
 */
export function nameAsked(a: { name: string; handle: string }, f: { name?: string; handle?: string }): string | null {
  const was = cleanName(a.name);
  const name = f.name === undefined ? was : cleanName(f.name);
  const { handle } = f;
  delete f.name;
  delete f.handle;
  if (handle !== undefined && handle !== (name === was ? a.handle : handleFor(name))) throw new NameRefusal("An agent's mention follows its name. Change the name instead.");
  return name === was ? null : name;
}

const hasTable = (db: DB, name: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);

/**
 * Why an agent can't be renamed on its page yet, or null: it has no permanent key, and a repository's sync
 * manages it (managed.ts) or a service drives it (serviceaccounts.ts). Both find it by its key, else by its
 * mention, which a rename changes.
 */
export function renameNeedsKey(db: DB, agentId: string): string | null {
  if (keyOf(db, agentId) !== null) return null;
  const managed = hasTable(db, "managed_agents") && !!db.prepare("SELECT 1 FROM managed_agents WHERE agent_id = ?").get(agentId);
  const driven = hasTable(db, "service_agents") && !!db.prepare("SELECT 1 FROM service_agents WHERE agent_id = ?").get(agentId);
  if (!managed && !driven) return null;
  const a = db.prepare("SELECT handle FROM agents WHERE id = ?").get(agentId) as { handle: string } | undefined;
  const who = driven ? "the program that drives it" : "the sync that manages it";
  return `@${a?.handle ?? "this agent"} has no permanent key yet, and ${who} finds it by this mention, so after a rename it couldn't find it. Give it its key first (cli.ts agent-key, or the sync), then rename it.`;
}

/** A rename on the agent's page, with the other settings saved there: renames, and tells every open page. Throws a NameRefusal. */
export function renameOnPage(app: App, agentId: string, name: string, also: Record<string, string | number>, who: Who): void {
  const was = app.db.prepare("SELECT name FROM agents WHERE id = ? AND archived = 0").get(agentId) as { name: string } | undefined;
  const needs = was && cleanName(was.name) !== cleanName(name) ? renameNeedsKey(app.db, agentId) : null;
  if (needs) throw new NameRefusal(needs);
  if (!renameAgent(app.db, agentId, name, who, { also })) return;
  const a = app.svc.agent(agentId)!;
  app.bus.emitEvent({ type: "agent_renamed", agentId, name: a.name, handle: a.handle });
}

// ---------------------------------------------------------------- the key

/** Sets an agent's permanent key, once. The same key again changes nothing. Throws a NameRefusal. */
export function setAgentKey(db: DB, agent: string, key: string): "set" | "already set" {
  profileTables(db);
  return transaction(db, () => {
    const a = agentNamed(db, agent);
    if (!a) throw new NameRefusal(`no agent @${String(agent).replace(/^@/, "").toLowerCase()}`);
    const had = keyOf(db, a.id);
    if (had === key) return "already set";
    if (had !== null) throw new NameRefusal(`@${a.handle} has the key ${had} already, and a key never changes`);
    if (!KEY.test(key)) throw new NameRefusal("a key is 2 to 37 of a-z, 0-9 and -, starting with a letter");
    if (MENTION_ALL.has(key)) throw new NameRefusal(`@${key} is kept for mentioning every agent in a chat`);
    if (keyTaken(db, key)) throw new NameRefusal(`${key} is another agent's key`);
    if (db.prepare("SELECT 1 FROM agents WHERE handle = ? AND id != ?").get(key, a.id)) throw new NameRefusal(`@${key} is another agent's mention`);
    if (db.prepare("SELECT 1 FROM user_handles WHERE handle = ?").get(key)) throw new NameRefusal(`@${key} is a person's username`);
    db.prepare("INSERT INTO agent_keys(agent_id, key, set_at) VALUES(?,?,?)").run(a.id, key, now());
    recordAudit(db, cliWho(), "agent_settings_changed", agentWho(db, a.id)!, settingsDetail({ key: null }, { key })!);
    return "set";
  });
}

// ---------------------------------------------------------------- telling a session

/**
 * What a session that has had its briefing should hear about names before this turn: `note`, or "" for
 * nothing new. Call `told` once the turn got through, so a turn that failed is told again.
 */
export function namesToTell(
  db: DB,
  a: { id: string; name: string; handle: string },
  scope: string,
  here: { id: string; name: string; handle: string }[],
  briefed: boolean,
): { note: string; told: () => void } {
  const at = now();
  const last = db.prepare("SELECT name, handle, told_at FROM agent_told_names WHERE agent_id = ? AND scope = ?").get(a.id, scope) as { name: string; handle: string; told_at: number } | undefined;
  const past = (id: string, since: number) => (db.prepare("SELECT handle FROM agent_past_handles WHERE agent_id = ? AND until_at >= ? ORDER BY until_at").all(id, since) as { handle: string }[]).map((r) => r.handle);
  const lines: string[] = [];
  if (briefed) {
    // a session from before this has no row: it was told the name the agent had before its first rename
    const renamed = last ? last.name !== a.name || last.handle !== a.handle : past(a.id, 0).length > 0;
    if (renamed) lines.push(`Your name has changed. You are now ${a.name} (@${a.handle})${last ? `, and no longer ${last.name} (@${last.handle})` : ""}. Use the new name from now on.`);
    for (const x of here) {
      if (x.id === a.id) continue;
      const old = [...new Set(past(x.id, last?.told_at ?? 0))].filter((h) => h !== x.handle);
      if (old.length) lines.push(`${old.map((h) => `@${h}`).join(" and ")} is now ${x.name}. Mention it as @${x.handle}.`);
    }
  }
  return {
    note: lines.join("\n"),
    told: () => {
      if (last && briefed && !lines.length) return;
      db.prepare(
        "INSERT INTO agent_told_names(agent_id, scope, name, handle, told_at) VALUES(?,?,?,?,?) ON CONFLICT DO UPDATE SET name = excluded.name, handle = excluded.handle, told_at = excluded.told_at",
      ).run(a.id, scope, a.name, a.handle, at);
    },
  };
}
