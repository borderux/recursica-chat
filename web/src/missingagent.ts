// SPDX-License-Identifier: AGPL-3.0-only
// The agent a stopped task needs while it isn't in the chat (server/src/missingagent.ts): the button
// that adds it, for a person in the chat, or who can add it, for anyone else. Plain TypeScript with
// nothing from the browser, so the tests can load it.

export interface MissingAgent {
  /** "" when the server has no such agent. */
  id: string;
  key: string;
  handle: string;
  name: string;
  /** Whether anyone could be added to the chat: a group chat that isn't archived. */
  group: boolean;
  /** The people in the chat: each may add the agent. */
  people: { id: string; name: string }[];
}

export const addLabel = (m: Pick<MissingAgent, "name">): string => `Add ${m.name} to this chat`;

/** "Person A", "Person A or Person B", "Person A, Person B or 3 others". */
function anyOf(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length <= 3) return `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
  return `${names.slice(0, 2).join(", ")} or ${names.length - 2} others`;
}

/** Why this person can't add the agent, saying who can; "" when they can. The server says the same (cantAdd). */
export function cantAdd(m: MissingAgent, userId: string): string {
  if (!m.id) return `This server has no agent for this job yet: ${m.name}. An admin can add one.`;
  if (!m.group) return `No one can be added to this chat. Ask for this again in a group chat with ${m.name} in it.`;
  if (m.people.some((p) => p.id === userId)) return "";
  return m.people.length ? `Only someone in this chat can add ${m.name}: ${anyOf(m.people.map((p) => p.name))}.` : `Only someone in this chat can add ${m.name}, and no person is in it.`;
}

/** A button in the chat's thread: the message it's under, and the stopped task a click goes on with. */
export interface AddInChat {
  messageId: string;
  taskId: string;
  missing: MissingAgent;
}

/**
 * Where the chat shows the button: once for each agent that stopped and the agent it needs, for the
 * latest of its stopped tasks, under the latest message in words by the agent that stopped, or under
 * the chat's last message when that agent has written none of those shown.
 */
export function addsInChat(
  tasks: { id: string; assigneeId: string; stopped?: { at: number; missing?: MissingAgent } | null }[],
  msgs: { id: string; kind: string; authorType: string; authorId: string }[],
): AddInChat[] {
  const last = msgs.at(-1);
  if (!last) return [];
  const out = new Map<string, AddInChat>();
  for (const t of [...tasks].sort((a, b) => (a.stopped?.at ?? 0) - (b.stopped?.at ?? 0))) {
    const m = t.stopped?.missing;
    if (!m) continue;
    const under = msgs.findLast((x) => x.kind === "text" && x.authorType === "agent" && x.authorId === t.assigneeId) ?? last;
    out.set(`${t.assigneeId} ${m.id || m.name}`, { messageId: under.id, taskId: t.id, missing: m });
  }
  return [...out.values()];
}
