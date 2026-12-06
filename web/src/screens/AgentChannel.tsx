// SPDX-License-Identifier: AGPL-3.0-only
// With direct messages to agents off on the server (server/src/agentdms.ts), people talk to an agent in
// a channel: a new group of the person and the agent, which people and other agents can join later.
// This file holds the setting as the app booted with it, the dialog that starts such a channel, and
// the bar a closed direct message shows in place of the composer.
import { useState } from "react";
import { api, type Agent, type Chat } from "../api.ts";
import { useStore } from "../store.tsx";
import { Icon, Modal } from "../ui/ui.tsx";

let directMessages = true;
/** Set once at boot, from GET /api/state's agentDirectMessages (absent on an older server: on). */
export const setAgentDirectMessages = (on: boolean | undefined) => {
  directMessages = on !== false;
};
/** Whether people may open and write direct messages to agents on this server. */
export const agentDirectMessagesOn = () => directMessages;

/** Starts a channel with one agent: the person and the agent, named as given. */
export async function startAgentChannel(agent: Agent, name: string): Promise<string> {
  return (await api.post("/api/chats", { name: name.trim() || agent.name, agents: [agent.id] })).chat.id;
}

/** Names a channel with the given agent, then starts it and opens it. */
export function AgentChannelModal({ agent, onClose }: { agent: Agent; onClose: () => void }) {
  const { go, fail, reloadChats } = useStore();
  const [name, setName] = useState(agent.name);
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try {
      const id = await startAgentChannel(agent, name);
      await reloadChats();
      onClose();
      go(`/chats/${id}`);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`New channel with ${agent.name}`}
      sub="People and other agents can join it later"
      onClose={onClose}
      width={460}
      footer={
        <button className="btn primary" disabled={busy} onClick={start}>
          Start the channel
        </button>
      }
    >
      <label className="label">Channel name</label>
      <input className="input" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && start()} placeholder={agent.name} autoFocus aria-label="Channel name" />
    </Modal>
  );
}

/** A direct message to an agent while they are off: readable, closed to new messages, with the way on. */
export function DirectMessageClosedBar({ chat, agent }: { chat: Chat; agent?: Agent }) {
  const { fail, toast } = useStore();
  const [starting, setStarting] = useState(false);
  return (
    <div className="composer" style={{ display: "flex", alignItems: "center", gap: 12, padding: "14px 20px", flexWrap: "wrap" }}>
      <Icon n="chat" />
      <span className="grow muted">Direct messages to agents are off on this server. This chat stays readable; talk to {agent?.name ?? "the agent"} in a channel.</span>
      {agent && (
        <button className="btn sm primary" onClick={() => setStarting(true)}>
          Continue in a channel
        </button>
      )}
      <button
        className="btn sm"
        onClick={() =>
          api
            .post(`/api/chats/${chat.id}/archive`, {})
            .then(() => toast("Archived. It's under Archived in the chat list."))
            .catch(fail)
        }
      >
        <Icon n="box" size="sm" />
        Archive
      </button>
      {starting && agent && <AgentChannelModal agent={agent} onClose={() => setStarting(false)} />}
    </div>
  );
}
