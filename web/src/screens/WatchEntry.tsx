// SPDX-License-Identifier: AGPL-3.0-only
// The ways into Watch from a chat, for every agent in it, in any chat: the header's Watch button
// (straight to the agent's session when the chat has one agent, a pick of them when it has more), a
// Watch button on each agent in the chat's info, and a Watch link on each agent message. Watch opens
// with the chat (?chat=<id>), so it shows that chat's turns first (WatchScreen, Agent.tsx).
import { useState } from "react";
import type { Agent } from "../api.ts";
import { useStore } from "../store.tsx";
import { AgentAv, Icon, Modal, statusLabel } from "../ui/ui.tsx";

/** Watch for one agent, opened from a chat. */
export const watchPath = (agentId: string, chatId: string) => `/agents/${agentId}/watch${chatId ? `?chat=${encodeURIComponent(chatId)}` : ""}`;

/** The header's Watch: one agent, straight to it; several, a pick of them. Nothing in a chat with no agent. */
export function WatchButton({ chatId, agents }: { chatId: string; agents: Agent[] }) {
  const { go } = useStore();
  const [picking, setPicking] = useState(false);
  if (!agents.length) return null;
  return (
    <>
      <button
        className="btn sm soft watch-btn"
        style={{ alignSelf: "center" }}
        aria-label="Watch"
        title={agents.length === 1 ? `Watch ${agents[0].name} work` : "Watch an agent in this chat work"}
        onClick={() => (agents.length === 1 ? go(watchPath(agents[0].id, chatId)) : setPicking(true))}
      >
        <Icon n="monitor" size="sm" />
        Watch
      </button>
      {picking && (
        <Modal title="Watch an agent" sub="Its live turn and its recent ones, from the chats you can see" onClose={() => setPicking(false)} width={460}>
          {agents.map((a) => (
            <div key={a.id} className="row-chat" style={{ margin: 0 }} onClick={() => go(watchPath(a.id, chatId))}>
              <AgentAv a={a} size={40} />
              <div className="mid">
                <div className="t">
                  <b>{a.name}</b>
                  <time>@{a.handle}</time>
                </div>
                <div className="p">
                  {a.roleTitle || "Agent"} · {statusLabel(a.status)}
                </div>
              </div>
            </div>
          ))}
        </Modal>
      )}
    </>
  );
}

/** A small Watch button for one agent, such as on its row in the chat's info. */
export function WatchAgent({ agent, chatId }: { agent: Agent; chatId: string }) {
  const { go } = useStore();
  return (
    <button
      className="btn icon ghost sm"
      title={`Watch ${agent.name} work`}
      aria-label={`Watch ${agent.name}`}
      onClick={(e) => {
        e.stopPropagation();
        go(watchPath(agent.id, chatId));
      }}
    >
      <Icon n="monitor" size="sm" />
    </button>
  );
}
