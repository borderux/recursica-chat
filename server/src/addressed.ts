// SPDX-License-Identifier: AGPL-3.0-only
// Which agents a person's or an agent's message wakes (services.ts post). One rule for every agent, in
// every chat, so no agent answers a message meant for someone else:
//
// - An agent hears a message that mentions it: its @handle, or @all (MENTION_ALL) from a person.
// - With no one mentioned, an agent hears a person's message only in a direct chat: one person and
//   that agent, nobody else, as a direct message or a channel of the two (agentdms.ts).
// - So a message that mentions only people ("@person-a nice job!") wakes no agent, in any chat, also a
//   chat that holds one agent. And in a chat of several people or several agents, a message with no
//   mention wakes no agent: upstream's "a group with one agent answers every message" and "the agent
//   that spoke last carries on" are gone.
// - A mention is a handle someone has on the server, a person's (user_handles, profile.ts) or an
//   agent's, or @all. "@noon" in "lunch at @noon" names no one, so it doesn't stop a direct chat's agent.
// - An agent's message wakes only the agents it mentions, never itself: a hand-off (hop + 1 in post).
import type { DB } from "./db.ts";
import { MENTION_ALL, mentions } from "./services.ts";

/** A chat as the rule reads it: its kind, and how many people are in it. */
export interface Room {
  kind: string;
  /** The people in the chat, counted: chat_members of type user. */
  people: number;
  /** The agents in the chat, each by its id and handle. */
  agents: { id: string; handle: string }[];
}

/** Whether a handle is someone's on the server now: a person's or an agent's. */
export function someone(db: DB, handle: string): boolean {
  return (
    !!db.prepare("SELECT 1 FROM agents WHERE handle = ?").get(handle) ||
    !!(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'user_handles'").get() && db.prepare("SELECT 1 FROM user_handles WHERE handle = ?").get(handle))
  );
}

/**
 * The ids of the agents a message wakes, by the rule above. `named` holds the message's mentions that
 * name someone (or @all), lower-cased; `from` is who wrote it.
 */
export function addressed(room: Room, from: { type: "user" | "agent"; id: string }, named: string[]): string[] {
  const out = new Set<string>();
  const all = from.type === "user" && named.some((h) => MENTION_ALL.has(h));
  for (const a of room.agents) if (all || named.includes(a.handle)) out.add(a.id);
  // an agent never wakes itself
  if (from.type === "agent") out.delete(from.id);
  if (from.type === "user" && !named.length && room.people === 1 && room.agents.length === 1) out.add(room.agents[0].id);
  return [...out];
}

/** The people in a chat who can still write: its members of type user, without the deactivated (deactivate.ts). */
export function peopleIn(db: DB, members: { type: string; id: string }[]): number {
  const off = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'deactivated_users'").get()
    ? new Set((db.prepare("SELECT user_id FROM deactivated_users").all() as { user_id: string }[]).map((r) => r.user_id))
    : new Set<string>();
  return members.filter((m) => m.type === "user" && !off.has(m.id)).length;
}

/** The mentions in a message's text that name someone on the server, or @all. */
export function namedIn(db: DB, text: string): string[] {
  return mentions(text).filter((h) => MENTION_ALL.has(h) || someone(db, h));
}
