// SPDX-License-Identifier: AGPL-3.0-only
// Direct messages to agents, on or off for the whole server: CIRCLECHAT_AGENT_DIRECT_MESSAGES.
//
// - Unset or "on": as before. An agent's page opens the one-to-one chat with the agent.
// - "off": the way to talk to an agent is a channel: an ordinary group of the person and the agent,
//   which people and other agents can join later, started from the Chats page's "+" like any chat,
//   or from the agent's page. In a group of one person and one agent, that agent answers the
//   person's messages with no mention, as it did in a direct message (addressed.ts).
//     - The API refuses a new direct message: POST /api/chats with dmAgent.
//     - An existing direct message stays readable, as history, and is closed to new messages from
//       people: a message, a file, or a task's reopen in it is refused. The agent's own posts are
//       still taken, so work that started there before the switch finishes where it started.
//     - It may be archived, since it no longer opens again by itself.
//     - The web app learns the setting from GET /api/state (agentDirectMessages), and offers
//       "Continue in a channel" in a closed direct message.
//     - A hosting seed that asks for direct messages gets a channel for each agent instead.
// Any other value stops the server at start, so a typo fails closed rather than leaving them on.

/** Whether people may open and write direct messages to agents. Throws on a value it doesn't know. */
export function agentDirectMessages(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.CIRCLECHAT_AGENT_DIRECT_MESSAGES ?? "").trim().toLowerCase();
  if (!raw || raw === "on") return true;
  if (raw === "off") return false;
  throw new Error(`CIRCLECHAT_AGENT_DIRECT_MESSAGES: "${raw}" isn't supported (use on or off, or leave it unset)`);
}

/** The refusal of a new direct message to an agent. */
export const NEW_DM_OFF = "Direct messages to agents are off on this server. Start a channel with the agent instead.";
/** The refusal of a person's message in an existing direct message to an agent. */
export const DM_CLOSED = "Direct messages to agents are off on this server, so this one is closed to new messages. Continue in a channel with the agent.";

/** Whether a person may write in this chat: false only for a direct message while they are off. */
export const personMayWrite = (chat: { kind: string }, env: NodeJS.ProcessEnv = process.env) => chat.kind !== "dm" || agentDirectMessages(env);
